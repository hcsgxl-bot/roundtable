import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import {
  normalizeClaudeUsage,
  normalizeCodexUsage,
  parseCodexRateLimits,
  readCodexRateLimits,
} from '../packages/connector/usage.ts';
import { Store } from '../apps/server/store.ts';
import { decodeFiles } from '../apps/server/uploads.ts';
import { buildServer } from '../apps/server/index.ts';

test('Claude 与 Codex usage 归一化保持各自真实输入口径', () => {
  assert.deepEqual(
    normalizeClaudeUsage(
      {
        type: 'result',
        total_cost_usd: 0.045,
        usage: {
          input_tokens: 1200,
          cache_read_input_tokens: 90000,
          cache_creation_input_tokens: 800,
          output_tokens: 350,
        },
      },
      4321,
    ),
    {
      inputTokens: 92000,
      cacheReadTokens: 90000,
      cacheWriteTokens: 800,
      outputTokens: 350,
      costUsd: 0.045,
      durationMs: 4321,
    },
  );
  assert.equal(normalizeClaudeUsage({ type: 'result' }), undefined);
  assert.deepEqual(
    normalizeCodexUsage(
      {
        type: 'turn.completed',
        usage: {
          input_tokens: 27873,
          cached_input_tokens: 21632,
          output_tokens: 229,
        },
      },
      1500,
    ),
    {
      inputTokens: 27873,
      cacheReadTokens: 21632,
      outputTokens: 229,
      durationMs: 1500,
    },
  );
  assert.equal(normalizeCodexUsage({ type: 'turn.completed' }), undefined);
});

test('被动解析 Codex 本地 rollout JSONL 配额窗口并转换秒级时间戳', (t) => {
  const codexHome = mkdtempSync(join(tmpdir(), 'roundtable-codex-'));
  t.after(() => rmSync(codexHome, { recursive: true, force: true }));
  const dayDir = join(codexHome, 'sessions', '2026', '11', '22');
  mkdirSync(dayDir, { recursive: true });
  const threadId = '01a1fe4c-25db-7db0-9527-ea1c56dbc1e4';
  const lines = [
    '{not json',
    JSON.stringify({ type: 'session_meta', payload: { id: threadId } }),
    JSON.stringify({
      type: 'event_msg',
      payload: {
        type: 'token_count',
        rate_limits: {
          primary: {
            used_percent: 12,
            window_minutes: 10080,
            resets_at: 1795900000,
          },
        },
      },
    }),
    JSON.stringify({
      type: 'event_msg',
      payload: {
        type: 'token_count',
        rate_limits: {
          primary: {
            used_percent: 18.5,
            window_minutes: 10080,
            resets_at: 1795900123,
          },
          secondary: {
            used_percent: 105,
            window_minutes: 300,
            resets_at: 1795380000,
          },
        },
      },
    }),
  ].join('\n');
  writeFileSync(
    join(dayDir, `rollout-2026-11-22T12-00-00-${threadId}.jsonl`),
    lines,
  );
  const parsed = readCodexRateLimits(threadId, codexHome);
  assert.ok(parsed);
  assert.equal(parsed.windows.length, 2);
  assert.deepEqual(parsed.windows[0], {
    windowMinutes: 10080,
    usedPercent: 18.5,
    resetsAt: 1795900123000,
  });
  assert.deepEqual(parsed.windows[1], {
    windowMinutes: 300,
    usedPercent: 100,
    resetsAt: 1795380000000,
  });
  assert.equal(readCodexRateLimits('../bad', codexHome), undefined);
  assert.equal(readCodexRateLimits('missing-thread', codexHome), undefined);
  assert.equal(parseCodexRateLimits('{"type":"other"}\n'), undefined);
});

