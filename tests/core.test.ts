import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  rmSync,
  readdirSync,
  writeFileSync,
  mkdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, relative } from 'node:path';
import { Store } from '../apps/server/store.ts';
import { buildServer } from '../apps/server/index.ts';
import { Worker } from '../packages/connector/worker.ts';
import { httpConnector } from '../packages/connector/http.ts';
import { snapshot } from '../packages/connector/provider.ts';
import { execFileSync } from 'node:child_process';
import { requestId } from '../apps/web/src/browser.ts';

const directories: string[] = [];
after(() => {
  for (const dir of directories) {
    const rel = relative(resolve(tmpdir()), resolve(dir));
    if (!rel.startsWith('..') && rel.startsWith('agent-chatroom-test-'))
      rmSync(dir, { recursive: true, force: true });
  }
});
function temp(_t: any) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-chatroom-test-'));
  directories.push(dir);
  return dir;
}
function fixture(t: any) {
  const dir = temp(t),
    s = new Store(dir);
  t.after(() => s.close());
  s.addConnector('owner', 'test', 'test');
  s.addAgent('owner', 'test', {
    id: 'a',
    name: '实现者',
    provider: 'claude',
    model: 'glm-5.3',
  });
  s.addAgent('owner', 'test', {
    id: 'b',
    name: '评审者',
    provider: 'claude',
    model: 'glm-5.3',
  });
  return s;
}
const task = (s: Store, reviewer = 'b', key = 'one') =>
  s.createTask('owner', {
    room_id: 'general',
    agent_id: 'a',
    reviewer_id: reviewer || undefined,
    prompt: '实现并测试加法函数',
    key,
  });
