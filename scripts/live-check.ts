// Opt-in integration test: uses your existing Claude Code account and model.
// No model credentials are read, copied or printed by this script.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, unlinkSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { buildServer } from '../apps/server/index.ts';
import { startConnector } from '../packages/connector/index.ts';

const dir = resolve(
  process.env.LIVE_CHECK_DIR ||
    join(
      '.local',
      'live-check',
      new Date().toISOString().replace(/[:.]/g, '-'),
    ),
);
mkdirSync(dir, { recursive: true });
const local = JSON.parse(
  readFileSync(
    resolve(process.env.CHATROOM_DATA_DIR || '.local', 'config.json'),
    'utf8',
  ),
);
const profile = local.profiles.find(
  (p: any) =>
    p.provider === 'claude' &&
    (!process.env.LIVE_CHECK_AGENT || p.id === process.env.LIVE_CHECK_AGENT),
);
assert.ok(
  profile,
  '请先配置已登录的 Claude Code profile；LIVE_CHECK_AGENT 可指定其 ID',
);
const { app, store } = await buildServer({
  dataDir: join(dir, 'server'),
  autoRun: false,
});
let worker: Awaited<ReturnType<typeof startConnector>> | undefined,
  connectorId = '',
  taskId = '';
const configFile = join(dir, 'remote-connector.json');
let report: any = {
  started_at: new Date().toISOString(),
  scenario: 'independent-member-http-connector-native-claude',
};
try {
  const url = await app.listen({ host: '127.0.0.1', port: 0 });
  async function post(path: string, body: any, cookie = '') {
    const response = await fetch(url + '/api' + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    const data = (await response.json()) as any;
    assert.ok(
      response.ok,
      `HTTP ${response.status}: ${data.error || 'request failed'}`,
    );
    return {
      data,
      cookie: response.headers.getSetCookie()[0]?.split(';')[0] || cookie,
    };
  }
  const owner = (await post('/session/local', {})).cookie;
  const invitation = (
    await post('/rooms/general/invites', { name: 'HTTP 集成测试成员' }, owner)
  ).data.token;
  const member = (await post('/session/redeem', { token: invitation })).cookie;
  const c = (await post('/connectors', { name: '原生 CLI 集成测试' }, member))
    .data;
  connectorId = c.id;
  const agentId = 'live-' + randomUUID(),
    project = join(dir, 'workspace');
  mkdirSync(project, { recursive: true });
  writeFileSync(
    configFile,
    JSON.stringify({
      url,
      token: c.token,
      room: 'general',
      profiles: [{ ...profile, id: agentId, name: '成员的 Claude Code' }],
      projects: { sandbox: project },
    }),
    { mode: 0o600 },
  );
  worker = await startConnector(configFile);
  const created = await post(
    '/tasks',
    {
      room_id: 'general',
      agent_id: agentId,
      prompt:
        '使用 Write 工具创建 member-check.txt，内容只有 LIVE_MEMBER_OK 和换行。必须实际写入文件，完成后简短报告。',
      key: randomUUID(),
    },
    owner,
  );
  taskId = created.data.id;
  let state = 'queued';
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline) {
    const response = await fetch(url + '/api/rooms/general', {
        headers: { cookie: owner },
        signal: AbortSignal.timeout(10000),
      }),
      snapshot = (await response.json()) as any;
    state = snapshot.tasks.find((t: any) => t.id === taskId)?.state;
    if (['awaiting_acceptance', 'needs_human', 'cancelled'].includes(state))
      break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  assert.equal(state, 'awaiting_acceptance');
  assert.equal(
    readFileSync(join(project, 'member-check.txt'), 'utf8'),
    'LIVE_MEMBER_OK\n',
  );
  const run = store.one(
    'SELECT id,connector_id,session_id,actual_model,state FROM runs WHERE task_id=?',
    taskId,
  );
  assert.ok(run.actual_model, 'CLI 必须报告实际模型');
  if (process.env.LIVE_CHECK_MODEL)
    assert.equal(run.actual_model, process.env.LIVE_CHECK_MODEL);
  assert.equal(run.connector_id, c.id);
  assert.ok(run.session_id);
  const artifact = store.artifact(
    'owner',
    store.one('SELECT artifact_id FROM tasks WHERE id=?', taskId).artifact_id,
  );
  assert.equal(
    createHash('sha256').update(artifact.content).digest('hex'),
    artifact.sha256,
  );
  await post(`/tasks/${taskId}/actions`, { action: 'accept' }, owner);
  report = {
    ...report,
    passed: true,
    task_id: taskId,
    run,
    artifact: { id: artifact.id, sha256: artifact.sha256 },
    final_state: 'done',
  };
  console.log(
    'PASS: independent member → HTTP Connector → native Claude Code → real file → immutable artifact → acceptance',
  );
} catch (error) {
  report = { ...report, passed: false, error: (error as Error).message };
  process.exitCode = 1;
  console.error('Live integration check failed; inspect local report.json.');
} finally {
  if (
    taskId &&
    store.one('SELECT state FROM tasks WHERE id=?', taskId)?.state !== 'done'
  )
    store.stopTask('owner', taskId);
  await worker?.stop();
  if (connectorId)
    store.exec('DELETE FROM access_tokens WHERE connector_id=?', connectorId);
  try {
    unlinkSync(configFile);
  } catch {}
  await app.close();
  report.finished_at = new Date().toISOString();
  writeFileSync(join(dir, 'report.json'), JSON.stringify(report, null, 2));
  console.log(`Report: ${join(dir, 'report.json')}`);
}
