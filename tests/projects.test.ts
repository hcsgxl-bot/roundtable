import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../apps/server/store.ts';
import { buildServer } from '../apps/server/index.ts';
import { managedProjectPath } from '../apps/server/projects.ts';

const directories: string[] = [];
after(() => {
  for (const dir of directories) {
    const rel = relative(resolve(tmpdir()), resolve(dir));
    if (!rel.startsWith('..') && rel.startsWith('agent-chatroom-projects-'))
      rmSync(dir, { recursive: true, force: true });
  }
});
function temp(t: any) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-chatroom-projects-'));
  directories.push(dir);
  return dir;
}
function fixture(t: any) {
  const s = new Store(temp(t));
  t.after(() => s.close());
  s.addConnector('owner', 'test', 'test');
  s.addAgent('owner', 'test', {
    id: 'a',
    name: 'Codex',
    provider: 'codex',
    model: '',
  });
  return s;
}
test('项目创建幂等，名称、个人置顶、归档及独立目录标识重开后保留', (t) => {
  const dir = temp(t);
  let s = new Store(dir);
  const a = s.createRoom('owner', '项目 A', [], 'a'),
    b = s.createRoom('owner', '项目 B', [], 'b');
  assert.notEqual(a.project_key, b.project_key);
  assert.notEqual(a.project_key, 'sandbox');
  assert.equal(s.createRoom('owner', '项目 A', [], 'a').id, a.id);
  assert.throws(() => s.createRoom('owner', 'different', [], 'a'), {
    statusCode: 409,
  });
  s.updateRoom('owner', a.id, { name: '新名字', archived: true });
  s.pinRoom('owner', a.id, true);
  s.close();
  s = new Store(dir);
  t.after(() => s.close());
  const row = s.rooms('owner').find((r) => r.id === a.id);
  assert.equal(row.name, '新名字');
  assert.equal(row.pinned, 1);
  assert.equal(row.archived, 1);
  assert.equal(row.project_key, a.project_key);
  s.updateRoom('owner', a.id, { archived: false });
  assert.equal(s.rooms('owner')[0].id, a.id);
});
test('项目隔离消息、任务、上下文和执行目录，拒绝客户端指定其他项目', (t) => {
  const s = fixture(t),
    a = s.createRoom('owner', 'A', ['a'], 'a'),
    b = s.createRoom('owner', 'B', ['a'], 'b');
  s.dispatch('owner', a.id, '只属于 A 的消息', undefined, 'message');
  const d = s.dispatch('owner', b.id, '@Codex 处理 B', undefined, 'b');
  assert.equal(
    s.one('SELECT project_key FROM tasks WHERE id=?', d.task_ids[0])
      .project_key,
    b.project_key,
  );
  assert.ok(
    !s
      .snapshot('owner', b.id)
      .events.some((e) => e.payload.text?.includes('只属于 A')),
  );
  assert.equal(s.snapshot('owner', a.id).tasks.length, 0);
  const run = s.claim('test');
  assert.equal(run.project_key, b.project_key);
  const activity = s.snapshot('owner', a.id).agent_activity;
  assert.equal(activity[0].state, 'running');
  assert.ok(!JSON.stringify(activity).includes('处理 B'));
  assert.ok(!JSON.stringify(run.context).includes('只属于 A'));
  assert.throws(
    () => s.dispatch('owner', a.id, '@Codex 偷换目录', b.project_key, 'bad'),
    { statusCode: 400 },
  );
  assert.throws(
    () =>
      s.createTask('owner', {
        room_id: a.id,
        agent_id: 'a',
        project_key: 'sandbox',
        prompt: 'bad',
        key: 'bad',
      }),
    { statusCode: 400 },
  );
});
test('其他项目的成员和他人 Agent 不会随新项目自动继承，管理操作校验所有者', (t) => {
  const s = fixture(t),
    token = s.invite('owner', 'general', '成员'),
    member = s.authenticate(token, 'invite').user_id;
  s.addConnector(member, 'remote', 'remote');
  s.addAgent(member, 'remote', {
    id: 'other',
    name: '他人 Agent',
    provider: 'claude',
    model: '',
  });
  assert.throws(() => s.createRoom('owner', '越权', ['a', 'other'], 'bad'), {
    statusCode: 403,
  });
  assert.equal(s.rooms('owner').length, 1);
  const room = s.createRoom('owner', '私有项目', ['a'], 'room');
  assert.throws(() => s.snapshot(member, room.id), { statusCode: 403 });
  assert.equal(s.snapshot('owner', room.id).agents.length, 1);
  const invite = s.invite('owner', room.id, '新成员'),
    guest = s.authenticate(invite, 'invite').user_id;
  assert.throws(() => s.updateRoom(guest, room.id, { name: '越权' }), {
    statusCode: 403,
  });
  s.pinRoom(guest, room.id, true);
  assert.equal(s.rooms(guest)[0].pinned, 1);
  assert.equal(s.rooms('owner').find((r) => r.id === room.id).pinned, 0);
});
test('有未结束任务不能归档，归档项目只读，恢复后保留历史', (t) => {
  const s = fixture(t),
    room = s.createRoom('owner', 'A', ['a'], 'room');
  const d = s.dispatch('owner', room.id, '@Codex 工作', undefined, 'work');
  assert.throws(
    () =>
      s.updateRoom('owner', room.id, { name: '不得部分更新', archived: true }),
    { statusCode: 409 },
  );
  assert.equal(s.snapshot('owner', room.id).room.name, 'A');
  s.stopTask('owner', d.task_ids[0]);
  s.updateRoom('owner', room.id, { archived: true });
  assert.throws(() => s.message('owner', room.id, 'new', 'm'), {
    statusCode: 409,
  });
  assert.throws(
    () => s.dispatch('owner', room.id, '@Codex 工作', undefined, 'new'),
    { statusCode: 409 },
  );
  assert.equal(s.claim('test'), null);
  s.updateRoom('owner', room.id, { archived: false });
  assert.ok(s.message('owner', room.id, '恢复后的消息', 'new'));
  assert.equal(s.snapshot('owner', room.id).tasks[0].state, 'cancelled');
});
test('原数据库升级后保留工作室、成员和记录，迁移可重复打开', (t) => {
  const dir = temp(t),
    db = new DatabaseSync(join(dir, 'chatroom.sqlite'));
  db.exec(
    "CREATE TABLE rooms(id TEXT PRIMARY KEY,name TEXT NOT NULL,description TEXT NOT NULL DEFAULT '');CREATE TABLE room_members(room_id TEXT,user_id TEXT,role TEXT NOT NULL,PRIMARY KEY(room_id,user_id));INSERT INTO rooms VALUES('general','原工作室','');INSERT INTO room_members VALUES('general','owner','owner');PRAGMA user_version=1;",
  );
  db.close();
  let s = new Store(dir);
  s.message('owner', 'general', '旧记录', 'old');
  s.close();
  s = new Store(dir);
  t.after(() => s.close());
  assert.equal(s.snapshot('owner', 'general').room.name, '原工作室');
  assert.equal(s.snapshot('owner', 'general').room.project_key, 'sandbox');
  assert.equal(s.snapshot('owner', 'general').events[0].payload.text, '旧记录');
  assert.equal(s.one('PRAGMA user_version').user_version, 2);
});
test('项目 API 使用服务端目录绑定，新增目录随本机执行端重启恢复', async (t) => {
  const dir = temp(t);
  let service = await buildServer({
    dataDir: dir,
    profiles: [],
    projects: { sandbox: join(dir, 'projects', 'sandbox') },
  });
  const cookie = 'chatroom_session=' + service.store.token('owner');
  const request = (method: any, url: string, payload?: any) =>
    service.app.inject({ method, url, headers: { cookie }, payload });
  const response = await request('POST', '/api/rooms', {
    name: 'API 项目',
    key: 'new',
  });
  assert.equal(response.statusCode, 200);
  const room = response.json();
  const path = managedProjectPath(dir, room.project_key);
  assert.ok(existsSync(join(path, '.git')));
  assert.equal(service.worker.projects[room.project_key], path);
  assert.equal(
    (
      await request('POST', '/api/rooms', {
        name: 'bad',
        key: 'bad',
        project_key: 'sandbox',
      })
    ).statusCode,
    400,
  );
  assert.equal(
    (await request('PATCH', '/api/rooms/' + room.id, { name: '改名' }))
      .statusCode,
    200,
  );
  await service.app.close();
  service = await buildServer({
    dataDir: dir,
    profiles: [],
    projects: { sandbox: join(dir, 'projects', 'sandbox') },
  });
  await service.app.ready();
  t.after(() => service.app.close());
  assert.equal(service.worker.projects[room.project_key], path);
  assert.equal(service.store.snapshot('owner', room.id).room.name, '改名');
  assert.throws(() => managedProjectPath(dir, '../../secret'));
});
