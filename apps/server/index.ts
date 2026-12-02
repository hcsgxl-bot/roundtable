import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import staticFiles from '@fastify/static';
import {
  existsSync,
  realpathSync,
  statSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { resolve, join, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { Store } from './store.ts';
import { AppError } from '../../packages/contracts/index.ts';
import type { AgentConfig } from '../../packages/contracts/index.ts';
import { Worker } from '../../packages/connector/worker.ts';
import { initializeProject, managedProjectPath } from './projects.ts';
import { listProjectFiles, readProjectFile } from './files.ts';

export async function buildServer(
  options: {
    dataDir?: string;
    autoRun?: boolean;
    profiles?: AgentConfig[];
    projects?: Record<string, string>;
    publicUrl?: string;
  } = {},
) {
  const publicUrl = options.publicUrl ?? process.env.CHATROOM_PUBLIC_URL;
  let shareOrigin = '';
  if (publicUrl) {
    const parsed = new URL(publicUrl);
    if (
      !['http:', 'https:'].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash ||
      parsed.pathname !== '/'
    )
      throw new Error('CHATROOM_PUBLIC_URL 必须是无凭据的 HTTP(S) 根地址');
    shareOrigin = parsed.origin;
  }
  const dataDir = resolve(
    options.dataDir || process.env.CHATROOM_DATA_DIR || '.local',
  );
  const store = new Store(dataDir),
    app = Fastify({
      logger: false,
      bodyLimit: 1024 * 1024,
      trustProxy: false,
      ajv: { customOptions: { removeAdditional: false } },
    });
  await app.register(cookie);
  app.decorate('store', store);
  app.setErrorHandler((error: any, _request, reply) =>
    reply.code(error.statusCode || 500).send({
      error: error.statusCode
        ? error.message
        : '服务处理失败，请检查本机服务状态',
    }),
  );
  app.addHook('onRequest', async (req, reply) => {
    if (
      !['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
      req.headers.origin
    ) {
      try {
        if (new URL(req.headers.origin).host !== req.headers.host)
          throw new Error();
      } catch {
        throw new AppError(403, '请求来源与本站不一致');
      }
    }
  });
  const user = (req: any) => {
    const session = store.authenticate(req.cookies?.chatroom_session || '');
    if (!session) throw new AppError(401, '请登录工作室');
    return session.user_id;
  };
  const connector = (req: any) => {
    const token = String(req.headers.authorization || '').replace(
      /^Bearer /,
      '',
    );
    const identity = store.authenticate(token, 'connector');
    if (!identity) throw new AppError(401, '连接器身份已失效');
    return identity;
  };
  const bodySchema = (properties: any, required: string[]) => ({
    body: { type: 'object', properties, required, additionalProperties: false },
  });
  const str = { type: 'string', minLength: 1, maxLength: 200 },
    text = { type: 'string', minLength: 1, maxLength: 20000 };
  app.get('/api/health', async () => ({ ok: true, storage: 'sqlite' }));
  function isLocal(req: any) {
    const host = (req.headers.host || '').split(':')[0];
    return (
      ['127.0.0.1', '::1'].includes(req.ip) &&
      ['127.0.0.1', 'localhost'].includes(host)
    );
  }
  function requireLocal(req: any) {
    if (!isLocal(req)) throw new AppError(403, '远程设备请使用邀请登录');
  }
  app.post('/api/session/local', async (req, reply) => {
    requireLocal(req);
    const token = store.token('owner');
    reply.setCookie('chatroom_session', token, {
      httpOnly: true,
      sameSite: 'strict',
      path: '/',
      maxAge: 86400,
      secure: req.protocol === 'https',
    });
    return { ok: true };
  });
  app.post(
    '/api/session/redeem',
    { schema: bodySchema({ token: str }, ['token']) },
    async (req, reply) => {
      const result = store.redeem((req.body as any).token);
      reply.setCookie('chatroom_session', result.token, {
        httpOnly: true,
        sameSite: 'strict',
        path: '/',
        maxAge: 86400,
        secure: req.protocol === 'https',
      });
      return { ok: true };
    },
  );
  app.delete('/api/session', async (req, reply) => {
    user(req);
    store.exec(
      'DELETE FROM access_tokens WHERE hash=?',
      (await import('./store.ts')).hash(req.cookies.chatroom_session),
    );
    reply.clearCookie('chatroom_session', { path: '/' });
    return { ok: true };
  });
  app.post('/api/session/pair', async (req) => {
    const identity = user(req);
    if (
      !shareOrigin ||
      ['localhost', '127.0.0.1', '[::1]'].includes(
        new URL(shareOrigin).hostname,
      )
    )
      throw new AppError(
        409,
        '手机连接尚未开放，请先配置可供手机访问的服务地址',
      );
    return {
      token: store.token(identity, 'invite', undefined, 10 * 60 * 1000),
    };
  });
  function canonicalFolder(raw: string) {
    if (
      !isAbsolute(raw) ||
      !statSync(raw, { throwIfNoEntry: false })?.isDirectory()
    )
      throw new AppError(400, '请输入本机已有目录的绝对路径');
    return realpathSync.native(raw);
  }
  function requireHostOwner(req: any) {
    requireLocal(req);
    if (user(req) !== 'owner')
      throw new AppError(403, '仅主机所有者可设置本机目录');
  }
  function localProject(req: any) {
    requireHostOwner(req);
    const room = req.params.room;
    store.roomOwner('owner', room);
    return store.one('SELECT * FROM rooms WHERE id=?', room);
  }
  function projectFolder(projectKey: string) {
    return (
      store.one(
        'SELECT path FROM local_folders WHERE project_key=?',
        projectKey,
      )?.path ||
      worker?.projects[projectKey] ||
      ''
    );
  }
  app.get('/api/rooms/:room/folder', async (req) => {
    const room = localProject(req);
    return { path: projectFolder(room.project_key) };
  });
  app.put(
    '/api/rooms/:room/folder',
    {
      schema: bodySchema(
        { path: { type: 'string', minLength: 1, maxLength: 4096 } },
        ['path'],
      ),
    },
    async (req) => {
      const room = localProject(req),
        raw = (req.body as any).path.trim();
      if (room.archived) throw new AppError(409, '项目已归档');
      const path = canonicalFolder(raw);
      const existing = store.one(
        'SELECT path FROM local_folders WHERE project_key=?',
        room.project_key,
      );
      if (existing?.path === path) return { path };
      if (
        store.one(
          "SELECT 1 FROM tasks WHERE project_key=? AND state IN ('queued','implementing','reviewing','needs_human') LIMIT 1",
          room.project_key,
        )
      )
        throw new AppError(409, '请先结束或取消当前任务，再切换目录');
      const occupied = store.one(
        'SELECT 1 FROM local_folders WHERE path=? AND project_key<>?',
        path,
        room.project_key,
      );
      if (
        occupied ||
        Object.entries(worker?.projects || {}).some(
          ([key, folder]) =>
            key !== room.project_key && resolve(folder) === path,
        )
      )
        throw new AppError(409, '该目录已绑定其他项目');
      store.transaction(() => {
        store.exec(
          'INSERT INTO local_folders VALUES(?,?,?) ON CONFLICT(project_key) DO UPDATE SET path=excluded.path,changed_at=excluded.changed_at',
          room.project_key,
          path,
          Date.now(),
        );
        store.exec(
          "DELETE FROM agent_sessions WHERE room_id=? AND agent_id IN (SELECT id FROM agents WHERE connector_id='local')",
          room.id,
        );
      });
      if (worker) worker.projects[room.project_key] = path;
      return { path };
    },
  );
  app.get('/api/rooms', async (req) => {
    return store.rooms(user(req));
  });
  app.post(
    '/api/rooms',
    {
      schema: bodySchema(
        {
          name: { type: 'string', minLength: 1, maxLength: 80 },
          folder: { type: 'string', minLength: 1, maxLength: 4096 },
          agent_ids: {
            type: 'array',
            items: str,
            maxItems: 30,
            uniqueItems: true,
          },
          key: str,
        },
        ['name', 'key'],
      ),
    },
    async (req) => {
      const b = req.body as any,
        identity = user(req);
      let folder: string | undefined;
      if (b.folder) {
        requireHostOwner(req);
        folder = canonicalFolder(b.folder.trim());
      }
      const room = store.createRoom(
        identity,
        b.name,
        b.agent_ids || [],
        b.key,
        folder,
        Object.values(worker?.projects || {}),
      );
      if (worker) provisionProject(room.project_key);
      return room;
    },
  );
  app.patch(
    '/api/rooms/:room',
    {
      schema: bodySchema(
        {
          name: { type: 'string', minLength: 1, maxLength: 80 },
          archived: { type: 'boolean' },
        },
        [],
      ),
    },
    async (req) =>
      store.updateRoom(user(req), (req.params as any).room, req.body as any),
  );
  app.post(
    '/api/rooms/:room/preferences',
    {
      schema: bodySchema({ pinned: { type: 'boolean' } }, ['pinned']),
    },
    async (req) => {
      store.pinRoom(
        user(req),
        (req.params as any).room,
        (req.body as any).pinned,
      );
      return { ok: true };
    },
  );
  app.get('/api/rooms/:room', async (req) => {
    const identity = user(req);
    const snapshot = store.snapshot(identity, (req.params as any).room);
    return {
      ...snapshot,
      share_origin: shareOrigin,
      ...(identity === 'owner' &&
        snapshot.role === 'owner' &&
        isLocal(req) && {
          local_folder: projectFolder(snapshot.room.project_key),
        }),
    };
  });
  app.post(
    '/api/rooms/:room/invites',
    { schema: bodySchema({ name: str }, ['name']) },
    async (req) => ({
      token: store.invite(
        user(req),
        (req.params as any).room,
        (req.body as any).name,
      ),
    }),
  );
  app.post(
    '/api/rooms/:room/messages',
    { schema: bodySchema({ text, key: str }, ['text', 'key']) },
    async (req) => ({
      seq: store.message(
        user(req),
        (req.params as any).room,
        (req.body as any).text,
        (req.body as any).key,
      ),
    }),
  );
  app.post(
    '/api/tasks',
    {
      schema: bodySchema(
        {
          room_id: str,
          agent_id: str,
          reviewer_id: str,
          prompt: text,
          project_key: str,
          key: str,
        },
        ['room_id', 'agent_id', 'prompt', 'key'],
      ),
    },
    async (req) => ({ id: store.createTask(user(req), req.body) }),
  );
  app.post(
    '/api/rooms/:room/dispatches',
    {
      bodyLimit: 15 * 1024 * 1024,
      schema: bodySchema(
        {
          text: { ...text, minLength: 0 },
          key: str,
          project_key: str,
          attachments: {
            type: 'array',
            maxItems: 4,
            items: {
              type: 'object',
              required: ['name', 'data'],
              additionalProperties: false,
              properties: {
                name: { type: 'string', maxLength: 180 },
                data: { type: 'string', maxLength: 5592408 },
              },
            },
          },
        },
        ['text', 'key'],
      ),
    },
    async (req) => {
      const body = req.body as any;
      return store.dispatch(
        user(req),
        (req.params as any).room,
        body.text,
        body.project_key,
        body.key,
        body.attachments,
      );
    },
  );
  app.post(
    '/api/tasks/:task/supplements',
    {
      schema: bodySchema({ text: { ...text, maxLength: 4000 }, key: str }, [
        'text',
        'key',
      ]),
    },
    async (req) => {
      const { task } = req.params as { task: string };
      const { text, key } = req.body as { text: string; key: string };
      return store.supplement(user(req), task, text, key);
    },
  );
  app.post(
    '/api/tasks/:task/actions',
    {
      schema: bodySchema(
        {
          action: { type: 'string', enum: ['stop', 'accept', 'retry'] },
          confirmed: { type: 'boolean' },
          version: { type: 'integer', minimum: 1 },
        },
        ['action'],
      ),
    },
    async (req) => {
      const u = user(req),
        task = (req.params as any).task,
        b = req.body as any;
      if (b.action === 'stop') store.stopTask(u, task);
      else if (b.action === 'accept') store.accept(u, task, b.version);
      else {
        if (!b.confirmed) throw new AppError(400, '请先核对上次执行的副作用');
        store.retry(u, task);
      }
      return { ok: true };
    },
  );
  app.post(
    '/api/rooms/:room/agents/:agent',
    { schema: bodySchema({ active: { type: 'boolean' } }, ['active']) },
    async (req) => {
      const p = req.params as any;
      store.setGrant(user(req), p.room, p.agent, (req.body as any).active);
      return { ok: true };
    },
  );
  app.get('/api/rooms/:room/attachments/:file', async (req, reply) => {
    const { room, file } = req.params as any;
    store.member(user(req), room);
    const row = store.one(
      'SELECT name,mime,bytes FROM attachments WHERE room_id=? AND id=?',
      room,
      file,
    );
    if (!row) throw new AppError(404, '附件不存在');
    const inlinePdf =
      row.mime === 'application/pdf' && (req.query as any)?.inline === '1';
    const disposition =
      row.mime.startsWith('image/') || inlinePdf ? 'inline' : 'attachment';
    const csp = inlinePdf
      ? "default-src 'none'; object-src 'self'; frame-ancestors 'self'"
      : "default-src 'none'; sandbox";
    return reply
      .header('Cache-Control', 'private, no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', csp)
      .header(
        'Content-Disposition',
        disposition +
          "; filename*=UTF-8''" +
          encodeURIComponent(row.name).replace(/'/g, '%27'),
      )
      .type(row.mime)
      .send(Buffer.from(row.bytes));
  });
  app.get('/api/rooms/:room/files', async (req) => {
    const identity = user(req);
    const { room } = req.params as { room: string };
    store.member(identity, room);
    const row = store.one('SELECT project_key FROM rooms WHERE id=?', room);
    const folder = row ? projectFolder(row.project_key) : '';
    if (!folder || !existsSync(folder))
      return { available: false, dir: '', entries: [] };
    return {
      available: true,
      ...listProjectFiles(folder, String((req.query as any)?.dir || '')),
    };
  });
  app.get('/api/rooms/:room/file', async (req, reply) => {
    const identity = user(req);
    const { room } = req.params as { room: string };
    store.member(identity, room);
    const relPath = String((req.query as any)?.path || '');
    if (!relPath) throw new AppError(400, '请指定文件路径');
    const row = store.one('SELECT project_key FROM rooms WHERE id=?', room);
    const folder = row ? projectFolder(row.project_key) : '';
    if (!folder) throw new AppError(404, '当前项目未绑定本机目录');
    const file = readProjectFile(folder, relPath);
    if (
      (req.query as any)?.raw === '1' &&
      (file.kind === 'image' || file.kind === 'pdf')
    ) {
      const disposition =
        (req.query as any)?.download === '1' ? 'attachment' : 'inline';
      const csp =
        file.kind === 'pdf' && disposition === 'inline'
          ? "default-src 'none'; object-src 'self'; frame-ancestors 'self'"
          : "default-src 'none'; sandbox";
      return reply
        .header('Cache-Control', 'private, no-store')
        .header('X-Content-Type-Options', 'nosniff')
        .header('Content-Security-Policy', csp)
        .header(
          'Content-Disposition',
          disposition +
            "; filename*=UTF-8''" +
            encodeURIComponent(file.name).replace(/'/g, '%27'),
        )
        .type(file.mime)
        .send(file.bytes);
    }
    if (file.kind === 'image' || file.kind === 'pdf')
      return {
        kind: file.kind,
        path: file.path,
        name: file.name,
        mime: file.mime,
        size: file.size,
        rawUrl:
          '/api/rooms/' +
          encodeURIComponent(room) +
          '/file?path=' +
          encodeURIComponent(file.path) +
          '&raw=1',
      };
    return file;
  });
  app.get('/api/artifacts/:artifact', async (req) =>
    store.artifact(user(req), (req.params as any).artifact),
  );
  app.get('/api/rooms/:room/events', async (req) =>
    store.events(
      user(req),
      (req.params as any).room,
      Math.max(0, Number((req.query as any).after) || 0),
    ),
  );
  const streams = new Set<any>();
  app.get('/api/rooms/:room/stream', async (req, reply) => {
    const u = user(req),
      room = (req.params as any).room;
    store.member(u, room);
    let after =
      Number(req.headers['last-event-id'] || (req.query as any).after) || 0;
    reply.hijack();
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    streams.add(reply.raw);
    let alive = true;
    const send = () => {
      if (!alive) return;
      try {
        user(req);
        for (const event of store.events(u, room, after)) {
          reply.raw.write(
            `id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`,
          );
          after = event.seq;
        }
        reply.raw.write(': heartbeat\n\n');
      } catch {
        reply.raw.end();
      }
    };
    send();
    const timer = setInterval(send, 1000);
    reply.raw.on('close', () => {
      alive = false;
      clearInterval(timer);
      streams.delete(reply.raw);
    });
  });
  app.post(
    '/api/connectors',
    { schema: bodySchema({ name: str }, ['name']) },
    async (req) => store.addConnector(user(req), (req.body as any).name),
  );
  app.post(
    '/api/connector/agents',
    {
      schema: bodySchema(
        {
          id: str,
          name: str,
          provider: { type: 'string', enum: ['claude', 'codex'] },
          model: { type: 'string', maxLength: 200 },
          room_id: str,
        },
        ['name', 'provider', 'model', 'room_id'],
      ),
    },
    async (req) => {
      const c = connector(req),
        b = req.body as any;
      return { id: store.addAgent(c.user_id, c.connector_id, b, b.room_id) };
    },
  );
  app.post(
    '/api/connector/heartbeat',
    {
      schema: bodySchema(
        { runs: { type: 'array', items: str, maxItems: 20 } },
        [],
      ),
    },
    async (req) => {
      store.heartbeat(
        connector(req).connector_id,
        (req.body as any)?.runs || [],
      );
      return { ok: true };
    },
  );
  app.post('/api/connector/claim', async (req) =>
    store.claim(
      connector(req).connector_id,
      (req.body as any)?.projectInputs === true,
      (req.body as any)?.sessions === true,
    ),
  );
  app.get('/api/connector/runs/:run', async (req) => {
    const c = connector(req),
      r = store.one(
        'SELECT state,epoch FROM runs WHERE id=? AND connector_id=?',
        (req.params as any).run,
        c.connector_id,
      );
    if (!r) throw new AppError(404, '执行不存在');
    return r;
  });
  app.get('/api/connector/artifacts/:artifact', async (req) => {
    const c = connector(req),
      a = (req.params as any).artifact;
    const r = store.one(
      "SELECT t.requester_id FROM runs r JOIN tasks t ON t.id=r.task_id WHERE r.connector_id=? AND r.artifact_id=? AND r.state='running'",
      c.connector_id,
      a,
    );
    if (!r) throw new AppError(403, '产物不属于这个连接器的活跃任务');
    return store.artifact(r.requester_id, a);
  });
  app.post('/api/rooms/:room/agents/:agent/reset-session', async (req) => {
    const { room, agent } = req.params as { room: string; agent: string };
    return store.resetSession(user(req), room, agent);
  });
  const resultSchema = {
    type: 'object',
    additionalProperties: false,
    required: ['text'],
    properties: {
      text: { type: 'string', maxLength: 60000 },
      sessionRenewed: { type: 'boolean' },
      cacheReadTokens: { type: 'integer', minimum: 0 },
      usage: {
        type: 'object',
        additionalProperties: false,
        required: ['inputTokens', 'cacheReadTokens', 'outputTokens'],
        properties: {
          inputTokens: { type: 'integer', minimum: 0 },
          cacheReadTokens: { type: 'integer', minimum: 0 },
          cacheWriteTokens: { type: 'integer', minimum: 0 },
          outputTokens: { type: 'integer', minimum: 0 },
          costUsd: { type: 'number', minimum: 0 },
          durationMs: { type: 'integer', minimum: 0 },
        },
      },
      rateLimits: {
        type: 'object',
        additionalProperties: false,
        required: ['capturedAt', 'windows'],
        properties: {
          capturedAt: { type: 'integer', minimum: 0 },
          windows: {
            type: 'array',
            maxItems: 4,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['windowMinutes', 'usedPercent'],
              properties: {
                windowMinutes: { type: 'integer', minimum: 1 },
                usedPercent: { type: 'number', minimum: 0, maximum: 100 },
                resetsAt: { type: 'integer', minimum: 0 },
              },
            },
          },
        },
      },
      sessionId: str,
      model: { type: 'string', maxLength: 200 },
      artifact: {
        type: 'object',
        additionalProperties: false,
        required: ['kind', 'content'],
        properties: {
          kind: { type: 'string', enum: ['report', 'patch'] },
          content: { type: 'string', maxLength: 800000 },
          baseCommit: { type: 'string', maxLength: 200 },
          headCommit: { type: 'string', maxLength: 200 },
        },
      },
      review: {
        type: 'object',
        additionalProperties: false,
        properties: {
          verdict: {
            type: 'string',
            enum: ['pass', 'changes_required', 'blocked'],
          },
          artifact_id: str,
          artifact_sha256: { type: 'string', pattern: '^[a-f0-9]{64}$' },
          findings: {
            type: 'array',
            maxItems: 100,
            items: { type: 'string', maxLength: 4000 },
          },
        },
      },
    },
  };
  app.post(
    '/api/connector/runs/:run/events',
    {
      schema: bodySchema(
        {
          epoch: { type: 'integer', minimum: 1 },
          type: { type: 'string', enum: ['progress', 'completed', 'failed'] },
          key: str,
          text,
          result: resultSchema,
        },
        ['epoch', 'type'],
      ),
    },
    async (req) => {
      const c = connector(req),
        b = req.body as any,
        run = (req.params as any).run;
      if (b.type === 'progress')
        store.progress(c.connector_id, run, b.epoch, b.text || '');
      if (b.type === 'failed')
        store.fail(c.connector_id, run, b.epoch, b.text || '执行失败');
      if (b.type === 'completed') {
        if (!b.key || typeof b.result?.text !== 'string')
          throw new AppError(400, '完成事件缺少结果和幂等标识');
        return store.finish(c.connector_id, run, b.epoch, b.result, b.key);
      }
      return { ok: true };
    },
  );
  const dist = resolve('dist');
  if (existsSync(join(dist, 'index.html'))) {
    await app.register(staticFiles, { root: dist });
    app.setNotFoundHandler((req, reply) =>
      req.url.startsWith('/api/')
        ? reply.code(404).send({ error: '接口不存在' })
        : reply.sendFile('index.html'),
    );
  }
  let worker: Worker | undefined;
  function provisionProject(key: string) {
    const bound = store.one(
      'SELECT path FROM local_folders WHERE project_key=?',
      key,
    );
    if (bound) {
      if (worker) worker.projects[key] = bound.path;
      return bound.path;
    }
    const path = managedProjectPath(dataDir, key);
    initializeProject(path);
    if (worker) worker.projects[key] = path;
    return path;
  }
  if (options.autoRun !== false) {
    const configPath = join(dataDir, 'config.json');
    let config: any;
    if (existsSync(configPath))
      config = JSON.parse(readFileSync(configPath, 'utf8'));
    else {
      const root = process.platform === 'win32' ? '~/.local/bin/' : '';
      config = {
        profiles: [
          {
            id: 'claude',
            name: 'Claude Code',
            provider: 'claude',
            model: '',
            platform: process.platform === 'win32' ? 'wsl' : 'native',
            binary: root + 'claude',
            distribution: 'Ubuntu-22.04',
          },
          {
            id: 'codex',
            name: 'Codex',
            provider: 'codex',
            model: '',
            platform: process.platform === 'win32' ? 'wsl' : 'native',
            binary: root + 'codex',
            distribution: 'Ubuntu-22.04',
          },
        ],
        projects: { sandbox: join(dataDir, 'projects', 'sandbox') },
      };
      writeFileSync(configPath, JSON.stringify(config, null, 2), {
        mode: 0o600,
      });
    }
    const profiles = options.profiles || config.profiles,
      projects = { ...(options.projects || config.projects) };
    for (const room of store.rooms('owner'))
      if (room.project_key.startsWith('project-') && room.role === 'owner')
        projects[room.project_key] = provisionProject(room.project_key);
    const bound = new Set<string>();
    for (const row of store.all('SELECT project_key,path FROM local_folders')) {
      bound.add(row.project_key);
      projects[row.project_key] = row.path;
    }
    for (const [key, path] of Object.entries(projects))
      if (!bound.has(key)) mkdirSync(path as string, { recursive: true });
    const sandbox = !bound.has('sandbox') && projects.sandbox;
    if (sandbox && !existsSync(join(sandbox, '.git'))) {
      execFileSync('git', ['init', '--initial-branch=main'], {
        cwd: sandbox,
        stdio: 'ignore',
      });
      writeFileSync(
        join(sandbox, 'README.md'),
        '# Chatroom sandbox\n\nA separate workspace for agent validation.\n',
      );
      execFileSync('git', ['add', 'README.md'], { cwd: sandbox });
      execFileSync(
        'git',
        [
          '-c',
          'user.name=Chatroom Sandbox',
          '-c',
          'user.email=sandbox@localhost',
          'commit',
          '-m',
          'Initialize isolated sandbox',
        ],
        { cwd: sandbox, stdio: 'ignore' },
      );
    }
    if (!store.one('SELECT 1 FROM connectors WHERE id=?', 'local'))
      store.addConnector('owner', '本机 · WSL', 'local');
    for (const p of profiles) store.addAgent('owner', 'local', p);
    worker = new Worker(
      {
        claim: async () => {
          const run = store.claim('local');
          if (!run) return null;
          const managed =
            run.project_key.startsWith('project-') ||
            (run.project_key === 'sandbox' &&
              resolve(projects.sandbox || '.') ===
                resolve(dataDir, 'projects', 'sandbox'));
          return {
            ...run,
            managed_folder:
              managed &&
              !store.one(
                'SELECT 1 FROM local_folders WHERE project_key=?',
                run.project_key,
              ),
          };
        },
        current: async (r) =>
          store.one('SELECT state FROM runs WHERE id=?', r.id)?.state ===
          'running',
        heartbeat: async (runs) => store.heartbeat('local', runs),
        progress: async (r, t) => store.progress('local', r.id, r.epoch, t),
        artifact: async (r) => {
          const task = store.one(
            'SELECT requester_id FROM tasks WHERE id=?',
            r.task_id,
          );
          return store.artifact(task.requester_id, r.artifact_id!);
        },
        finish: async (r, result, key) => {
          store.finish('local', r.id, r.epoch, result, key);
        },
        fail: async (r, t) => store.fail('local', r.id, r.epoch, t),
      },
      profiles,
      projects,
      join(dataDir, 'connector'),
    );
    worker.start();
  }
  const recovery = setInterval(() => store.recover(), 10000);
  app.addHook('preClose', async () => {
    clearInterval(recovery);
    for (const stream of streams) stream.end();
    await worker?.stop();
  });
  app.addHook('onClose', async () => store.close());
  return { app, store, worker };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const { app } = await buildServer();
  const port = Number(process.env.PORT) || 4317;
  await app.listen({ port, host: process.env.HOST || '127.0.0.1' });
  console.log(`Chatroom ready: http://127.0.0.1:${port}`);
  const stop = () => app.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