function complete(s: Store, r: any, key = `${r.id}:${r.epoch}`) {
  return s.finish(
    'test',
    r.id,
    r.epoch,
    {
      text: '完成',
      model: 'glm-5.3',
      artifact: { kind: 'report', content: '固定代码与测试证据' },
    },
    key,
  );
}
function review(s: Store, r: any, verdict = 'pass') {
  const a = s.one('SELECT * FROM artifacts WHERE id=?', r.artifact_id);
  return s.finish(
    'test',
    r.id,
    r.epoch,
    {
      text: '评审结果',
      review: {
        verdict: verdict as any,
        artifact_id: a.id,
        artifact_sha256: a.sha256,
        findings: verdict === 'changes_required' ? ['修复边界条件'] : [],
      },
    },
    r.id,
  );
}
test('实现与独立评审完成后自动收尾，重复结果不重复派工', (t) => {
  const s = fixture(t),
    id = task(s);
  assert.equal(task(s), id);
  const run = s.claim('test');
  assert.ok(run);
  assert.equal(s.claim('test'), null);
  complete(s, run);
  complete(s, run);
  assert.equal(
    s.one("SELECT count(*) AS n FROM runs WHERE phase='review'").n,
    1,
  );
  const r = s.claim('test');
  review(s, r);
  assert.equal(s.one('SELECT state FROM tasks WHERE id=?', id).state, 'done');
  assert.equal(s.one('SELECT state FROM tasks WHERE id=?', id).state, 'done');
});
test('任务补充替换旧队列，普通成员不能修改同一房间的他人任务', (t) => {
  const s = fixture(t),
    id = task(s);
  s.exec("INSERT INTO users VALUES('member','另一位成员')");
  s.exec(
    "INSERT INTO room_members(room_id,user_id,role) VALUES('general','member','member')",
  );
  assert.throws(() => s.supplement('member', id, '添加边界测试', 'one'), {
    statusCode: 403,
  });
  const input = s.supplement('owner', id, '添加边界测试', 'one');
  assert.deepEqual(s.supplement('owner', id, '添加边界测试', 'one'), input);
  assert.throws(() => s.supplement('owner', id, '另一项要求', 'one'), {
    statusCode: 409,
  });
  const run = s.claim('test');
  assert.equal(run.task_version, 2);
  assert.match(run.prompt, /添加边界测试/);
  complete(s, run);
  const next = s.claim('test');
  assert.equal(next.phase, 'review');
  assert.match(next.prompt, /添加边界测试/);
  review(s, next);
  assert.throws(() => s.accept('owner', id, 1), { statusCode: 409 });
  assert.throws(() => s.accept('owner', id), { statusCode: 409 });
  assert.equal(s.one('SELECT state FROM tasks WHERE id=?', id).state, 'done');
});
test('评审中保存补充，旧评审收尾后才排新版本并重新评审', (t) => {
  const s = fixture(t),
    id = task(s);
  complete(s, s.claim('test'));
  const previous = s.claim('test');
  s.supplement('owner', id, '保持兼容旧配置', 'phone');
  s.supplement('owner', id, '检查迁移日志', 'desktop');
  assert.equal(s.snapshot('owner', 'general').tasks[0].pending_supplement, 1);
  assert.equal(s.claim('test'), null);
  review(s, previous);
  assert.deepEqual(review(s, previous), { replayed: true });
  assert.throws(() => s.accept('owner', id, 1), { statusCode: 409 });
  const updated = s.claim('test');
  assert.equal(updated.task_id, id);
  assert.equal(updated.phase, 'execute');
  assert.equal(updated.task_version, 2);
  assert.match(updated.prompt, /保持兼容旧配置.*检查迁移日志/);
  complete(s, updated);
  const nextReview = s.claim('test');
  assert.notEqual(nextReview.artifact_id, previous.artifact_id);
  review(s, nextReview);
  assert.equal(s.one('SELECT state FROM tasks WHERE id=?', id).state, 'done');
});
test('有补充时运行失联仍需人工核对，撤销授权阻止新版派发', (t) => {
  const s = fixture(t),
    id = task(s),
    run = s.claim('test');
  s.supplement('owner', id, '保留旧文件', 'phone');
  s.exec('UPDATE runs SET lease_until=0 WHERE id=?', run.id);
  s.recover();
  assert.equal(s.claim('test'), null);
  assert.throws(() => complete(s, run), { statusCode: 409 });
  s.retry('owner', id);
  const next = s.claim('test');
  assert.equal(next.phase, 'execute');
  assert.match(next.prompt, /保留旧文件/);
  s.supplement('owner', id, '新增验证', 'desktop');
  s.setGrant('owner', 'general', 'a', false);
  assert.throws(() => complete(s, next), { statusCode: 409 });
  assert.equal(s.claim('test'), null);
});
test('同幂等标识不同内容冲突，事务不产生第二次状态推进', (t) => {
  const s = fixture(t);
  task(s);
  const r = s.claim('test');
  complete(s, r, 'key');
  assert.throws(
    () => s.finish('test', r.id, r.epoch, { text: '不同内容' }, 'key'),
    /冲突/,
  );
  assert.equal(s.one('SELECT count(*) AS n FROM artifacts').n, 1);
});
test('停止任务后拒绝迟到结果和旧 epoch', (t) => {
  const s = fixture(t),
    id = task(s),
    r = s.claim('test');
  assert.throws(
    () => s.finish('test', r.id, 0, { text: 'old' }, 'old'),
    /过期/,
  );
  s.stopTask('owner', id);
  assert.throws(() => complete(s, r), /过期/);
  assert.equal(s.claim('test'), null);
});
test('评审必须关联当前不可变产物，不从聊天文本推断通过', (t) => {
  const s = fixture(t),
    id = task(s);
  complete(s, s.claim('test'));
  const r = s.claim('test');
  s.finish('test', r.id, r.epoch, { text: '看起来通过了' }, 'review');
  assert.equal(
    s.one('SELECT state FROM tasks WHERE id=?', id).state,
    'needs_human',
  );
  assert.throws(() => s.accept('owner', id), /尚未/);
});
test('返工次数有上限，明确通过前不会交付', (t) => {
  const s = fixture(t),
    id = task(s);
  for (let i = 0; i < 3; i++) {
    complete(s, s.claim('test'));
    review(s, s.claim('test'), 'changes_required');
  }
  assert.equal(
    s.one('SELECT state FROM tasks WHERE id=?', id).state,
    'needs_human',
  );
  assert.equal(s.one('SELECT round FROM tasks WHERE id=?', id).round, 2);
  assert.equal(s.claim('test'), null);
});
test('其他成员需单独身份，不能调用未共享 Agent 或读取别的房间', (t) => {
  const s = fixture(t),
    invite = s.invite('owner', 'general', '同事'),
    session = s.redeem(invite);
  assert.equal(s.authenticate(session.token).user_id, session.user);
  assert.throws(() => s.redeem(invite), /失效/);
  s.exec(
    'INSERT INTO rooms(id,name,description) VALUES(?,?,?)',
    'private',
    '私有',
    '',
  );
  assert.throws(() => s.snapshot(session.user, 'private'), /访问权限/);
  assert.throws(
    () => s.setGrant(session.user, 'general', 'a', false),
    /所有者/,
  );
  s.setGrant('owner', 'general', 'a', false);
  assert.throws(() => s.canInvoke(session.user, 'general', 'a'), /授权/);
});
test('撤销共享停止已排队任务，不再自动执行', (t) => {
  const s = fixture(t),
    id = task(s);
  s.setGrant('owner', 'general', 'a', false);
  assert.equal(s.claim('test'), null);
  assert.equal(
    s.one('SELECT state FROM tasks WHERE id=?', id).state,
    'cancelled',
  );
});
test('过期 lease 进入人工核对，重启不盲目重复外部执行', (t) => {
  const s = fixture(t),
    id = task(s),
    r = s.claim('test');
  s.exec('UPDATE runs SET lease_until=0 WHERE id=?', r.id);
  s.recover();
  assert.equal(
    s.one('SELECT state FROM tasks WHERE id=?', id).state,
    'needs_human',
  );
  assert.equal(s.claim('test'), null);
  s.retry('owner', id);
  assert.equal(s.claim('test').attempt, 1);
});
test('文件库重开保留消息 seq 与任务，外键始终开启', (t) => {
  const dir = temp(t);
  let s = new Store(dir);
  const seq = s.message('owner', 'general', '保留记录', 'one');
  s.close();
  s = new Store(dir);
  t.after(() => s.close());
  assert.equal(s.events('owner', 'general', 0)[0].seq, seq);
  assert.equal(s.one('PRAGMA foreign_keys').foreign_keys, 1);
});
test('API 拒绝伪造身份与跨站写入，响应不暴露内部错误', async (t) => {
  const { app, store } = await buildServer({
    dataDir: temp(t),
    autoRun: false,
  });
  t.after(() => app.close());
  assert.equal(
    (await app.inject({ url: '/api/rooms/general' })).statusCode,
    401,
  );
  const login = await app.inject({
    method: 'POST',
    url: '/api/session/local',
    headers: { host: '127.0.0.1:4317' },
  });
  assert.equal(login.statusCode, 200);
  const cookie = login.cookies[0].value;
  const blocked = await app.inject({
    method: 'POST',
    url: '/api/rooms/general/messages',
    headers: {
      cookie: `chatroom_session=${cookie}`,
      host: '127.0.0.1:4317',
      origin: 'https://other.example',
    },
    payload: { text: 'bad', key: 'x' },
  });
  assert.equal(blocked.statusCode, 403);
  const forged = await app.inject({
    method: 'POST',
    url: '/api/rooms/general/messages',
    headers: { cookie: `chatroom_session=${cookie}` },
    payload: { text: 'bad', key: 'x', actor_id: 'owner' },
  });
  assert.equal(forged.statusCode, 400);
  assert.equal(store.events('owner', 'general', 0).length, 0);
});
test('connector 凭据不能冒充用户，也不能回调另一台机器的执行', async (t) => {
  const { app, store: s } = await buildServer({
    dataDir: temp(t),
    autoRun: false,
  });
  t.after(() => app.close());
  const c = s.addConnector('owner', 'one', 'one'),
    other = s.addConnector('owner', 'two', 'two');
  s.addAgent('owner', 'one', {
    id: 'a',
    name: 'a',
    provider: 'claude',
    model: 'glm-5.3',
  });
  s.createTask('owner', {
    room_id: 'general',
    agent_id: 'a',
    prompt: 'test',
    key: 'x',
  });
  const r = s.claim('one');
  const response = await app.inject({
    method: 'POST',
    url: `/api/connector/runs/${r.id}/events`,
    headers: { authorization: `Bearer ${other.token}` },
    payload: {
      epoch: r.epoch,
      type: 'completed',
      key: 'x',
      result: { text: 'fake' },
    },
  });
  assert.equal(response.statusCode, 404);
  assert.equal(
    (
      await app.inject({
        url: '/api/rooms/general',
        headers: { authorization: `Bearer ${c.token}` },
      })
    ).statusCode,
    401,
  );
});
test('connector 心跳期间不会丢失活跃执行或并行领取第二个任务', async (t) => {
  let starts = 0,
    claims = 0,
    release: any;
  const pending = new Promise<any>((r) => (release = r)),
    run: any = {
      id: 'one',
      task_id: 'task',
      agent_id: 'a',
      phase: 'execute',
      epoch: 1,
      project_key: 'sandbox',
    };
  const transport: any = {
    heartbeat: async () => {},
    current: async () => true,
    claim: async () => {
      claims++;
      return starts ? null : run;
    },
    progress: async () => {},
    finish: async () => {},
    fail: async () => {},
    artifact: async () => null,
  };
  const worker = new Worker(
    transport,
    [{ id: 'a' } as any],
    { sandbox: '.' },
    temp(t),
    async () => {
      starts++;
      return pending;
    },
  );
  const first = worker.tick();
  await new Promise((r) => setTimeout(r, 15));
  await worker.tick();
  await worker.tick();
  assert.equal(starts, 1);
  assert.equal(claims, 1);
  assert.equal(worker.active?.run.id, 'one');
  release({ text: 'done' });
  await first;
  await worker.stop();
});

