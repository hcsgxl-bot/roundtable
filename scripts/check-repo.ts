import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve, dirname, posix } from 'node:path';
import { pathToFileURL } from 'node:url';

export function forbiddenPath(path: string) {
  const name = path.replaceAll('\\', '/');
  return (
    /(^|\/)(\.local|\.docs|\.results|node_modules|dist|coverage)(\/|$)/.test(
      name,
    ) ||
    /(^|\/)AGENTS\.md$/i.test(name) ||
    (/(^|\/)\.env(?:\..*)?$/.test(name) && !name.endsWith('.env.example')) ||
    /\.(sqlite(?:-[a-z]+)?|db|pem|p12|pfx|zip|tar|tgz)$/i.test(name)
  );
}
export function textIssues(content: string) {
  const problems: string[] = [];
  if (/-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/.test(content))
    problems.push('private key');
  if (/\b(?:ghp_|github_pat_|sk-)[A-Za-z0-9_-]{24,}\b/.test(content))
    problems.push('credential-shaped value');
  if (/\bAKIA[A-Z0-9]{16}\b/.test(content)) problems.push('AWS access key');
  if (
    /C:[\\/]+Users[\\/]+[\w.-]+[\\/]/i.test(content) ||
    /\/home\/[A-Za-z0-9_.-]+\//.test(content)
  )
    problems.push('personal absolute path');
  return problems;
}
const git = (root: string, args: string[], input?: string) =>
  execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
    input,
  });

export function checkRepository(root: string, history = false) {
  const issues: { path: string; reason: string }[] = [];
  const files = git(root, [
    'ls-files',
    '-z',
    '--cached',
    '--others',
    '--exclude-standard',
  ])
    .split('\0')
    .filter(Boolean);
  const names = new Set(files);
  for (const name of files) {
    if (forbiddenPath(name)) {
      issues.push({ path: name, reason: 'private or generated file' });
      continue;
    }
    const data = readFileSync(resolve(root, name));
    if (data.includes(0)) continue;
    const content = data.toString('utf8');
    for (const reason of textIssues(content))
      issues.push({ path: name, reason });
    if (name.endsWith('.md'))
      for (const match of content.matchAll(/\[[^\]]*\]\(([^\s)]+)\)/g)) {
        const target = match[1].replace(/^<|>$/g, '').split('#')[0];
        if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
        const resolved = posix.normalize(
          posix.join(
            dirname(name).replaceAll('\\', '/'),
            decodeURIComponent(target),
          ),
        );
        if (!names.has(resolved))
          issues.push({
            path: name,
            reason: `untracked or missing link: ${resolved}`,
          });
      }
  }
  let historyBlobs = 0;
  if (history) {
    const objects = git(root, [
      '-c',
      'core.quotePath=false',
      'rev-list',
      '--objects',
      '--all',
    ])
      .trim()
      .split('\n')
      .map((line) => ({ sha: line.slice(0, 40), path: line.slice(41) }));
    const types = git(
      root,
      ['cat-file', '--batch-check=%(objecttype)'],
      objects.map((o) => o.sha).join('\n') + '\n',
    )
      .trim()
      .split('\n');
    for (let i = 0; i < objects.length; i++) {
      const o = objects[i];
      if (o.path && forbiddenPath(o.path))
        issues.push({
          path: o.path,
          reason: 'private or generated path in history',
        });
      if (types[i] !== 'blob') continue;
      historyBlobs++;
      const content = git(root, ['cat-file', 'blob', o.sha]);
      if (content.includes('\0')) continue;
      for (const reason of textIssues(content))
        issues.push({ path: o.path || o.sha, reason: `history: ${reason}` });
    }
  }
  return { files: files.length, historyBlobs, issues };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const result = checkRepository(
    process.cwd(),
    process.argv.includes('--history'),
  );
  console.log(JSON.stringify(result, null, 2));
  if (result.issues.length) process.exitCode = 1;
}
