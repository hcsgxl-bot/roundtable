import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';

const root = execFileSync('git', ['rev-parse', '--show-toplevel'], {
  encoding: 'utf8',
  windowsHide: true,
}).trim();
const file = resolve(
  root,
  execFileSync('git', ['rev-parse', '--git-path', 'info/exclude'], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  }).trim(),
);
const current = existsSync(file) ? readFileSync(file, 'utf8') : '';
const missing = ['/AGENTS.md', '/.docs/', '/.results/'].filter(
  (line) => !current.split(/\r?\n/).includes(line),
);
if (missing.length) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    current + '\n# Personal context, local only\n' + missing.join('\n') + '\n',
  );
}
console.log(
  'Personal context exclusions are configured locally. No hooks or global Git settings changed.',
);
