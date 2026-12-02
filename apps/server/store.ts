import { roomDelta } from './room-delta.ts';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppError } from '../../packages/contracts/index.ts';
import { decodeFiles } from './uploads.ts';
import type { FileInput, RunResult } from '../../packages/contracts/index.ts';
import {
  agentHandles,
  dispatchPlan,
} from '../../packages/contracts/mentions.ts';

export const id = () => randomUUID();
export const hash = (text: string) =>
  createHash('sha256').update(text).digest('hex');
export class Store {
  db: DatabaseSync;
  dir: string;
  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(join(dir, 'artifacts'), { recursive: true });
    this.db = new DatabaseSync(join(dir, 'chatroom.sqlite'), { timeout: 250 });
    this.db
      .exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=250;
      CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,name TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS access_tokens(hash TEXT PRIMARY KEY,user_id TEXT REFERENCES users(id),connector_id TEXT,kind TEXT NOT NULL,expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS rooms(id TEXT PRIMARY KEY,name TEXT NOT NULL,description TEXT NOT NULL DEFAULT '');
      CREATE TABLE IF NOT EXISTS room_members(room_id TEXT REFERENCES rooms(id),user_id TEXT REFERENCES users(id),role TEXT NOT NULL,PRIMARY KEY(room_id,user_id));
      CREATE TABLE IF NOT EXISTS connectors(id TEXT PRIMARY KEY,owner_id TEXT REFERENCES users(id),name TEXT NOT NULL,last_seen INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS agents(id TEXT PRIMARY KEY,owner_id TEXT REFERENCES users(id),connector_id TEXT REFERENCES connectors(id),name TEXT NOT NULL,provider TEXT NOT NULL,model TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS room_agents(room_id TEXT REFERENCES rooms(id),agent_id TEXT REFERENCES agents(id),active INTEGER NOT NULL DEFAULT 1,PRIMARY KEY(room_id,agent_id));
      CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,room_id TEXT REFERENCES rooms(id),requester_id TEXT REFERENCES users(id),agent_id TEXT REFERENCES agents(id),reviewer_id TEXT REFERENCES agents(id),prompt TEXT NOT NULL,project_key TEXT NOT NULL,state TEXT NOT NULL,round INTEGER NOT NULL DEFAULT 0,max_rounds INTEGER NOT NULL DEFAULT 2,version INTEGER NOT NULL DEFAULT 1,artifact_id TEXT,created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,task_id TEXT REFERENCES tasks(id),agent_id TEXT REFERENCES agents(id),connector_id TEXT REFERENCES connectors(id),phase TEXT NOT NULL,round INTEGER NOT NULL,attempt INTEGER NOT NULL DEFAULT 0,state TEXT NOT NULL,epoch INTEGER NOT NULL DEFAULT 0,task_version INTEGER NOT NULL,prompt TEXT NOT NULL,artifact_id TEXT,session_id TEXT,actual_model TEXT,result TEXT,lease_until INTEGER,created_at INTEGER NOT NULL,UNIQUE(task_id,phase,round,attempt));
      CREATE TABLE IF NOT EXISTS artifacts(id TEXT PRIMARY KEY,task_id TEXT REFERENCES tasks(id),run_id TEXT REFERENCES runs(id),sha256 TEXT NOT NULL,path TEXT NOT NULL,kind TEXT NOT NULL,base_commit TEXT,head_commit TEXT);
      CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT,room_id TEXT REFERENCES rooms(id),actor_id TEXT NOT NULL,task_id TEXT,run_id TEXT,type TEXT NOT NULL,payload TEXT NOT NULL,event_key TEXT UNIQUE,payload_hash TEXT,created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS local_folders(project_key TEXT PRIMARY KEY,path TEXT NOT NULL UNIQUE,changed_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS attachments(id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms(id),name TEXT NOT NULL,mime TEXT NOT NULL,bytes BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS agent_sessions(room_id TEXT NOT NULL, agent_id TEXT NOT NULL, last_run TEXT, last_seen_seq INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(room_id,agent_id));
      CREATE TABLE IF NOT EXISTS run_usage(run_id TEXT PRIMARY KEY REFERENCES runs(id), room_id TEXT NOT NULL, agent_id TEXT NOT NULL, session_id TEXT, phase TEXT NOT NULL, input_tokens INTEGER NOT NULL DEFAULT 0, cache_read_tokens INTEGER NOT NULL DEFAULT 0, cache_write_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, cost_usd REAL, duration_ms INTEGER, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS agent_rate_limits(agent_id TEXT PRIMARY KEY REFERENCES agents(id), captured_at INTEGER NOT NULL, windows TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS task_files(task_id TEXT REFERENCES tasks(id),file_id TEXT REFERENCES attachments(id),PRIMARY KEY(task_id,file_id));
      CREATE INDEX IF NOT EXISTS events_room_seq ON events(room_id,seq);
      CREATE INDEX IF NOT EXISTS task_supplements ON events(task_id,seq) WHERE type='task.supplemented';
      CREATE INDEX IF NOT EXISTS runs_queue ON runs(connector_id,state,created_at);
      CREATE INDEX IF NOT EXISTS run_usage_agent_time ON run_usage(agent_id, created_at);
      CREATE INDEX IF NOT EXISTS run_usage_room_session ON run_usage(room_id, agent_id, session_id);
      `);
    // Additive migration: preserve existing rooms, tasks, events and grants.
    const columns = new Set(
      this.all('PRAGMA table_info(rooms)').map((c) => c.name),
    );
    if (!columns.has('project_key'))
      this.db.exec(
        "ALTER TABLE rooms ADD COLUMN project_key TEXT NOT NULL DEFAULT 'sandbox'",
      );
    if (!columns.has('archived'))
      this.db.exec(
        'ALTER TABLE rooms ADD COLUMN archived INTEGER NOT NULL DEFAULT 0',
      );
    if (!columns.has('created_at'))
      this.db.exec(
        'ALTER TABLE rooms ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0',
      );
    if (
      !this.all('PRAGMA table_info(room_members)').some(
        (c) => c.name === 'pinned',
      )
    )
      this.db.exec(
        'ALTER TABLE room_members ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0',
      );
    if (
      !this.all('PRAGMA table_info(tasks)').some((c) => c.name === 'notify_id')
    )
      this.db.exec(
        'ALTER TABLE tasks ADD COLUMN notify_id TEXT REFERENCES agents(id)',
      );
    if (
      !this.all('PRAGMA table_info(tasks)').some(
        (c) => c.name === 'handoff_prompt',
      )
    )
      this.db.exec('ALTER TABLE tasks ADD COLUMN handoff_prompt TEXT');
    const sessionCols = new Set(
      this.all('PRAGMA table_info(agent_sessions)').map((c) => c.name),
    );
    if (!sessionCols.has('session_id'))
      this.db.exec('ALTER TABLE agent_sessions ADD COLUMN session_id TEXT');
    if (!sessionCols.has('started_at'))
      this.db.exec(
        'ALTER TABLE agent_sessions ADD COLUMN started_at INTEGER NOT NULL DEFAULT 0',
      );
    if (this.one('PRAGMA user_version').user_version < 3)
      this.transaction(() => {
        for (const task of this.all(
          "SELECT id,room_id FROM tasks WHERE state='awaiting_acceptance'",
        )) {
          this.exec("UPDATE tasks SET state='done' WHERE id=?", task.id);
          this.emit(
            task.room_id,
            'system',
            'task.updated',
            {
              state: 'done',
              previous_state: 'awaiting_acceptance',
              reason: 'automatic_completion',
            },
            task.id,
          );
        }
        this.db.exec('PRAGMA user_version=3');
      });
    if (this.one('PRAGMA user_version').user_version < 5)
      this.db.exec('PRAGMA user_version=5');
    this.db
      .prepare('INSERT OR IGNORE INTO users VALUES(?,?)')
      .run('owner', '你');
    this.db
      .prepare('INSERT OR IGNORE INTO rooms(id,name,description) VALUES(?,?,?)')
      .run('general', '项目工作室', '把想法变成任务，让不同 Agent 接力完成。');
    this.db
      .prepare(
        'INSERT OR IGNORE INTO room_members(room_id,user_id,role) VALUES(?,?,?)',
      )
      .run('general', 'owner', 'owner');
  }
  one(sql: string, ...values: any[]): any {
    return this.db.prepare(sql).get(...values);
  }
  all(sql: string, ...values: any[]): any[] {
    return this.db.prepare(sql).all(...values);
  }
  exec(sql: string, ...values: any[]) {
    return this.db.prepare(sql).run(...values);
  }
  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  member(user: string, room: string) {
    if (
      !this.one(
        'SELECT 1 FROM room_members WHERE room_id=? AND user_id=?',
        room,
        user,
      )
    )
      throw new AppError(403, '你没有这个房间的访问权限');
  }
  roomOwner(user: string, room: string) {
    this.member(user, room);
    if (
      !this.one(
        "SELECT 1 FROM room_members WHERE room_id=? AND user_id=? AND role='owner'",
        room,
        user,
      )
    )
      throw new AppError(403, '仅项目所有者可修改项目');
  }
  writableRoom(user: string, room: string) {
    this.member(user, room);
    const row = this.one('SELECT * FROM rooms WHERE id=?', room);
    if (row.archived) throw new AppError(409, '项目已归档，请先恢复项目');
    return row;
  }
  rooms(user: string) {
    return this.all(
      'SELECT r.*,m.role,m.pinned FROM rooms r JOIN room_members m ON m.room_id=r.id WHERE m.user_id=? ORDER BY r.archived,m.pinned DESC,r.created_at DESC,r.id',
      user,
    );
  }
  createRoom(
    user: string,
    name: string,
    agentIds: string[],
    key: string,
    folder?: string,
    usedFolders: string[] = [],
  ) {
    const title = name.trim();
    if (!title || title.length > 80)
      throw new AppError(400, '项目名称须为 1–80 个字符');
    const agents = [...new Set(agentIds)].sort(),
      scoped = `room-create:${user}:${key}`;
    const fingerprint = hash(
      JSON.stringify({ name: title, agents, ...(folder && { folder }) }),
    );
    return this.transaction(() => {
      const old = this.one('SELECT * FROM events WHERE event_key=?', scoped);
      if (old) {
        if (old.payload_hash !== fingerprint)
          throw new AppError(409, '同一个创建标识不能用于不同项目');
        this.member(user, old.room_id);
        return this.one('SELECT * FROM rooms WHERE id=?', old.room_id);
      }
      for (const a of agents)
        if (
          !this.one('SELECT 1 FROM agents WHERE id=? AND owner_id=?', a, user)
        )
          throw new AppError(
            403,
            '新项目只能加入你自己的 Agent，其他成员需在项目内重新授权',
          );
      const room = id(),
        project = `project-${room}`;
      if (folder) {
        if (
          usedFolders.includes(folder) ||
          this.one('SELECT 1 FROM local_folders WHERE path=?', folder)
        )
          throw new AppError(409, '该目录已绑定其他项目');
        this.exec(
          'INSERT INTO local_folders VALUES(?,?,?)',
          project,
          folder,
          Date.now(),
        );
      }
      this.exec(
        'INSERT INTO rooms(id,name,description,project_key,created_at) VALUES(?,?,?,?,?)',
        room,
        title,
        '',
        project,
        Date.now(),
      );
      this.exec(
        'INSERT INTO room_members(room_id,user_id,role) VALUES(?,?,?)',
        room,
        user,
        'owner',
      );
      for (const a of agents)
        this.exec('INSERT INTO room_agents VALUES(?,?,1)', room, a);
      this.emit(
        room,
        user,
        'room.created',
        { name: title },
        undefined,
        undefined,
        scoped,
        fingerprint,
      );
      return this.one('SELECT * FROM rooms WHERE id=?', room);
    });
  }
  updateRoom(
    user: string,
    room: string,
    patch: { name?: string; archived?: boolean },
  ) {
    this.roomOwner(user, room);
    return this.transaction(() => {
      if (patch.name !== undefined) {
        const name = patch.name.trim();
        if (!name || name.length > 80)
          throw new AppError(400, '项目名称须为 1–80 个字符');
        this.exec('UPDATE rooms SET name=? WHERE id=?', name, room);
      }
      if (patch.archived !== undefined) {
        if (
          patch.archived &&
          this.one(
            "SELECT 1 FROM tasks WHERE room_id=? AND state NOT IN ('done','cancelled')",
            room,
          )
        )
          throw new AppError(409, '还有未结束的任务，请先完成或停止任务');
        this.exec(
          'UPDATE rooms SET archived=? WHERE id=?',
          patch.archived ? 1 : 0,
          room,
        );
      }
      this.emit(room, user, 'room.updated', patch);
      return this.one('SELECT * FROM rooms WHERE id=?', room);
    });
  }
  pinRoom(user: string, room: string, pinned: boolean) {
    this.member(user, room);
    this.exec(
      'UPDATE room_members SET pinned=? WHERE room_id=? AND user_id=?',
      pinned ? 1 : 0,
      room,
      user,
    );
  }
  canInvoke(user: string, room: string, agent: string) {
    this.writableRoom(user, room);
    const row = this.one(
      'SELECT a.* FROM agents a JOIN room_agents g ON g.agent_id=a.id WHERE g.room_id=? AND a.id=? AND g.active=1',
      room,
      agent,
    );
    if (!row) throw new AppError(403, 'Agent 未获授权在这个房间工作');
    this.member(row.owner_id, room);
    return row;
  }
  emit(
    room: string,
    actor: string,
    type: string,
    payload: any,
    task?: string,
    run?: string,
    key?: string,
    fingerprint?: string,
  ) {
    const result = this.exec(
      'INSERT INTO events(room_id,actor_id,task_id,run_id,type,payload,event_key,payload_hash,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
      room,
      actor,
      task || null,
      run || null,
      type,
      JSON.stringify(payload),
      key || null,
      fingerprint || null,
      Date.now(),
    );
    return Number(result.lastInsertRowid);
  }
  token(
    user: string,
    kind = 'session',
    connector?: string,
    lifetime = 86400000,
  ) {
    const raw = randomBytes(32).toString('base64url');
    this.exec(
      'INSERT INTO access_tokens VALUES(?,?,?,?,?)',
      hash(raw),
      user,
      connector || null,
      kind,
      Date.now() + lifetime,
    );
    return raw;
  }
  authenticate(raw: string, kind = 'session') {
    return (
      raw &&
      this.one(
        'SELECT user_id,connector_id FROM access_tokens WHERE hash=? AND kind=? AND expires>?',
        hash(raw),
        kind,
        Date.now(),
      )
    );
  }
  redeem(raw: string) {
    return this.transaction(() => {
      const invite = this.authenticate(raw, 'invite');
      if (!invite) throw new AppError(401, '邀请已失效或已经使用');
      this.exec('DELETE FROM access_tokens WHERE hash=?', hash(raw));
      return { user: invite.user_id, token: this.token(invite.user_id) };
    });
  }
  invite(owner: string, room: string, name: string) {
    this.writableRoom(owner, room);
    if (
      !this.one(
        "SELECT 1 FROM room_members WHERE room_id=? AND user_id=? AND role='owner'",
        room,
        owner,
      )
    )
      throw new AppError(403, '仅房间所有者可邀请成员');
    return this.transaction(() => {
      const user = id();
      this.exec('INSERT INTO users VALUES(?,?)', user, name);
      this.exec(
        'INSERT INTO room_members(room_id,user_id,role) VALUES(?,?,?)',
        room,
        user,
        'member',
      );
      this.emit(room, owner, 'member.joined', { user_id: user, name });
      return this.token(user, 'invite', undefined, 3600000);
    });
  }
  addConnector(owner: string, name: string, connectorId: string = id()) {
    this.exec(
      'INSERT OR IGNORE INTO connectors(id,owner_id,name) VALUES(?,?,?)',
      connectorId,
      owner,
      name,
    );
    return {
      id: connectorId,
      token: this.token(owner, 'connector', connectorId, 30 * 86400000),
    };
  }
  addAgent(
    owner: string,
    connector: string,
    spec: { id?: string; name: string; provider: string; model: string },
    room = 'general',
  ) {
    this.writableRoom(owner, room);
    if (
      !this.one(
        'SELECT 1 FROM connectors WHERE id=? AND owner_id=?',
        connector,
        owner,
      )
    )
      throw new AppError(403, '不能操作别人的连接器');
    const agent = spec.id || id();
    if (
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(agent) ||
      agent === 'system' ||
      this.one('SELECT 1 FROM users WHERE id=?', agent)
    )
      throw new AppError(400, 'Agent ID 不合法或与用户身份冲突');
    const existing = this.one('SELECT * FROM agents WHERE id=?', agent);
    if (
      existing &&
      (existing.owner_id !== owner ||
        existing.connector_id !== connector ||
        existing.provider !== spec.provider)
    )
      throw new AppError(403, 'Agent ID 已被占用或绑定其他连接器');
    this.exec(
      'INSERT INTO agents VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,model=excluded.model',
      agent,
      owner,
      connector,
      spec.name,
      spec.provider,
      spec.model,
    );
    this.exec('INSERT OR IGNORE INTO room_agents VALUES(?,?,1)', room, agent);
    return agent;
  }
  setGrant(user: string, room: string, agent: string, active: boolean) {
    this.member(user, room);
    if (
      !this.one('SELECT 1 FROM agents WHERE id=? AND owner_id=?', agent, user)
    )
      throw new AppError(403, '只有 Agent 所有者可以分享或撤销');
    this.transaction(() => {
      this.exec(
        'INSERT INTO room_agents VALUES(?,?,?) ON CONFLICT(room_id,agent_id) DO UPDATE SET active=excluded.active',
        room,
        agent,
        active ? 1 : 0,
      );
      this.emit(room, user, 'agent.grant', { agent_id: agent, active });
      if (!active) {
        this.exec(
          'DELETE FROM agent_sessions WHERE room_id=? AND agent_id=?',
          room,
          agent,
        );
        for (const task of this.all(
          "SELECT * FROM tasks WHERE room_id=? AND (agent_id=? OR reviewer_id=? OR notify_id=?) AND state NOT IN ('done','cancelled')",
          room,
          agent,
          agent,
          agent,
        ))
          this.stopTask(user, task.id, '授权已撤销', false);
      }
    });
  }
  resetSession(user: string, room: string, agent: string) {
    return this.transaction(() => {
      this.writableRoom(user, room);
      if (
        !this.one(
          'SELECT 1 FROM agents a JOIN room_agents g ON g.agent_id=a.id WHERE a.owner_id=? AND a.id=? AND g.room_id=?',
          user,
          agent,
          room,
        )
      )
        throw new AppError(403, '只有 Agent 所有者可以重置会话');
      if (
        this.one(
          "SELECT 1 FROM runs r JOIN tasks t ON t.id=r.task_id WHERE t.room_id=? AND r.agent_id=? AND r.state='running' AND r.phase IN ('execute','handoff')",
          room,
          agent,
        )
      )
        throw new AppError(409, '请等待当前执行结束后重置会话');
      this.exec(
        'DELETE FROM agent_sessions WHERE room_id=? AND agent_id=?',
        room,
        agent,
      );
      this.emit(room, user, 'session.reset', {
        text: '已重置 Agent 会话',
        agent_id: agent,
      });
      return { ok: true };
    });
  }
  snapshot(user: string, room: string) {
    this.member(user, room);
    const agents = this.all(
      'SELECT a.*,c.last_seen,g.active FROM agents a JOIN connectors c ON c.id=a.connector_id JOIN room_agents g ON g.agent_id=a.id WHERE g.room_id=?',
      room,
    );
    const weekAgo = Date.now() - 7 * 86400000;
    const agent_usage = agents.map((a) => {
      const sess = this.one(
        'SELECT session_id, started_at FROM agent_sessions WHERE room_id=? AND agent_id=?',
        room,
        a.id,
      );
      const sessRow = sess?.session_id
        ? this.one(
            'SELECT count(*) AS turns, coalesce(sum(input_tokens),0) AS inputTokens, coalesce(sum(cache_read_tokens),0) AS cacheReadTokens, coalesce(sum(cache_write_tokens),0) AS cacheWriteTokens, coalesce(sum(output_tokens),0) AS outputTokens, sum(cost_usd) AS costUsd FROM run_usage WHERE room_id=? AND agent_id=? AND session_id=? AND created_at>=?',
            room,
            a.id,
            sess.session_id,
            sess.started_at,
          )
        : null;
      const session =
        sessRow && sessRow.turns > 0
          ? {
              turns: sessRow.turns,
              inputTokens: sessRow.inputTokens,
              cacheReadTokens: sessRow.cacheReadTokens,
              cacheWriteTokens: sessRow.cacheWriteTokens,
              outputTokens: sessRow.outputTokens,
              ...(sessRow.costUsd != null && { costUsd: sessRow.costUsd }),
            }
          : null;
      if (a.owner_id !== user) return { agent_id: a.id, session };
      const weekRow = this.one(
        'SELECT count(*) AS runs, coalesce(sum(input_tokens),0) AS inputTokens, coalesce(sum(cache_read_tokens),0) AS cacheReadTokens, coalesce(sum(output_tokens),0) AS outputTokens, sum(cost_usd) AS costUsd FROM run_usage WHERE agent_id=? AND created_at>=?',
        a.id,
        weekAgo,
      );
      const weekly =
        weekRow && weekRow.runs > 0
          ? {
              runs: weekRow.runs,
              inputTokens: weekRow.inputTokens,
              cacheReadTokens: weekRow.cacheReadTokens,
              outputTokens: weekRow.outputTokens,
              ...(weekRow.costUsd != null && { costUsd: weekRow.costUsd }),
            }
          : null;
      const rlRow = this.one(
        'SELECT captured_at, windows FROM agent_rate_limits WHERE agent_id=?',
        a.id,
      );
      const rateLimits = rlRow
        ? { capturedAt: rlRow.captured_at, windows: JSON.parse(rlRow.windows) }
        : null;
      return { agent_id: a.id, session, weekly, rateLimits };
    });
    return {
      room: this.one('SELECT * FROM rooms WHERE id=?', room),
      role: this.one(
        'SELECT role FROM room_members WHERE room_id=? AND user_id=?',
        room,
        user,
      ).role,
      owned_agents: this.all(
        'SELECT id,name,provider,model,connector_id FROM agents WHERE owner_id=? ORDER BY name,id',
        user,
      ),
      members: this.all(
        'SELECT u.id,u.name,m.role FROM users u JOIN room_members m ON m.user_id=u.id WHERE m.room_id=?',
        room,
      ),
      agents,
      agent_usage,
      // Shared agents can be busy in another project. Expose only activity,
      // never the other project's names, prompts, task IDs or results.
      agent_activity: this.all(
        "SELECT r.agent_id, max(CASE WHEN r.state='running' THEN 2 ELSE 1 END) AS activity FROM runs r JOIN room_agents g ON g.agent_id=r.agent_id WHERE g.room_id=? AND r.state IN ('running','queued') GROUP BY r.agent_id",
        room,
      ).map((r) => ({
        id: `activity:${r.agent_id}`,
        agent_id: r.agent_id,
        state: r.activity === 2 ? 'running' : 'queued',
      })),
      tasks: this.all(
        `SELECT t.*, EXISTS (
          SELECT 1 FROM events e JOIN runs r ON r.id=e.run_id
          WHERE e.task_id=t.id AND e.type='task.supplemented' AND r.state='running'
        ) AS pending_supplement
        FROM tasks t WHERE t.room_id=? ORDER BY t.created_at DESC LIMIT 100`,
        room,
      ),
      runs: this.all(
        'SELECT r.id,r.agent_id,r.task_id,r.connector_id,r.phase,r.state,r.round,r.attempt,r.epoch,r.task_version,r.artifact_id,r.actual_model,r.lease_until,r.created_at FROM runs r JOIN tasks t ON t.id=r.task_id WHERE t.room_id=? ORDER BY r.created_at DESC LIMIT 200',
        room,
      ),
      events: this.all(
        'SELECT * FROM (SELECT * FROM events WHERE room_id=? ORDER BY seq DESC LIMIT 300) ORDER BY seq',
        room,
      ).map((e) => ({ ...e, payload: JSON.parse(e.payload) })),
      me: this.one('SELECT id,name FROM users WHERE id=?', user),
    };
  }
  events(user: string, room: string, after: number, limit = 300) {
    this.member(user, room);
    return this.all(
      'SELECT * FROM events WHERE room_id=? AND seq>? ORDER BY seq LIMIT ?',
      room,
      after,
      limit,
    ).map((e) => ({ ...e, payload: JSON.parse(e.payload) }));
  }
  message(user: string, room: string, text: string, key: string) {
    this.writableRoom(user, room);
    const scoped = `message:${user}:${key}`,
      fingerprint = hash(JSON.stringify({ room, text }));
    return this.transaction(() => {
      const old = this.one('SELECT * FROM events WHERE event_key=?', scoped);
      if (old) {
        if (old.payload_hash !== fingerprint)
          throw new AppError(409, '同一个发送标识不能用于不同消息');
        return old.seq;
      }
      return this.emit(
        room,
        user,
        'message.posted',
        { text },
        undefined,
        undefined,
        scoped,
        fingerprint,
      );
    });
  }
  createTask(user: string, data: any) {
    const {
      room_id: room,
      agent_id: agent,
      reviewer_id: reviewer,
      prompt,
      project_key: requestedProject,
      key,
    } = data;
    const project_key = this.writableRoom(user, room).project_key;
    if (requestedProject && requestedProject !== project_key)
      throw new AppError(400, '任务目录与当前项目不匹配');
    this.canInvoke(user, room, agent);
    if (reviewer) this.canInvoke(user, room, reviewer);
    if (reviewer === agent) throw new AppError(400, '执行者和评审者应独立');
    const scoped = `task:${user}:${key}`,
      fingerprint = hash(
        JSON.stringify({ room, agent, reviewer, prompt, project_key }),
      );
    return this.transaction(() => {
      const old = this.one('SELECT * FROM events WHERE event_key=?', scoped);
      if (old) {
        if (old.payload_hash !== fingerprint)
          throw new AppError(409, '同一个任务标识不能用于不同内容');
        return old.task_id;
      }
      const task = this.insertTask(
        user,
        room,
        agent,
        reviewer,
        prompt,
        project_key,
      );
      this.emit(
        room,
        user,
        'task.created',
        { text: prompt, agent_id: agent, reviewer_id: reviewer || null },
        task,
        undefined,
        scoped,
        fingerprint,
      );
      return task;
    });
  }
  private insertTask(
    user: string,
    room: string,
    agent: string,
    reviewer: string | undefined,
    prompt: string,
    project: string,
  ) {
    const task = id();
    this.exec(
      'INSERT INTO tasks(id,room_id,requester_id,agent_id,reviewer_id,prompt,project_key,state,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
      task,
      room,
      user,
      agent,
      reviewer || null,
      prompt,
      project,
      'queued',
      Date.now(),
    );
    this.enqueue(task, agent, 'execute', 0, prompt);
    return task;
  }
  dispatch(
    user: string,
    room: string,
    text: string,
    project: string,
    key: string,
    inputs: FileInput[] = [],
  ) {
    const files = decodeFiles(inputs);
    if (!text.trim() && !files.length)
      throw new AppError(400, '请输入消息或添加附件');
    const projectKey = this.writableRoom(user, room).project_key;
    if (project && project !== projectKey)
      throw new AppError(400, '任务目录与当前项目不匹配');
    project = projectKey;
    const scoped = `dispatch:${user}:${key}`,
      fingerprint = hash(
        JSON.stringify({
          room,
          text,
          project,
          ...(inputs.length && { inputs }),
        }),
      );
    return this.transaction(() => {
      const old = this.one('SELECT * FROM events WHERE event_key=?', scoped);
      if (old) {
        if (old.payload_hash !== fingerprint)
          throw new AppError(409, '同一个发送标识不能用于不同内容');
        const data = JSON.parse(old.payload);
        return {
          seq: old.seq,
          task_ids: data.task_ids || [],
          mode: data.mode || 'message',
          replayed: true,
        };
      }
      const roster = this.all(
          'SELECT a.*,g.active FROM agents a JOIN room_agents g ON g.agent_id=a.id WHERE g.room_id=?',
          room,
        ),
        plan = dispatchPlan(text, roster);
      if (plan.error) throw new AppError(400, plan.error);
      // Validate the entire recipient set before creating any task.
      for (const a of plan.targets) this.canInvoke(user, room, a.id);
      const taskIds = plan.executorIds.map((agent) =>
        this.insertTask(user, room, agent, plan.reviewerId, text, project),
      );
      for (const task of taskIds) {
        if (plan.notifyId)
          this.exec(
            'UPDATE tasks SET notify_id=?,handoff_prompt=? WHERE id=?',
            plan.notifyId,
            plan.handoff || null,
            task,
          );
      }
      const attachments = files.map(({ name, mime, bytes }) => {
        const fileId = id();
        this.exec(
          'INSERT INTO attachments VALUES(?,?,?,?,?)',
          fileId,
          room,
          name,
          mime,
          bytes,
        );
        for (const task of taskIds)
          this.exec('INSERT INTO task_files VALUES(?,?)', task, fileId);
        return { id: fileId, name, mime, size: bytes.length };
      });
      const seq = this.emit(
        room,
        user,
        taskIds.length ? 'message.dispatched' : 'message.posted',
        {
          text,
          mode: plan.mode,
          ...(attachments.length && { attachments }),
          ...(plan.notifyId && { notify_id: plan.notifyId }),
          agent_ids: plan.executorIds,
          reviewer_id: plan.reviewerId || null,
          task_ids: taskIds,
        },
        undefined,
        undefined,
        scoped,
        fingerprint,
      );
      return { seq, task_ids: taskIds, mode: plan.mode, replayed: false };
    });
  }
  private taskSupplements(taskId: string): string[] {
    return this.all(
      "SELECT json_extract(payload,'$.text') AS text FROM events WHERE task_id=? AND type='task.supplemented' ORDER BY seq",
      taskId,
    ).map((event) => event.text);
  }
  private requirements(task: { id: string; prompt: string }) {
    const additions = this.taskSupplements(task.id);
    return additions.length
      ? `${task.prompt}\n\n用户对本任务的补充要求（后列要求优先）：\n${JSON.stringify(additions)}`
      : task.prompt;
  }
  private hasPendingRevision(taskId: string, runId: string) {
    return !!this.one(
      "SELECT 1 FROM events WHERE task_id=? AND type='task.supplemented' AND run_id=? LIMIT 1",
      taskId,
      runId,
    );
  }
  // Call only under the task transaction, once no previous run is active.
  private enqueueRevision(task: {
    id: string;
    agent_id: string;
    prompt: string;
  }) {
    this.exec(
      "UPDATE runs SET state='cancelled' WHERE task_id=? AND state='queued'",
      task.id,
    );
    this.exec(
      "UPDATE tasks SET version=version+1,state='queued',round=0,artifact_id=NULL WHERE id=?",
      task.id,
    );
    this.enqueue(task.id, task.agent_id, 'execute', 0, this.requirements(task));
  }
  supplement(user: string, taskId: string, text: string, key: string) {
    text = text.trim();
    if (!text || text.length > 4000)
      throw new AppError(400, '补充要求须为 1–4000 字');
    return this.transaction(() => {
      const task = this.one('SELECT * FROM tasks WHERE id=?', taskId);
      if (!task) throw new AppError(404, '任务不存在');
      this.member(user, task.room_id);
      if (user !== task.requester_id) this.roomOwner(user, task.room_id);
      const eventKey = `supplement:${user}:${key}`;
      const fingerprint = hash(JSON.stringify({ taskId, text }));
      const old = this.one('SELECT * FROM events WHERE event_key=?', eventKey);
      if (old) {
        if (old.payload_hash !== fingerprint)
          throw new AppError(409, '同一个发送标识不能用于不同补充');
        return { seq: old.seq };
      }
      if (['cancelled', 'needs_human'].includes(task.state))
        throw new AppError(409, '当前状态无法补充要求');
      if (
        this.one(
          'SELECT 1 FROM local_folders WHERE project_key=? AND changed_at> ?',
          task.project_key,
          task.created_at,
        )
      )
        throw new AppError(409, '项目目录已切换，请发起新任务');
      this.canInvoke(task.requester_id, task.room_id, task.agent_id);
      if (task.reviewer_id)
        this.canInvoke(task.requester_id, task.room_id, task.reviewer_id);
      if (task.notify_id)
        this.canInvoke(task.requester_id, task.room_id, task.notify_id);
      const existingLength = this.taskSupplements(taskId).reduce(
        (sum, addition) => sum + addition.length,
        0,
      );
      if (existingLength + text.length > 20000)
        throw new AppError(409, '补充要求已达上限，请另建任务');
      const running = this.one(
        "SELECT id FROM runs WHERE task_id=? AND state='running' LIMIT 1",
        taskId,
      );
      const seq = this.emit(
        task.room_id,
        user,
        'task.supplemented',
        { text },
        taskId,
        running?.id,
        eventKey,
        fingerprint,
      );
      if (!running) this.enqueueRevision(task);
      return { seq };
    });
  }
  enqueue(
    taskId: string,
    agentId: string,
    phase: string,
    round: number,
    prompt: string,
    artifact?: string,
  ) {
    const task = this.one('SELECT * FROM tasks WHERE id=?', taskId),
      agent = this.canInvoke(task.requester_id, task.room_id, agentId);
    const attempt =
      (this.one(
        'SELECT max(attempt) AS n FROM runs WHERE task_id=? AND phase=? AND round=?',
        taskId,
        phase,
        round,
      )?.n ?? -1) + 1;
    const run = id();
    this.exec(
      'INSERT INTO runs(id,task_id,agent_id,connector_id,phase,round,attempt,state,task_version,prompt,artifact_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
      run,
      taskId,
      agentId,
      agent.connector_id,
      phase,
      round,
      attempt,
      'queued',
      task.version,
      prompt,
      artifact || null,
      Date.now(),
    );
    return run;
  }
  heartbeat(connector: string, activeRuns: string[] = []) {
    this.exec(
      'UPDATE connectors SET last_seen=? WHERE id=?',
      Date.now(),
      connector,
    );
    for (const run of activeRuns)
      this.exec(
        "UPDATE runs SET lease_until=? WHERE id=? AND connector_id=? AND state='running'",
        Date.now() + 60000,
        run,
        connector,
      );
  }
  claim(connector: string, projectInputs = true, sessions = true) {
    return this.transaction(() => {
      if (
        this.one(
          "SELECT 1 FROM runs WHERE connector_id=? AND state='running'",
          connector,
        )
      )
        return null;
      const candidates = this.all(
        "SELECT r.*,t.room_id,t.requester_id,t.project_key,t.agent_id AS source_agent,t.notify_id,t.state AS task_state,t.version FROM runs r JOIN tasks t ON t.id=r.task_id WHERE r.connector_id=? AND r.state='queued' ORDER BY r.created_at,r.rowid LIMIT 20",
        connector,
      );
      for (const row of candidates) {
        if (
          ['cancelled', 'done', 'needs_human'].includes(row.task_state) ||
          row.version !== row.task_version
        )
          continue;
        try {
          this.canInvoke(row.requester_id, row.room_id, row.agent_id);
        } catch {
          continue;
        }
        if (
          (row.phase === 'handoff' && !sessions) ||
          (!projectInputs &&
            (row.phase === 'notify' ||
              this.one(
                'SELECT 1 FROM task_files WHERE task_id=? LIMIT 1',
                row.task_id,
              )))
        ) {
          this.exec("UPDATE runs SET state='failed' WHERE id=?", row.id);
          this.exec(
            "UPDATE tasks SET state='needs_human' WHERE id=?",
            row.task_id,
          );
          this.emit(
            row.room_id,
            'system',
            'task.blocked',
            { text: '请升级该 Agent 的连接器以接收附件或通知，再重试。' },
            row.task_id,
            row.id,
          );
          continue;
        }
        const updated = this.one(
          "UPDATE runs SET state='running',epoch=epoch+1,lease_until=? WHERE id=? AND state='queued' RETURNING *",
          Date.now() + 60000,
          row.id,
        );
        if (!updated) continue;
        this.exec(
          'UPDATE tasks SET state=? WHERE id=?',
          row.phase === 'review' ? 'reviewing' : 'implementing',
          row.task_id,
        );
        const members = agentHandles(
          this.all(
            'SELECT a.*,g.active FROM agents a JOIN room_agents g ON g.agent_id=a.id WHERE g.room_id=?',
            row.room_id,
          ),
        );
        const handle = members.find((a) => a.id === row.agent_id)?.handle;
        const roster = members
          .filter((a) => a.active)
          .map((a) => '@' + a.handle);
        const notify_handle = members.find(
          (a) => a.id === row.notify_id,
        )?.handle;
        const attachments = ['execute', 'handoff'].includes(row.phase)
          ? this.all(
              'SELECT a.name,a.bytes FROM attachments a JOIN task_files f ON f.file_id=a.id WHERE f.task_id=? ORDER BY f.rowid',
              row.task_id,
            ).map((a) => ({
              name: a.name,
              data: Buffer.from(a.bytes).toString('base64'),
            }))
          : [];
        // The source can fall outside a busy room's bounded delta before the recipient claims work.
        const source =
          row.phase === 'handoff' &&
          this.one(
            "SELECT e.seq,e.created_at,substr(json_extract(e.payload,'$.text'),1,1201) text FROM events e WHERE e.task_id=? AND e.type='run.completed' AND json_extract(e.payload,'$.artifact_id')=? ORDER BY seq DESC LIMIT 1",
            row.task_id,
            row.artifact_id,
          );
        const handoff_source = source
          ? {
              ...source,
              from:
                '@' +
                (members.find((a) => a.id === row.source_agent)?.handle ||
                  '成员'),
              artifact_id: row.artifact_id,
              text:
                source.text.length > 1200
                  ? source.text.slice(0, 1200) + ' [truncated]'
                  : source.text,
            }
          : undefined;
        const persistent = ['execute', 'handoff'].includes(row.phase);
        const previous =
          persistent &&
          this.one(
            'SELECT * FROM agent_sessions WHERE room_id=? AND agent_id=?',
            row.room_id,
            row.agent_id,
          );
        const upper = this.one(
          'SELECT coalesce(max(seq),0) seq FROM events WHERE room_id=?',
          row.room_id,
        ).seq;
        const context = persistent
          ? roomDelta(
              this,
              row.room_id,
              row.agent_id,
              row.task_id,
              sessions && previous?.last_run ? previous.last_seen_seq : 0,
              upper,
            )
          : [];
        const cold_context = previous?.last_run
          ? roomDelta(this, row.room_id, row.agent_id, row.task_id, 0, upper)
          : undefined;
        if (previous)
          this.exec(
            'UPDATE agent_sessions SET last_run=NULL WHERE room_id=? AND agent_id=?',
            row.room_id,
            row.agent_id,
          );
        this.emit(
          row.room_id,
          row.agent_id,
          'run.started',
          {
            phase: row.phase,
            round: row.round,
            through_seq: sessions && persistent ? upper : null,
            agent_handle: handle,
          },
          row.task_id,
          row.id,
        );
        return {
          ...row,
          ...updated,
          context,
          ...(sessions && { session_protocol: 1 }),
          cold_context,
          handoff_source,
          previous_run: sessions ? previous?.last_run : undefined,
          agent_handle: handle,
          roster,
          notify_handle: row.phase === 'execute' ? notify_handle : undefined,
          attachments,
        };
      }
      return null;
    });
  }
  runCurrent(connector: string, runId: string, epoch: number) {
    const run = this.one(
      'SELECT r.*,t.room_id,t.requester_id,t.version AS current_version,t.state AS task_state,t.project_key FROM runs r JOIN tasks t ON t.id=r.task_id WHERE r.id=? AND r.connector_id=?',
      runId,
      connector,
    );
    if (!run) throw new AppError(404, '执行不存在');
    if (
      run.state !== 'running' ||
      run.epoch !== epoch ||
      run.task_version !== run.current_version ||
      run.task_state === 'cancelled'
    )
      throw new AppError(409, '执行已停止或结果已过期');
    this.canInvoke(run.requester_id, run.room_id, run.agent_id);
    return run;
  }
  progress(connector: string, runId: string, epoch: number, text: string) {
    const r = this.runCurrent(connector, runId, epoch);
    this.emit(
      r.room_id,
      r.agent_id,
      'run.progress',
      { text: text.slice(0, 4000) },
      r.task_id,
      runId,
    );
  }
  artifact(user: string, artifactId: string) {
    const a = this.one(
      'SELECT a.*,t.room_id FROM artifacts a JOIN tasks t ON t.id=a.task_id WHERE a.id=?',
      artifactId,
    );
    if (!a) throw new AppError(404, '产物不存在');
    this.member(user, a.room_id);
    const content = readFileSync(join(this.dir, 'artifacts', a.path), 'utf8');
    if (hash(content) !== a.sha256)
      throw new AppError(409, '产物校验失败，请核对本机文件');
    return { ...a, content };
  }
  finish(
    connector: string,
    runId: string,
    epoch: number,
    result: RunResult,
    key: string,
  ) {
    const raw = this.one(
      'SELECT * FROM runs WHERE id=? AND connector_id=?',
      runId,
      connector,
    );
    if (!raw) throw new AppError(404, '执行不存在');
    const eventKey = `result:${connector}:${key}`,
      fingerprint = hash(JSON.stringify({ runId, epoch, result }));
    return this.transaction(() => {
      const previous = this.one(
        'SELECT * FROM events WHERE event_key=?',
        eventKey,
      );
      if (previous) {
        if (previous.payload_hash !== fingerprint)
          throw new AppError(409, '重复回调内容冲突');
        return { replayed: true };
      }
      const r = this.runCurrent(connector, runId, epoch),
        task = this.one('SELECT * FROM tasks WHERE id=?', r.task_id),
        superseded = this.hasPendingRevision(task.id, runId);
      let artifactId: string | undefined;
      if (['execute', 'handoff'].includes(r.phase)) {
        const content = result.artifact?.content || result.text;
        if (!content?.trim()) throw new AppError(400, '执行结果为空');
        artifactId = id();
        const digest = hash(content),
          file = `${digest}.txt`;
        writeFileSync(join(this.dir, 'artifacts', file), content, {
          mode: 0o600,
        });
        this.exec(
          'INSERT INTO artifacts VALUES(?,?,?,?,?,?,?,?)',
          artifactId,
          task.id,
          runId,
          digest,
          file,
          result.artifact?.kind || 'report',
          result.artifact?.baseCommit || null,
          result.artifact?.headCommit || null,
        );
        this.exec(
          'UPDATE tasks SET artifact_id=? WHERE id=?',
          artifactId,
          task.id,
        );
      }
      const prevSession = this.one(
        'SELECT session_id, started_at FROM agent_sessions WHERE room_id=? AND agent_id=?',
        task.room_id,
        r.agent_id,
      );
      this.exec(
        "UPDATE runs SET state='succeeded',result=?,session_id=?,actual_model=?,lease_until=NULL WHERE id=?",
        JSON.stringify(result),
        result.sessionId || null,
        result.model || null,
        runId,
      );
      if (['execute', 'handoff'].includes(r.phase) && result.sessionId) {
        const start = this.one(
          "SELECT json_extract(payload,'$.through_seq') seq FROM events WHERE run_id=? AND type='run.started' ORDER BY seq DESC LIMIT 1",
          runId,
        );
        if (start?.seq != null) {
          const startedAt =
            prevSession?.session_id === result.sessionId &&
            !result.sessionRenewed &&
            prevSession.started_at > 0
              ? prevSession.started_at
              : r.created_at;
          this.exec(
            'INSERT OR REPLACE INTO agent_sessions(room_id, agent_id, last_run, last_seen_seq, session_id, started_at) VALUES(?,?,?,?,?,?)',
            task.room_id,
            r.agent_id,
            runId,
            start.seq,
            result.sessionId,
            startedAt,
          );
        }
      }
      const usage =
        result.usage ??
        (Number.isSafeInteger(result.cacheReadTokens) &&
        result.cacheReadTokens! >= 0
          ? {
              inputTokens: result.cacheReadTokens!,
              cacheReadTokens: result.cacheReadTokens!,
              outputTokens: 0,
            }
          : undefined);
      if (usage) {
        this.exec(
          'INSERT OR REPLACE INTO run_usage(run_id, room_id, agent_id, session_id, phase, input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, cost_usd, duration_ms, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
          runId,
          r.room_id,
          r.agent_id,
          result.sessionId || null,
          r.phase,
          usage.inputTokens,
          usage.cacheReadTokens,
          usage.cacheWriteTokens ?? 0,
          usage.outputTokens,
          usage.costUsd ?? null,
          usage.durationMs ?? null,
          Date.now(),
        );
      }
      if (result.rateLimits?.windows?.length) {
        this.exec(
          'INSERT OR REPLACE INTO agent_rate_limits(agent_id, captured_at, windows) VALUES(?,?,?)',
          r.agent_id,
          result.rateLimits.capturedAt,
          JSON.stringify(result.rateLimits.windows),
        );
      }
      this.emit(
        r.room_id,
        r.agent_id,
        'run.completed',
        {
          text: result.text,
          model: result.model,
          ...(usage && { usage }),
          ...(result.sessionRenewed && { session_renewed: true }),
          artifact_id: artifactId,
          artifact_kind: result.artifact?.kind || 'report',
          phase: r.phase,
          review: result.review,
          ...(superseded && { superseded: true }),
        },
        task.id,
        runId,
        eventKey,
        fingerprint,
      );
      if (superseded) {
        this.enqueueRevision(task);
      } else if (r.phase === 'execute') {
        if (task.notify_id) {
          if (task.handoff_prompt) {
            this.enqueue(
              task.id,
              task.notify_id,
              'handoff',
              task.round,
              task.handoff_prompt,
              artifactId,
            );
            this.exec("UPDATE tasks SET state='queued' WHERE id=?", task.id);
          } else {
            this.emit(
              task.room_id,
              'system',
              'task.notified',
              {
                text:
                  '结果已共享给 @' +
                  (agentHandles(
                    this.all(
                      'SELECT a.* FROM agents a JOIN room_agents g ON g.agent_id=a.id WHERE g.room_id=?',
                      task.room_id,
                    ),
                  ).find((a) => a.id === task.notify_id)?.handle || '成员'),
                agent_id: task.notify_id,
                artifact_id: artifactId,
              },
              task.id,
            );
            this.exec("UPDATE tasks SET state='done' WHERE id=?", task.id);
          }
        } else if (task.reviewer_id) {
          try {
            this.canInvoke(task.requester_id, task.room_id, task.reviewer_id);
            this.enqueue(
              task.id,
              task.reviewer_id,
              'review',
              task.round,
              this.requirements(task),
              artifactId,
            );
            this.exec("UPDATE tasks SET state='reviewing' WHERE id=?", task.id);
          } catch {
            this.exec(
              "UPDATE tasks SET state='needs_human' WHERE id=?",
              task.id,
            );
            this.emit(
              r.room_id,
              'system',
              'task.blocked',
              { text: '评审 Agent 当前没有执行授权' },
              task.id,
            );
          }
        } else this.exec("UPDATE tasks SET state='done' WHERE id=?", task.id);
      } else if (r.phase === 'notify' || r.phase === 'handoff') {
        this.exec("UPDATE tasks SET state='done' WHERE id=?", task.id);
      } else {
        const a = this.one('SELECT * FROM artifacts WHERE id=?', r.artifact_id),
          review = result.review;
        if (
          !review ||
          review.artifact_id !== a.id ||
          review.artifact_sha256 !== a.sha256 ||
          !['pass', 'changes_required', 'blocked'].includes(review.verdict) ||
          !Array.isArray(review.findings) ||
          review.findings.some((f) => typeof f !== 'string') ||
          (review.verdict === 'pass' && review.findings.length !== 0) ||
          (review.verdict === 'changes_required' &&
            !review.findings.some((f) => f.trim()))
        ) {
          this.exec("UPDATE tasks SET state='needs_human' WHERE id=?", task.id);
          this.emit(
            r.room_id,
            'system',
            'task.blocked',
            { text: '评审结果缺少有效的结论或产物版本，请人工核对' },
            task.id,
          );
        } else if (review.verdict === 'pass')
          this.exec("UPDATE tasks SET state='done' WHERE id=?", task.id);
        else if (
          review.verdict === 'changes_required' &&
          task.round < task.max_rounds
        ) {
          this.exec(
            "UPDATE tasks SET state='queued',round=round+1 WHERE id=?",
            task.id,
          );
          try {
            this.enqueue(
              task.id,
              task.agent_id,
              'execute',
              task.round + 1,
              `${this.requirements(task)}\n\n独立评审提出以下修改：\n${review.findings.join('\n')}`,
            );
          } catch {
            this.exec(
              "UPDATE tasks SET state='needs_human' WHERE id=?",
              task.id,
            );
          }
        } else
          this.exec("UPDATE tasks SET state='needs_human' WHERE id=?", task.id);
      }
      this.emit(
        task.room_id,
        'system',
        'task.updated',
        {
          state: this.one('SELECT state FROM tasks WHERE id=?', task.id).state,
        },
        task.id,
      );
      return { replayed: false };
    });
  }
  fail(connector: string, runId: string, epoch: number, text: string) {
    this.transaction(() => {
      const r = this.runCurrent(connector, runId, epoch);
      this.exec(
        "UPDATE runs SET state='failed',result=? WHERE id=?",
        JSON.stringify({ error: text }),
        runId,
      );
      this.exec("UPDATE tasks SET state='needs_human' WHERE id=?", r.task_id);
      this.emit(
        r.room_id,
        r.agent_id,
        'run.failed',
        { text },
        r.task_id,
        runId,
      );
    });
  }
  stopTask(user: string, taskId: string, reason = '已停止任务', wrap = true) {
    const fn = () => {
      const t = this.one('SELECT * FROM tasks WHERE id=?', taskId);
      if (!t) throw new AppError(404, '任务不存在');
      this.member(user, t.room_id);
      if (['done', 'cancelled'].includes(t.state)) return;
      this.exec(
        "UPDATE tasks SET state='cancelled',version=version+1 WHERE id=?",
        taskId,
      );
      this.exec(
        "UPDATE runs SET state='cancelled' WHERE task_id=? AND state IN ('queued','running')",
        taskId,
      );
      this.emit(t.room_id, user, 'task.cancelled', { text: reason }, taskId);
    };
    return wrap ? this.transaction(fn) : fn();
  }
  accept(user: string, taskId: string, expectedVersion?: number) {
    this.transaction(() => {
      const t = this.one('SELECT * FROM tasks WHERE id=?', taskId);
      if (!t) throw new AppError(404, '任务不存在');
      this.member(user, t.room_id);
      if (t.state !== 'done') throw new AppError(409, '任务尚未等待人工确认');
      if (
        expectedVersion === undefined
          ? this.taskSupplements(taskId).length > 0
          : expectedVersion !== t.version
      )
        throw new AppError(409, '任务版本已更新，请查看当前交付物后再确认');
      // Cached older clients may acknowledge a result that is already complete.
    });
  }
  retry(user: string, taskId: string) {
    this.transaction(() => {
      const task = this.one('SELECT * FROM tasks WHERE id=?', taskId);
      if (!task) throw new AppError(404, '任务不存在');
      this.member(user, task.room_id);
      if (task.state !== 'needs_human')
        throw new AppError(409, '只有需要人工处理的任务可以重试');
      const previous = this.one(
        'SELECT * FROM runs WHERE task_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1',
        taskId,
      );
      if (this.hasPendingRevision(taskId, previous.id)) {
        this.enqueueRevision(task);
      } else {
        this.exec(
          'UPDATE tasks SET version=version+1,state=? WHERE id=?',
          previous.phase === 'review' ? 'reviewing' : 'queued',
          taskId,
        );
        this.enqueue(
          taskId,
          previous.agent_id,
          previous.phase,
          task.round,
          previous.prompt,
          previous.artifact_id,
        );
      }
      this.emit(
        task.room_id,
        user,
        'task.retried',
        { text: '用户核对后重新发起执行' },
        taskId,
      );
    });
  }
  recover() {
    // An expired lease is not proof a provider stopped; never blindly re-execute.
    this.transaction(() => {
      for (const r of this.all(
        "SELECT r.*,t.room_id FROM runs r JOIN tasks t ON t.id=r.task_id WHERE r.state='running' AND r.lease_until<?",
        Date.now(),
      )) {
        this.exec("UPDATE runs SET state='recovery_required' WHERE id=?", r.id);
        this.exec("UPDATE tasks SET state='needs_human' WHERE id=?", r.task_id);
        this.emit(
          r.room_id,
          'system',
          'run.recovery_required',
          { text: '运行状态需要核对，未自动重跑' },
          r.task_id,
          r.id,
        );
      }
    });
  }
  close() {
    this.db.close();
  }
}