test('SQLite v4 升级、会话用量聚合、重置隔离、7 天窗口与所有者隐私边界', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'roundtable-usage-'));
  let s: Store | undefined;
  t.after(() => {
    s?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const initial = new Store(dir);
  initial.close();

  // Downgrade to v4 schema shape to verify additive v4 -> v5 migration.
  const raw = new DatabaseSync(join(dir, 'chatroom.sqlite'));
  try {
    raw.exec(`
    DROP TABLE run_usage;
    DROP TABLE agent_rate_limits;
    DROP TABLE agent_sessions;
    CREATE TABLE agent_sessions(room_id TEXT NOT NULL, agent_id TEXT NOT NULL, last_run TEXT, last_seen_seq INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(room_id,agent_id));
    INSERT INTO agent_sessions VALUES('general','codex','old-run',3);
    PRAGMA user_version=4;
  `);
  } finally {
    raw.close();
  }

  s = new Store(dir);
  assert.equal(s.one('PRAGMA user_version').user_version, 5);
  assert.equal(
    s.one("SELECT last_run FROM agent_sessions WHERE agent_id='codex'")
      .last_run,
    'old-run',
  );
  s.exec('DELETE FROM agent_sessions');

  s.addConnector('owner', 'local', 'c');
  s.addAgent('owner', 'c', {
    id: 'codex',
    name: 'Codex',
    provider: 'codex',
    model: 'gpt-5',
  });
  s.addAgent('owner', 'c', {
    id: 'claude',
    name: 'Claude',
    provider: 'claude',
    model: 'glm-5.3',
  });

  // Turn 1 in sess-1
  s.dispatch('owner', 'general', '@Codex one', 'sandbox', 'k1');
  const r1 = s.claim('c');
  s.finish(
    'c',
    r1.id,
    r1.epoch,
    {
      text: 'ok 1',
      sessionId: 'sess-1',
      usage: {
        inputTokens: 1000,
        cacheReadTokens: 200,
        cacheWriteTokens: 100,
        outputTokens: 50,
        costUsd: 0.01,
        durationMs: 1200,
      },
      rateLimits: {
        capturedAt: Date.now(),
        windows: [
          { windowMinutes: 10080, usedPercent: 20, resetsAt: 2000000000000 },
        ],
      },
    },
    'f1',
  );

  // Turn 2 in same sess-1
  s.dispatch('owner', 'general', '@Codex two', 'sandbox', 'k2');
  const r2 = s.claim('c');
  s.finish(
    'c',
    r2.id,
    r2.epoch,
    {
      text: 'ok 2',
      sessionId: 'sess-1',
      usage: {
        inputTokens: 2000,
        cacheReadTokens: 1500,
        outputTokens: 80,
        costUsd: 0.02,
      },
    },
    'f2',
  );

  const snap1 = s.snapshot('owner', 'general');
  const u1 = snap1.agent_usage.find((x: any) => x.agent_id === 'codex');
  assert.deepEqual(u1.session, {
    turns: 2,
    inputTokens: 3000,
    cacheReadTokens: 1700,
    cacheWriteTokens: 100,
    outputTokens: 130,
    costUsd: 0.03,
  });
  assert.equal(u1.weekly.runs, 2);
  assert.equal(u1.rateLimits.windows[0].usedPercent, 20);

  // Add an 8-day-old row directly to verify 7-day filter
  s.exec(
    'INSERT INTO runs(id,task_id,agent_id,connector_id,phase,round,attempt,state,task_version,prompt,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    'old-r',
    r1.task_id,
    'codex',
    'c',
    'execute',
    0,
    9,
    'succeeded',
    1,
    'old',
    Date.now() - 8 * 86400000,
  );
  s.exec(
    'INSERT INTO run_usage(run_id,room_id,agent_id,session_id,phase,input_tokens,cache_read_tokens,cache_write_tokens,output_tokens,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
    'old-r',
    'general',
    'codex',
    'sess-old',
    'execute',
    99999,
    0,
    0,
    999,
    Date.now() - 8 * 86400000,
  );

  // Reset session and run a new session; weekly keeps recent runs, session resets
  s.resetSession('owner', 'general', 'codex');
  s.dispatch('owner', 'general', '@Codex three', 'sandbox', 'k3');
  const r3 = s.claim('c');
  s.finish(
    'c',
    r3.id,
    r3.epoch,
    {
      text: 'ok 3',
      sessionId: 'sess-2',
      usage: { inputTokens: 500, cacheReadTokens: 0, outputTokens: 25 },
    },
    'f3',
  );

  const snap2 = s.snapshot('owner', 'general');
  const u2 = snap2.agent_usage.find((x: any) => x.agent_id === 'codex');
  assert.deepEqual(u2.session, {
    turns: 1,
    inputTokens: 500,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 25,
  });
  assert.equal(u2.weekly.runs, 3);
  assert.equal(u2.weekly.inputTokens, 3500);

  // Automatic session renewal isolates the new session while keeping weekly totals
  s.dispatch('owner', 'general', '@Codex four', 'sandbox', 'k4');
  const r4 = s.claim('c');
  s.finish(
    'c',
    r4.id,
    r4.epoch,
    {
      text: 'ok 4',
      sessionId: 'sess-3',
      sessionRenewed: true,
      usage: { inputTokens: 700, cacheReadTokens: 100, outputTokens: 30 },
    },
    'f4',
  );
  const snap3 = s.snapshot('owner', 'general');
  const u3 = snap3.agent_usage.find((x: any) => x.agent_id === 'codex');
  assert.deepEqual(u3.session, {
    turns: 1,
    inputTokens: 700,
    cacheReadTokens: 100,
    cacheWriteTokens: 0,
    outputTokens: 30,
  });
  assert.equal(u3.weekly.runs, 4);
  assert.equal(u3.weekly.inputTokens, 4200);

  // Non-owner guest sees session stats but NEVER weekly or rateLimits
  const guest = s.redeem(s.invite('owner', 'general', 'guest')).user;
  const guestSnap = s.snapshot(guest, 'general');
  const guestCodex = guestSnap.agent_usage.find(
    (x: any) => x.agent_id === 'codex',
  );
  assert.equal(guestCodex.session.turns, 1);
  assert.equal('weekly' in guestCodex, false);
  assert.equal('rateLimits' in guestCodex, false);
});