test('结果确认包丢失时从持久 outbox 补交，不误报失败或重复派发评审', async (t) => {
  const s = fixture(t),
    id = task(s),
    dir = temp(t);
  let first = true,
    failures = 0,
    executions = 0;
  const worker = new Worker(
    {
      heartbeat: async () => {},
      current: async () => true,
      claim: async () => s.claim('test'),
      progress: async () => {},
      artifact: async () => null,
      finish: async (r, result, key) => {
        s.finish('test', r.id, r.epoch, result, key);
        if (first) {
          first = false;
          throw new Error('Lost acknowledgement');
        }
      },
      fail: async () => {
        failures++;
      },
    },
    [{ id: 'a' } as any],
    { sandbox: '.' },
    dir,
    async () => {
      executions++;
      return { text: 'done' };
    },
  );
  await worker.tick();
  assert.equal(failures, 0);
  assert.equal(readdirSync(join(dir, 'outbox')).length, 1);
  // Drain only the completion; do not execute the newly queued review here.
  await worker.flush();
  assert.equal(readdirSync(join(dir, 'outbox')).length, 0);
  assert.equal(executions, 1);
  assert.equal(
    s.one(
      "SELECT count(*) AS n FROM runs WHERE task_id=? AND phase='review'",
      id,
    ).n,
    1,
  );
  await worker.stop();
});

