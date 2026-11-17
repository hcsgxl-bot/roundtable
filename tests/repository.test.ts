import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  checkRepository,
  forbiddenPath,
  textIssues,
} from '../scripts/check-repo.ts';

test('发布检查拒绝运行数据和凭据文件，允许公开配置示例', () => {
  for (const path of [
    '.local/chatroom.sqlite',
    '.results/evidence.json',
    '.docs/HANDOFF.md',
    'AGENTS.md',
    '.env.production',
    'backup.zip',
  ])
    assert.ok(forbiddenPath(path), path);
  for (const path of [
    '.env.example',
    'docs/PRINCIPLES.md',
    'apps/server/store.ts',
  ])
    assert.equal(forbiddenPath(path), false, path);
});
test('扫描报告只描述问题，不回显密钥值', () => {
  const key = 'sk-' + 'a'.repeat(40);
  const issues = textIssues('token=' + key);
  assert.ok(issues.includes('credential-shaped value'));
  assert.ok(!JSON.stringify(issues).includes(key));
  assert.deepEqual(
    textIssues('token: process.env.API_KEY; example: sk-placeholder'),
    [],
  );
});
test('从当前文件删除密钥仍不能通过历史检查；同时发现失效文档链接', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'agent-chatroom-policy-'));
  t.after(() => {
    const rel = relative(resolve(tmpdir()), resolve(root));
    if (!rel.startsWith('..') && rel.startsWith('agent-chatroom-policy-'))
      rmSync(root, { recursive: true, force: true });
  });
  const git = (args: string[]) =>
    execFileSync('git', args, {
      cwd: root,
      stdio: 'ignore',
      windowsHide: true,
    });
  git(['init']);
  const key = 'github_pat_' + 'b'.repeat(40);
  writeFileSync(join(root, 'config.txt'), key);
  git(['add', 'config.txt']);
  git([
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-m',
    'fixture',
  ]);
  writeFileSync(join(root, 'config.txt'), 'No credentials\n');
  git(['add', 'config.txt']);
  git([
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-m',
    'remove',
  ]);
  writeFileSync(join(root, 'README.md'), '[missing](docs/missing.md)\n');
  const current = checkRepository(root),
    history = checkRepository(root, true);
  assert.equal(
    current.issues.filter((i) => i.reason.includes('credential')).length,
    0,
  );
  assert.ok(current.issues.some((i) => i.reason.includes('missing link')));
  assert.ok(
    history.issues.some((i) => i.reason.includes('history: credential')),
  );
  assert.ok(!JSON.stringify(history).includes(key));
});
