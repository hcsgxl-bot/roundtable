import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

export function managedProjectPath(dataDir: string, key: string) {
  if (!/^project-[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(key))
    throw new Error('Invalid managed project key');
  return join(dataDir, 'projects', key);
}

export function initializeProject(path: string) {
  mkdirSync(path, { recursive: true });
  if (existsSync(join(path, '.git'))) return;
  const git = (args: string[]) =>
    execFileSync('git', args, {
      cwd: path,
      stdio: 'ignore',
      windowsHide: true,
    });
  git(['init', '--initial-branch=main']);
  if (!existsSync(join(path, 'README.md')))
    writeFileSync(join(path, 'README.md'), '# Project\n');
  git(['add', 'README.md']);
  git([
    '-c',
    'user.name=Chatroom',
    '-c',
    'user.email=chatroom@localhost',
    'commit',
    '-m',
    'Initialize project',
  ]);
}