test('独立成员的 HTTP connector 可共享 Agent，并接收另一成员派发的任务', async (t) => {
  const { app, store: s } = await buildServer({
    dataDir: temp(t),
    autoRun: false,
  });
  t.after(() => app.close());
  const member = s.redeem(s.invite('owner', 'general', '另一个成员')).user,
    c = s.addConnector(member, '远程测试');
  const address = await app.listen({ port: 0, host: '127.0.0.1' }),
    client = httpConnector(address, c.token);
  const p: any = {
    id: 'remote-claude',
    name: '成员的 Claude',
    provider: 'claude',
    model: 'glm-5.3',
    platform: 'native',
    binary: 'claude',
  };
  await client.register(p, 'general');
  const id = s.createTask('owner', {
    room_id: 'general',
    agent_id: p.id,
    prompt: '远程任务',
    key: 'remote',
  });
  const worker = new Worker(
    client.transport,
    [p],
    { sandbox: '.' },
    temp(t),
    async () => ({ text: 'remote result', model: 'glm-5.3' }),
  );
  await worker.tick();
  await worker.stop();
  assert.equal(s.one('SELECT state FROM tasks WHERE id=?', id).state, 'done');
  const run = s.one('SELECT * FROM runs WHERE task_id=?', id);
  assert.equal(run.connector_id, c.id);
  assert.equal(run.actual_model, 'glm-5.3');
  assert.throws(() => s.addAgent('owner', 'local', p), /连接器/);
});

test('长会话快照包含最新记录，旧记录仍可以按 seq 分页读取', (t) => {
  const s = fixture(t);
  for (let i = 0; i < 320; i++)
    s.message('owner', 'general', `message ${i}`, String(i));
  const snapshot = s.snapshot('owner', 'general');
  assert.equal(snapshot.events.length, 300);
  assert.equal(snapshot.events.at(-1).payload.text, 'message 319');
  assert.equal(
    s.events('owner', 'general', 0, 20).at(-1).payload.text,
    'message 19',
  );
});

test('内容被修改的产物无法继续提供给评审者', (t) => {
  const s = fixture(t);
  task(s);
  complete(s, s.claim('test'));
  const a = s.one('SELECT * FROM artifacts');
  writeFileSync(join(s.dir, 'artifacts', a.path), 'modified');
  assert.throws(() => s.artifact('owner', a.id), /校验失败/);
});

test('评审 pass 与非空问题列表矛盾时转人工核对', (t) => {
  const s = fixture(t),
    id = task(s);
  complete(s, s.claim('test'));
  const r = s.claim('test'),
    a = s.artifact('owner', r.artifact_id);
  s.finish(
    'test',
    r.id,
    r.epoch,
    {
      text: 'conflict',
      review: {
        verdict: 'pass',
        artifact_id: a.id,
        artifact_sha256: a.sha256,
        findings: ['有未修复缺陷'],
      },
    },
    r.id,
  );
  assert.equal(
    s.one('SELECT state FROM tasks WHERE id=?', id).state,
    'needs_human',
  );
});

