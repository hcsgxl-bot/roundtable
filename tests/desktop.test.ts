import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildServer } from '../apps/server/index.ts';
import { dispatchPlan } from '../packages/contracts/mentions.ts';
import { decodeFiles } from '../apps/server/uploads.ts';
import { providerProgress } from '../packages/connector/provider.ts';
const agents = [
  { id: 'codex', name: 'Codex', provider: 'codex', model: '' },
  { id: 'claude', name: 'Claude Code', provider: 'claude', model: '' },
];
async function fixture(t: any) {
  const root = mkdtempSync(join(tmpdir(), 'chatroom-inputs-'));
  const dataDir = join(root, 'service');
  const srv = await buildServer({ dataDir, autoRun: false });
  t.after(async () => {
    await srv.app.close();
    rmSync(root, { recursive: true, force: true });
  });
  srv.store.addConnector('owner', '连接器', 'c');
  for (const a of agents) srv.store.addAgent('owner', 'c', a);
  const headers = {
    host: '127.0.0.1',
    cookie: 'chatroom_session=' + srv.store.token('owner'),
  };
  return { ...srv, root, dataDir, headers };
}
test('顺序通知支持具名交接、唯一同伴和截图中的自然语言', () => {
  for (const text of [
    '@Codex 看目录，然后通知 @Claude',
    '@Codex 看目录，告诉另一个Agent',
    '请检查一下project里面的目录内容，然后告知另一个agent @Claude，你能@另一个agent吗',
  ]) {
    const plan = dispatchPlan(text, agents);
    assert.equal(plan.error, '');
    assert.equal(plan.notifyId, 'claude');
    assert.deepEqual(plan.executorIds, ['codex']);
  }
  assert.ok(
    dispatchPlan('@Codex 检查后通知另一位成员', [
      ...agents,
      { id: 'third', name: '第三位', provider: 'other' },
    ]).error,
  );
  assert.deepEqual(dispatchPlan('请通知 @Claude', agents).executorIds, [
    'claude',
  ]);
  assert.ok(dispatchPlan('@Codex 检查，不要通知 @Claude', agents).error);
  assert.equal(
    dispatchPlan('@Claude 你能@另一个agent吗', agents).mode,
    'broadcast',
  );
});
test('原生执行进度只发布动作类型，省略命令、路径和模型文本', () => {
  assert.equal(
    providerProgress('codex', {
      type: 'item.started',
      item: { type: 'command_execution', command: 'cat private.txt' },
    }),
    '正在运行命令',
  );
  assert.equal(
    providerProgress('claude', {
      type: 'assistant',
      message: {
        content: [
          {
            type: 'tool_use',
            name: 'Write',
            input: { file_path: 'private.txt' },
          },
        ],
      },
    }),
    '正在更新文件',
  );
  assert.equal(
    providerProgress('codex', {
      type: 'item.completed',
      item: { type: 'reasoning', text: '模型内部文本' },
    }),
    '',
  );
});
test('通知原文在成功后投递一次；故障和撤权阻断交接', async (t) => {
  const { store: s } = await fixture(t);
  const submit = (key: string) =>
    s.dispatch('owner', 'general', '@Codex 做完通知 @Claude', 'sandbox', key)
      .task_ids[0];
  const task = submit('1'),
    run = s.claim('c');
  assert.deepEqual(run.roster.sort(), ['@Claude', '@Codex']);
  assert.equal(s.all('SELECT * FROM runs').length, 1);
  const result = { text: '只读检查完成 @Codex' };
  s.finish('c', run.id, run.epoch, result, 'one');
  s.finish('c', run.id, run.epoch, result, 'one');
  assert.equal(
    s.events('owner', 'general', 0).filter((e) => e.type === 'task.notified')
      .length,
    1,
  );
  assert.equal(s.claim('c'), null);
  assert.equal(s.one('SELECT state FROM tasks WHERE id=?', task).state, 'done');
  submit('2');
  const failed = s.claim('c');
  s.fail('c', failed.id, failed.epoch, '失败');
  assert.equal(s.claim('c'), null);
  submit('3');
  const revoked = s.claim('c');
  s.setGrant('owner', 'general', 'claude', false);
  assert.throws(() => s.finish('c', revoked.id, revoked.epoch, result, 'late'));
  assert.equal(s.claim('c'), null);
});
test('升级成功的待确认任务保留迁移记录与原结果，旧客户端重试没有人工回执', async (t) => {
  const { store: s, dataDir } = await fixture(t);
  const task = s.dispatch('owner', 'general', '@Codex 检查', 'sandbox', 'old')
    .task_ids[0];
  const run = s.claim('c');
  s.finish('c', run.id, run.epoch, { text: '旧回复' }, 'old-result');
  s.exec("UPDATE tasks SET state='awaiting_acceptance' WHERE id=?", task);
  s.db.exec('PRAGMA user_version=2');
  const next = await buildServer({ dataDir, autoRun: false });
  try {
    assert.equal(
      next.store.one('SELECT state FROM tasks WHERE id=?', task).state,
      'done',
    );
    next.store.accept('owner', task, 1);
    next.store.supplement('owner', task, '在相同项目继续检查', 'continue');
    assert.equal(next.store.claim('c').task_version, 2);
    const events = next.store.events('owner', 'general', 0);
    assert.equal(
      events.filter((e) => e.payload.reason === 'automatic_completion').length,
      1,
    );
    assert.ok(events.some((e) => e.payload.text === '旧回复'));
    assert.ok(!events.some((e) => e.type === 'task.accepted'));
  } finally {
    await next.app.close();
  }
});
test('附件与消息幂等提交，只有房间成员可下载，执行请求取得原件', async (t) => {
  const { app, store: s, headers } = await fixture(t);
  const payload = {
    text: '@Codex 阅读附件',
    key: 'file',
    attachments: [
      { name: '说明.txt', data: Buffer.from('case123').toString('base64') },
    ],
  };
  const send = () =>
    app.inject({
      method: 'POST',
      url: '/api/rooms/general/dispatches',
      headers,
      payload,
    });
  const first = await send();
  assert.equal(first.statusCode, 200);
  assert.equal((await send()).json().replayed, true);
  assert.equal(s.one('SELECT count(*) AS n FROM attachments').n, 1);
  const run = s.claim('c');
  assert.deepEqual(run.attachments, payload.attachments);
  const event = s.events('owner', 'general', 0)[0],
    file = event.payload.attachments[0];
  assert.equal(file.data, undefined);
  const url = '/api/rooms/general/attachments/' + file.id;
  assert.equal((await app.inject({ url })).statusCode, 401);
  const get = await app.inject({ url, headers });
  assert.equal(get.body, 'case123');
  assert.match(get.headers['content-disposition'] as string, /^attachment/);
  s.exec("INSERT INTO users VALUES('other','访客')");
  assert.equal(
    (
      await app.inject({
        url,
        headers: { cookie: 'chatroom_session=' + s.token('other') },
      })
    ).statusCode,
    403,
  );
  const second = s.createRoom('owner', '其他', [], 'r');
  assert.equal(
    (await app.inject({ url: url.replace('general', second.id), headers }))
      .statusCode,
    404,
  );
  const fileOnly = await app.inject({
    method: 'POST',
    url: '/api/rooms/general/dispatches',
    headers,
    payload: { ...payload, key: 'only', text: '' },
  });
  assert.equal(fileOnly.statusCode, 200);
  assert.deepEqual(fileOnly.json().task_ids, []);
  assert.throws(() => decodeFiles([{ name: '../bad', data: '' }]));
  assert.throws(() => decodeFiles([{ name: 'bad', data: '??' }]));
  assert.throws(() =>
    decodeFiles([
      { name: 'big', data: Buffer.alloc(4194305).toString('base64') },
    ]),
  );
});
test('新建和更换工作目录使用已有目录，拒绝远程改绑，重启恢复，不改写用户文件', async (t) => {
  const { app, store: s, root, headers, dataDir } = await fixture(t);
  const path = join(root, '项目 A');
  mkdirSync(path);
  const create = () =>
    app.inject({
      method: 'POST',
      url: '/api/rooms',
      headers,
      payload: { name: '已有项目', key: 'one', folder: path },
    });
  const res = await create();
  assert.equal(res.statusCode, 200, res.body);
  const project = res.json();
  assert.equal((await create()).json().id, project.id);
  assert.equal(project.path, undefined);
  const put = (folder: string, remoteAddress = '127.0.0.1') =>
    app.inject({
      method: 'PUT',
      url: '/api/rooms/general/folder',
      headers,
      remoteAddress,
      payload: { path: folder },
    });
  assert.equal((await put(path)).statusCode, 409);
  assert.equal((await put(path, '192.168.3.10')).statusCode, 403);
  assert.equal((await put('missing')).statusCode, 400);
  const dir = join(root, 'another');
  mkdirSync(dir);
  assert.equal((await put(dir)).statusCode, 200);
  const snapshot = (remoteAddress?: string, requestHeaders = headers) =>
    app.inject({
      url: '/api/rooms/general',
      headers: requestHeaders,
      remoteAddress,
    });
  assert.equal(
    (await snapshot()).json().local_folder,
    realpathSync.native(dir),
  );
  assert.equal((await snapshot('192.168.3.10')).json().local_folder, undefined);
  const member = s.redeem(s.invite('owner', 'general', '成员'));
  assert.equal(
    (
      await snapshot('127.0.0.1', {
        ...headers,
        cookie: `chatroom_session=${member.token}`,
      })
    ).json().local_folder,
    undefined,
  );
  s.dispatch('owner', 'general', '@Codex 工作', 'sandbox', 'pending');
  assert.equal((await put(root)).statusCode, 409);
  // Start a second server with no providers to verify the persisted worker mapping.
  const next = await buildServer({ dataDir, profiles: [] });
  try {
    assert.equal(
      next.worker?.projects[project.project_key],
      realpathSync.native(path),
    );
    assert.equal(next.worker?.projects.sandbox, realpathSync.native(dir));
    assert.deepEqual(readdirSync(path), []);
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    await next.app.close();
  }
});
