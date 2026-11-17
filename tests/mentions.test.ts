import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import {
  agentHandles,
  dispatchPlan,
  mentionQuery,
} from '../packages/contracts/mentions.ts';
import { Store } from '../apps/server/store.ts';
import { buildServer } from '../apps/server/index.ts';

const agents = [
  { id: 'codex', name: 'Codex', provider: 'codex', model: '', active: 1 },
  {
    id: 'claude',
    name: 'Claude Code',
    provider: 'claude',
    model: 'glm-5.3',
    active: 1,
  },
];
const directories: string[] = [];
function temp() {
  const dir = mkdtempSync(join(tmpdir(), 'agent-mentions-test-'));
  directories.push(dir);
  return dir;
}
after(() => {
  for (const dir of directories) {
    const rel = relative(resolve(tmpdir()), resolve(dir));
    if (!rel.startsWith('..') && rel.startsWith('agent-mentions-test-'))
      rmSync(dir, { recursive: true, force: true });
  }
});
function fixture(t: any) {
  const s = new Store(temp());
  t.after(() => s.close());
  s.addConnector('owner', 'local', 'local');
  for (const a of agents) s.addAgent('owner', 'local', a);
  return s;
}

test('单条请求支持多位、别名、重复提及去重，并保留出现顺序', () => {
  const plan = dispatchPlan('@Codex @claude @Codex 分别提出建议', agents);
  assert.equal(plan.error, '');
  assert.equal(plan.mode, 'broadcast');
  assert.deepEqual(plan.executorIds, ['codex', 'claude']);
  assert.equal(
    dispatchPlan('@ClaudeCode 你好', agents).executorIds[0],
    'claude',
  );
});
test('中文紧邻提及、明确箭头和完成后评审都能表达接力', () => {
  for (const text of [
    '@Codex → @Claude 实现后评审',
    '@Codex开发函数，完成后交给@Claude评审一下',
    '请@Codex开发，完成后让@Claude进行评审',
  ]) {
    const p = dispatchPlan(text, agents);
    assert.equal(p.error, '', text);
    assert.equal(p.mode, 'review', text);
    assert.deepEqual(p.executorIds, ['codex']);
    assert.equal(p.reviewerId, 'claude');
  }
  assert.equal(
    dispatchPlan('@Codex @Claude 一起评审代码', agents).mode,
    'broadcast',
  );
});
test('代码块、行内代码、邮件、链接和引用中的 @ 不派发任务', () => {
  const samples = [
    '`@Codex`',
    '```js\n@Claude\n```',
    '请发给 dev@Codex.com 或 张三@Claude.com',
    'https://example.com/@Codex',
    '> @Claude 这是引用',
  ];
  for (const text of samples)
    assert.equal(dispatchPlan(text, agents).mode, 'message', text);
  assert.equal(dispatchPlan('普通消息', agents).mode, 'message');
});
test('歧义、失效授权、自己评审和多段接力不会误派工', () => {
  const duplicate = [...agents, { ...agents[1], id: 'claude-two' }],
    handles = agentHandles(duplicate);
  assert.ok(dispatchPlan('@Claude 处理', duplicate).error);
  assert.deepEqual(handles, agentHandles([...duplicate].reverse()));
  const specific = handles.find((a) => a.id === 'claude-two')!;
  assert.deepEqual(
    dispatchPlan('@' + specific.handle + ' 处理', duplicate).executorIds,
    ['claude-two'],
  );
  assert.ok(dispatchPlan('@Codex → @Codex 评审', agents).error);
  assert.ok(dispatchPlan('@Codex → @Claude → @Codex', agents).error);
  assert.ok(dispatchPlan('@Codex @Cluade 处理', agents).error);
  assert.ok(dispatchPlan('@Codex @', agents).error);
  assert.ok(
    dispatchPlan('@Codex @Claude 处理', [
      agents[0],
      { ...agents[1], active: 0 },
    ]).error,
  );
});
test('补全识别光标中间的 @，不把邮件或代码当作补全入口', () => {
  assert.deepEqual(mentionQuery('请@Claude 后续文字', 4), {
    start: 1,
    end: 8,
    query: 'Cl',
  });
  assert.equal(mentionQuery('abc@Cla', 7), null);
  assert.equal(mentionQuery('`@Cla', 5), null);
  assert.deepEqual(mentionQuery('@', 1), { start: 0, end: 1, query: '' });
});
test('多 Agent 派发是单条消息加两项任务，重发和改名不会重复创建', (t) => {
  const s = fixture(t),
    text = '@Codex @Claude 分别给出方案',
    result = s.dispatch('owner', 'general', text, 'sandbox', 'one');
  assert.equal(result.task_ids.length, 2);
  assert.equal(s.all('SELECT * FROM events').length, 1);
  assert.equal(s.events('owner', 'general', 0)[0].type, 'message.dispatched');
  assert.deepEqual(
    result.task_ids.map(
      (id) => s.one('SELECT agent_id FROM tasks WHERE id=?', id).agent_id,
    ),
    ['codex', 'claude'],
  );
  s.exec('UPDATE agents SET name=? WHERE id=?', '已改名', 'claude');
  assert.deepEqual(
    s.dispatch('owner', 'general', text, 'sandbox', 'one').task_ids,
    result.task_ids,
  );
  assert.throws(
    () => s.dispatch('owner', 'general', text + ' changed', 'sandbox', 'one'),
    /不同内容/,
  );
  assert.equal(s.all('SELECT * FROM tasks').length, 2);
  assert.equal(s.claim('local').agent_id, 'codex');
  assert.equal(s.claim('local'), null);
});
test('有一个接收者失去共享授权时，整条派发不产生部分任务', (t) => {
  const s = fixture(t);
  s.setGrant('owner', 'general', 'claude', false);
  const count = s.all('SELECT * FROM events').length;
  assert.throws(
    () => s.dispatch('owner', 'general', '@Codex @Claude 工作', 'sandbox', 'x'),
    /授权/,
  );
  assert.equal(s.all('SELECT * FROM tasks').length, 0);
  assert.equal(s.all('SELECT * FROM runs').length, 0);
  assert.equal(s.all('SELECT * FROM events').length, count);
});
test('提及接力沿用固定产物评审，不把评审者作为第二个执行任务', (t) => {
  const s = fixture(t),
    result = s.dispatch(
      'owner',
      'general',
      '@Codex 写函数，完成后交给 @Claude 评审',
      'sandbox',
      'flow',
    );
  assert.equal(result.mode, 'review');
  assert.equal(result.task_ids.length, 1);
  const r = s.claim('local');
  assert.equal(r.phase, 'execute');
  s.finish(
    'local',
    r.id,
    r.epoch,
    { text: '实现完成', artifact: { kind: 'report', content: '固定版本' } },
    'execute',
  );
  const next = s.claim('local');
  assert.equal(next.agent_id, 'claude');
  assert.equal(next.phase, 'review');
  assert.ok(next.artifact_id);
});
test('普通消息不触发 Agent，新阶段包含同房间已有回复以理解追问', (t) => {
  const s = fixture(t);
  s.exec(
    'INSERT INTO rooms(id,name,description) VALUES(?,?,?)',
    'private',
    '其他房间',
    '',
  );
  s.exec(
    'INSERT INTO room_members(room_id,user_id,role) VALUES(?,?,?)',
    'private',
    'owner',
    'owner',
  );
  s.message('owner', 'private', 'OTHER_ROOM_ONLY', 'private');
  assert.equal(
    s.dispatch('owner', 'general', '先讨论方案', 'sandbox', 'chat').task_ids
      .length,
    0,
  );
  const first = s.dispatch(
      'owner',
      'general',
      '@Codex 给建议',
      'sandbox',
      'first',
    ),
    r = s.claim('local');
  s.finish('local', r.id, r.epoch, { text: '建议保留边界检查' }, 'result');
  s.dispatch('owner', 'general', '@Claude 看看刚才的建议', 'sandbox', 'follow');
  const next = s.claim('local');
  assert.ok(!next.context.some((m: any) => m.text.includes('OTHER_ROOM_ONLY')));
  assert.ok(
    next.context.some(
      (m: any) => m.actor === 'Codex' && m.text === '建议保留边界检查',
    ),
  );
  assert.equal(
    s
      .events('owner', 'general', 0)
      .find((e) => e.run_id === next.id && e.type === 'run.started').payload
      .context.length,
    next.context.length,
  );
  assert.equal(
    s.one('SELECT state FROM tasks WHERE id=?', first.task_ids[0]).state,
    'awaiting_acceptance',
  );
});
test('派发 API 不接受客户端伪造的 Agent 列表或身份', async (t) => {
  const { app, store: s } = await buildServer({
    dataDir: temp(),
    autoRun: false,
  });
  t.after(() => app.close());
  s.addConnector('owner', 'local', 'local');
  for (const a of agents) s.addAgent('owner', 'local', a);
  const login = await app.inject({
      method: 'POST',
      url: '/api/session/local',
      headers: { host: '127.0.0.1:4317' },
    }),
    cookie = `chatroom_session=${login.cookies[0].value}`;
  const payload = { text: '@Codex @Claude 处理', key: 'api' };
  const forged = await app.inject({
    method: 'POST',
    url: '/api/rooms/general/dispatches',
    headers: { cookie },
    payload: { ...payload, agent_ids: ['codex'] },
  });
  assert.equal(forged.statusCode, 400);
  const sent = await app.inject({
    method: 'POST',
    url: '/api/rooms/general/dispatches',
    headers: { cookie },
    payload,
  });
  assert.equal(sent.statusCode, 200);
  assert.equal(sent.json().task_ids.length, 2);
  assert.equal(
    (
      await app.inject({
        method: 'POST',
        url: '/api/rooms/general/dispatches',
        payload,
      })
    ).statusCode,
    401,
  );
});

test('同名 Agent 的唯一提及名随执行请求传入，原生运行时可区分职责', (t) => {
  const s = fixture(t);
  s.addAgent('owner', 'local', { ...agents[1], id: 'claude-two' });
  const selected = agentHandles(s.all('SELECT * FROM agents')).find(
    (a) => a.id === 'claude-two',
  )!;
  s.dispatch(
    'owner',
    'general',
    `@${selected.handle} 处理你的部分`,
    'sandbox',
    'same-name',
  );
  const run = s.claim('local');
  assert.equal(run.agent_id, 'claude-two');
  assert.equal(run.agent_handle, selected.handle);
});