test('附件限制支持 4 MiB 单文件 / 10 MiB 总额并在 HTTP 派发通过', async (t) => {
  const threeMiB = Buffer.alloc(3 * 1024 * 1024, 0x41).toString('base64');
  const fourMiB = Buffer.alloc(4 * 1024 * 1024, 0x42).toString('base64');
  const overFile = Buffer.alloc(4 * 1024 * 1024 + 1, 0x43).toString('base64');

  assert.equal(
    decodeFiles([
      { name: 'a.bin', data: threeMiB },
      { name: 'b.bin', data: threeMiB },
    ]).length,
    2,
  );
  assert.throws(() => decodeFiles([{ name: 'too-big.bin', data: overFile }]), {
    statusCode: 413,
  });
  assert.throws(
    () =>
      decodeFiles([
        { name: '1.bin', data: fourMiB },
        { name: '2.bin', data: fourMiB },
        { name: '3.bin', data: fourMiB },
      ]),
    { statusCode: 413 },
  );

  const root = mkdtempSync(join(tmpdir(), 'roundtable-upload-http-'));
  const srv = await buildServer({
    dataDir: join(root, 'data'),
    autoRun: false,
  });
  t.after(async () => {
    await srv.app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const headers = {
    host: '127.0.0.1',
    cookie: 'chatroom_session=' + srv.store.token('owner'),
  };
  const res = await srv.app.inject({
    method: 'POST',
    url: '/api/rooms/general/dispatches',
    headers,
    payload: {
      text: 'two 3 MiB attachments',
      key: 'two-three-mib',
      attachments: [
        { name: 'a.bin', data: threeMiB },
        { name: 'b.bin', data: threeMiB },
      ],
    },
  });
  assert.equal(res.statusCode, 200, res.body);
});