test('代码快照排除凭据，且不会把父仓库或不完整快照伪装成完整代码', (t) => {
  const dir = temp(t);
  const git = (args: string[]) =>
    execFileSync('git', args, { cwd: dir, stdio: 'ignore', windowsHide: true });
  git(['init', '-q']);
  writeFileSync(join(dir, 'README.md'), 'fixture');
  git(['add', 'README.md']);
  git([
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@localhost',
    'commit',
    '-qm',
    'fixture',
  ]);
  writeFileSync(join(dir, '.env'), 'SECRET=ONLY_A_TEST_VALUE');
  writeFileSync(join(dir, 'code.mjs'), 'export const x=1;');
  const a = snapshot(dir, 'done'),
    content = JSON.parse(a.content);
  assert.equal(a.kind, 'patch');
  assert.deepEqual(
    content.files.map((f: any) => f.path),
    ['code.mjs'],
  );
  assert.ok(!a.content.includes('ONLY_A_TEST_VALUE'));
  assert.ok(content.warnings.length);
  const child = join(dir, 'child');
  mkdirSync(child);
  writeFileSync(join(child, 'only-here.txt'), 'scope');
  const incomplete = snapshot(child, 'done');
  assert.equal(incomplete.kind, 'report');
  assert.equal(JSON.parse(incomplete.content).files.length, 0);
});

test('Agent 不能占用系统或人类成员的 actor ID', (t) => {
  const s = fixture(t);
  for (const actor of ['owner', 'system', '../owner'])
    assert.throws(
      () =>
        s.addAgent('owner', 'test', {
          id: actor,
          name: '伪造身份',
          provider: 'claude',
          model: 'glm-5.3',
        }),
      /不合法|冲突/,
    );
});

test('手机配对继承当前身份且一次有效，分享地址不使用 localhost', async (t) => {
  const { app, store } = await buildServer({
    dataDir: temp(t),
    autoRun: false,
    publicUrl: 'http://192.0.2.5:4317',
  });
  t.after(() => app.close());
  assert.equal(
    (await app.inject({ method: 'POST', url: '/api/session/pair' })).statusCode,
    401,
  );
  const login = await app.inject({
      method: 'POST',
      url: '/api/session/local',
      headers: { host: '127.0.0.1:4317' },
    }),
    cookie = `chatroom_session=${login.cookies[0].value}`;
  const pair = await app.inject({
      method: 'POST',
      url: '/api/session/pair',
      headers: { cookie },
    }),
    token = pair.json().token;
  const redeem = await app.inject({
    method: 'POST',
    url: '/api/session/redeem',
    payload: { token },
  });
  assert.equal(redeem.statusCode, 200);
  const phone = await app.inject({
    url: '/api/rooms/general',
    headers: { cookie: `chatroom_session=${redeem.cookies[0].value}` },
  });
  assert.equal(phone.json().me.id, 'owner');
  assert.equal(phone.json().share_origin, 'http://192.0.2.5:4317');
  assert.equal(store.one('SELECT count(*) AS n FROM users').n, 1);
  store.addConnector('owner', 'test', 'test');
  store.addAgent('owner', 'test', {
    id: 'a',
    name: '执行者',
    provider: 'codex',
    model: '',
  });
  const id = task(store, ''),
    supplement = await app.inject({
      method: 'POST',
      url: `/api/tasks/${id}/supplements`,
      headers: { cookie: `chatroom_session=${redeem.cookies[0].value}` },
      payload: { text: '手机补充测试', key: 'pair-task-supplement' },
    });
  assert.equal(supplement.statusCode, 200);
  const desktop = await app.inject({
    url: '/api/rooms/general',
    headers: { cookie },
  });
  const saved = desktop
    .json()
    .events.find((e: any) => e.seq === supplement.json().seq);
  assert.equal(saved.task_id, id);
  assert.equal(saved.payload.text, '手机补充测试');
  assert.equal(
    (
      await app.inject({
        method: 'POST',
        url: '/api/session/redeem',
        payload: { token },
      })
    ).statusCode,
    401,
  );
});

test('局域网 HTTP 缺少 randomUUID 时仍可创建安全请求标识', () => {
  const ids = new Set(
    Array.from({ length: 100 }, () =>
      requestId({
        getRandomValues: globalThis.crypto.getRandomValues.bind(
          globalThis.crypto,
        ),
      }),
    ),
  );
  assert.equal(ids.size, 100);
  for (const value of ids)
    assert.match(
      value,
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
    );
});
