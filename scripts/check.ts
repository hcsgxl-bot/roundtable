import { spawnSync } from 'node:child_process';

const npm = process.env.npm_execpath;
if (!npm) throw new Error('Run this check with npm run check.');
for (const step of [
  'format:check',
  'typecheck',
  'test',
  'licenses:check',
  'build',
  'repo:check',
  'release:check',
]) {
  const result = spawnSync(process.execPath, [npm, 'run', step], {
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
