import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Store } from '../apps/server/store.ts';
import { roomDelta } from '../apps/server/room-delta.ts';
import {
  sessionFiles,
  workspaceNotice,
  workspaceSignature,
} from '../packages/connector/session.ts';
import { taskPrompt } from '../packages/connector/prompts.ts';
import type { RunRequest, AgentConfig } from '../packages/contracts/index.ts';

function setup(t: any) {
  const root = mkdtempSync(join(tmpdir(), 'chatroom-sessions-'));
  const s = new Store(root);
  t.after(() => {
    s.close();
    rmSync(root, { recursive: true, force: true });
  });
  s.addConnector('owner', 'local', 'c');
  for (const [id, name] of [
    ['a', 'Codex'],
    ['b', 'Claude'],
  ])
    s.addAgent('owner', 'c', {
      id,
      name,
      provider: id === 'a' ? 'codex' : 'claude',
      model: '',
    });
  return { s, root };
}

test('成功事务提交领取时的游标，失败、重放、并发消息和重置各自隔离', (t) => {
  const { s } = setup(t);
  const submit = (text: string, key: string) =>
    s.dispatch('owner', 'general', text, 'sandbox', key);
  submit('@Codex first', '1');
  const first = s.claim('c');
  assert.deepEqual(first.context, []);
  s.message('owner', 'general', 'during first', 'later');
  const result = { text: 'my own result', sessionId: 'native' };
  s.finish('c', first.id, first.epoch, result, 'finish');
  const before = s.one('SELECT * FROM agent_sessions');
  s.finish('c', first.id, first.epoch, result, 'finish');
  assert.deepEqual(s.one('SELECT * FROM agent_sessions'), before);
  submit('@Codex second', '2');
  const second = s.claim('c');
  assert.equal(second.previous_run, first.id);
  assert.deepEqual(
    second.context.map((e) => e.text),
    ['during first'],
  );
  assert.throws(() => s.resetSession('owner', 'general', 'a'), /等待/);
  s.fail('c', second.id, second.epoch, 'interrupted');
  assert.equal(
    s.one('SELECT last_seen_seq FROM agent_sessions').last_seen_seq,
    before.last_seen_seq,
  );
  submit('@Codex third', '3');
  const third = s.claim('c');
  assert.ok(!third.previous_run);
  assert(third.context.some((e) => e.text === 'during first'));
  s.finish('c', third.id, third.epoch, result, 'finish3');
  const member = s.redeem(s.invite('owner', 'general', 'guest')).user;
  assert.throws(() => s.resetSession(member, 'general', 'a'), /所有者/);
  s.resetSession('owner', 'general', 'a');
  assert.equal(s.all('SELECT * FROM agent_sessions').length, 0);
});

test('通知被动同步，明确下游动作领取一次；增量带序号、预算和截断标记', (t) => {
  const { s } = setup(t);
  for (let i = 0; i < 30; i++)
    s.message('owner', 'general', 'long' + i + '字'.repeat(2000), String(i));
  const delta = roomDelta(s, 'general', 'a', 'none', 0, 10000);
  assert.match(delta[0].text, /折叠/);
  assert.match(delta.at(-1).text, /truncated/);
  assert(JSON.stringify(delta).length <= 12000);
  assert(delta.at(-1).created_at > 0);
  const ids = s.dispatch(
    'owner',
    'general',
    '@Codex 查目录，然后让 @Claude 分析风险',
    'sandbox',
    'handoff',
  ).task_ids;
  assert.equal(ids.length, 1);
  const first = s.claim('c');
  s.finish('c', first.id, first.epoch, { text: '这里有配置文件' }, 'done');
  const next = s.claim('c');
  assert.equal(next.phase, 'handoff');
  assert.equal(next.agent_id, 'b');
  assert(next.prompt.includes('分析风险'));
  assert(next.context.some((e) => e.text === '这里有配置文件'));
  s.finish(
    'c',
    next.id,
    next.epoch,
    { text: '检查完毕', sessionId: 'b-native' },
    'handed',
  );
  assert.equal(
    s.one('SELECT state FROM tasks WHERE id=?', ids[0]).state,
    'done',
  );
  assert.equal(s.claim('c'), null);
});

test('本地会话绑定房间、模型与规范目录，工作区提醒识别同一脏文件的再次变化', (t) => {
  const { root } = setup(t);
  const project = join(root, 'project');
  mkdirSync(project);
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: project, stdio: 'ignore' });
  git('init');
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@localhost',
    'commit',
    '--allow-empty',
    '-m',
    'initial',
  );
  const config = {
    provider: 'codex',
    name: 'Coder',
    model: 'm',
  } as AgentConfig;
  const run = {
    id: 'one',
    room_id: 'r',
    agent_id: 'a',
    phase: 'execute',
    prompt: 'Do this',
  } as RunRequest;
  const dir = join(root, 'connector');
  sessionFiles(dir, config, run, project).save('native');
  const continuation = { ...run, id: 'two', previous_run: 'one' };
  assert.equal(
    sessionFiles(dir, config, continuation, project).prior?.sessionId,
    'native',
  );
  assert.equal(
    sessionFiles(dir, { ...config, model: 'other' }, continuation, project)
      .prior,
    undefined,
  );
  assert.equal(
    sessionFiles(
      dir,
      config,
      { ...continuation, room_id: 'different' },
      project,
    ).prior,
    undefined,
  );
  assert.equal(sessionFiles(dir, config, continuation, root).prior, undefined);
  writeFileSync(join(project, 'dirty.txt'), 'one');
  const before = workspaceSignature(project);
  writeFileSync(join(project, 'dirty.txt'), 'two modified');
  assert.match(workspaceNotice(project, before), /dirty.txt/);
  const prompt = taskPrompt(
    config,
    { ...run, prompt: '</current_task> hi' },
    undefined,
    false,
    '重新读取 dirty.txt',
  );
  assert(!prompt.includes('你是房间成员'));
  assert(prompt.indexOf('room_delta') < prompt.indexOf('current_task'));
  assert.equal(prompt.match(/<\/current_task>/g)?.length, 1);
});
