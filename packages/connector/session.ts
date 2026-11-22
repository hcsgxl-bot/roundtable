import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  lstatSync,
  realpathSync,
  readFileSync,
  mkdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import type { AgentConfig, RunRequest } from '../contracts/index.ts';
import { executionProtocol } from './prompts.ts';

const digest = (text: string) =>
  createHash('sha256').update(text).digest('hex');
export function workspaceSignature(project: string) {
  try {
    const git = (...args: string[]) =>
      execFileSync('git', args, {
        cwd: project,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        maxBuffer: 4 * 1024 * 1024,
      });
    const status = git(
      'status',
      '--no-renames',
      '--porcelain=v1',
      '-z',
      '--untracked-files=all',
    );
    const stamps = status
      .split('\0')
      .filter(Boolean)
      .map((entry) => {
        const stat = lstatSync(join(project, entry.slice(3)), {
          throwIfNoEntry: false,
          bigint: true,
        });
        return [
          entry,
          stat?.mtimeNs.toString(),
          stat?.ctimeNs.toString(),
          stat?.size.toString(),
        ];
      });
    const head = git('rev-parse', 'HEAD').trim();
    return {
      head,
      hash: digest(head + JSON.stringify(stamps)),
      files: Object.fromEntries(
        stamps
          .slice(0, 512)
          .map((stamp) => [stamp[0].slice(3), digest(JSON.stringify(stamp))]),
      ),
    };
  } catch {
    return null;
  }
}

export function workspaceNotice(
  project: string,
  previous: ReturnType<typeof workspaceSignature>,
) {
  const now = workspaceSignature(project);
  if (now && previous?.hash === now.hash) return '';
  const names = new Set<string>();
  if (now && previous?.files) {
    for (const name of [
      ...Object.keys(previous.files),
      ...Object.keys(now.files),
    ]) {
      if (previous.files[name] !== now.files[name]) names.add(name);
    }
    if (previous.head !== now.head && /^[0-9a-f]{40,64}$/.test(previous.head)) {
      try {
        const files = execFileSync(
          'git',
          ['diff', '--name-only', '-z', previous.head, now.head, '--'],
          {
            cwd: project,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
          },
        );
        for (const name of files.split('\0').filter(Boolean)) names.add(name);
      } catch {
        /* The previous commit may no longer exist. */
      }
    }
  }
  return (
    '工作区可能已有变动，涉及的文件请重新读取。' +
    Array.from(names).slice(0, 12).join('、').slice(0, 600)
  );
}

type Saved = {
  runId: string;
  sessionId: string;
  binding: string;
  signature: ReturnType<typeof workspaceSignature>;
  roster: string;
};
export function sessionFiles(
  dir: string,
  config: AgentConfig,
  run: RunRequest,
  project: string,
) {
  const root = resolve(
    dir,
    'rooms',
    digest(JSON.stringify([run.room_id, run.agent_id])),
  );
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const path = join(root, 'session.json');
  const binding = digest(
    JSON.stringify([
      realpathSync(project),
      config.provider,
      config.binary,
      config.distribution,
      config.platform,
      config.model,
      executionProtocol(config, run),
    ]),
  );
  let saved: Saved | undefined;
  try {
    saved = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (
      !(error instanceof SyntaxError) &&
      (error as NodeJS.ErrnoException).code !== 'ENOENT'
    )
      throw error;
  }
  const prior =
    saved && saved.binding === binding && saved.runId === run.previous_run
      ? saved
      : undefined;
  return {
    root,
    prior,
    save(sessionId: string) {
      const data: Saved = {
        sessionId,
        binding,
        runId: run.id,
        signature: workspaceSignature(project),
        roster: JSON.stringify(run.roster || []),
      };
      writeFileSync(path + '.tmp', JSON.stringify(data), { mode: 0o600 });
      renameSync(path + '.tmp', path);
    },
  };
}
