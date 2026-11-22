import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  renameSync,
} from 'node:fs';
import { join } from 'node:path';
import type { AgentConfig, RunRequest, RunResult } from '../contracts/index.ts';
import { runProvider, safeText } from './provider.ts';
export type Transport = {
  claim: () => Promise<RunRequest | null>;
  current: (run: RunRequest) => Promise<boolean>;
  heartbeat: (runs: string[]) => Promise<void>;
  progress: (run: RunRequest, text: string) => Promise<void>;
  artifact: (run: RunRequest) => Promise<any>;
  finish: (run: RunRequest, result: RunResult, key: string) => Promise<void>;
  fail: (run: RunRequest, message: string) => Promise<void>;
};
export class Worker {
  transport: Transport;
  profiles: AgentConfig[];
  projects: Record<string, string>;
  dir: string;
  active?: { run: RunRequest; abort: AbortController };
  timer: any;
  busy = false;
  stopped = false;
  execute: typeof runProvider;
  constructor(
    transport: Transport,
    profiles: AgentConfig[],
    projects: Record<string, string>,
    dir: string,
    execute = runProvider,
  ) {
    this.transport = transport;
    this.profiles = profiles;
    this.projects = projects;
    this.dir = dir;
    this.execute = execute;
    mkdirSync(join(dir, 'outbox'), { recursive: true });
  }
  async flush() {
    for (const name of readdirSync(join(this.dir, 'outbox')).filter((n) =>
      n.endsWith('.json'),
    )) {
      const file = join(this.dir, 'outbox', name),
        entry = JSON.parse(readFileSync(file, 'utf8'));
      try {
        await this.transport.finish(entry.run, entry.result, entry.key);
        unlinkSync(file);
      } catch (error) {
        if ([400, 403, 404, 409].includes((error as any).statusCode)) {
          renameSync(file, file + '.blocked');
          continue;
        }
        throw error;
      }
    }
  }
  async tick() {
    if (this.stopped) return;
    try {
      await this.transport.heartbeat(this.active ? [this.active.run.id] : []);
      if (this.active && !(await this.transport.current(this.active.run)))
        this.active.abort.abort();
    } catch {
      return;
    }
    if (this.busy) return;
    this.busy = true;
    try {
      await this.flush();
      const run = await this.transport.claim();
      if (!run) return;
      const abort = new AbortController();
      this.active = { run, abort };
      const config = this.profiles.find((p) => p.id === run.agent_id),
        project = this.projects[run.project_key];
      if (!config || !project) throw new Error('Agent 或项目未在这台机器配置');
      const artifact =
        run.phase === 'review' ? await this.transport.artifact(run) : undefined;
      let previous = '';
      const result = await this.execute(
        config,
        run,
        project,
        this.dir,
        artifact,
        abort.signal,
        (text) => {
          if (text !== previous) {
            previous = text;
            this.transport.progress(run, text).catch(() => {});
          }
        },
      );
      const entry = {
          run: {
            ...run,
            attachments: undefined,
            context: undefined,
            cold_context: undefined,
            handoff_source: undefined,
          },
          result,
          key: `${run.id}:${run.epoch}`,
        },
        file = join(this.dir, 'outbox', `${run.id}.json`);
      writeFileSync(file + '.tmp', JSON.stringify(entry), { mode: 0o600 });
      renameSync(file + '.tmp', file);
      // Execution is complete. A failed acknowledgement must leave the durable
      // outbox for replay, not turn a successful provider run into a failed run.
      this.active = undefined;
      await this.flush();
    } catch (error) {
      if (this.active) {
        try {
          await this.transport.fail(
            this.active.run,
            safeText((error as Error).message),
          );
        } catch {}
      }
    } finally {
      this.active = undefined;
      this.busy = false;
    }
  }
  start() {
    this.timer = setInterval(() => {
      this.tick();
    }, 1000);
    this.tick();
  }
  async stop() {
    this.stopped = true;
    clearInterval(this.timer);
    this.active?.abort.abort();
    const deadline = Date.now() + 8000;
    while (this.busy && Date.now() < deadline)
      await new Promise((r) => setTimeout(r, 50));
  }
}
