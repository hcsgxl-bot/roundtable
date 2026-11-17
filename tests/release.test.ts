import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { validVersion, releaseMetadata } from '../scripts/release-check.ts';
import {
  checkCI,
  checkReview,
  verifyHosting,
  verifyLocalTag,
  requiredChecks,
} from '../scripts/release-verify.ts';

const sha = 'a'.repeat(40),
  head = 'b'.repeat(40);
const pr = {
  number: 1,
  merged_at: '2026-11-17T00:00:00Z',
  merge_commit_sha: sha,
  base: { ref: 'main' },
  head: { sha: head },
  user: { login: 'author' },
};
const approved = {
  id: 1,
  state: 'APPROVED',
  commit_id: head,
  user: { login: 'reviewer', type: 'User' },
  author_association: 'COLLABORATOR',
};
const checks = () =>
  requiredChecks.map((name, i) => ({
    name,
    id: i + 1,
    head_sha: sha,
    app: { slug: 'github-actions' },
    status: 'completed',
    conclusion: 'success',
  }));
function fixture(t: any) {
  const root = mkdtempSync(join(tmpdir(), 'chatroom-release-test-'));
  t.after(() => {
    const rel = relative(resolve(tmpdir()), resolve(root));
    if (!rel.startsWith('..') && rel.startsWith('chatroom-release-test-'))
      rmSync(root, { recursive: true, force: true });
  });
  const version = '0.1.0-alpha.1';
  mkdirSync(join(root, 'docs/specs'), { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ version }));
  writeFileSync(
    join(root, 'package-lock.json'),
    JSON.stringify({ version, packages: { '': { version } } }),
  );
  writeFileSync(
    join(root, 'docs/specs', version + '.md'),
    `# Spec: ${version}\n`,
  );
  writeFileSync(join(root, 'CHANGELOG.md'), `## ${version} — candidate\n`);
  return root;
}
test('版本契约接受 alpha 与稳定版本，拒绝非法版本和版本/锁文件漂移', (t) => {
  for (const v of ['0.1.0-alpha.1', '1.0.0', '1.2.3+build.4'])
    assert.ok(validVersion(v));
  for (const v of ['01.1.0', '1.0.0-alpha.01', '../1.0.0', 'v1.0.0', '1.0'])
    assert.equal(validVersion(v), false);
  const root = fixture(t);
  assert.equal(releaseMetadata(root).tag, 'v0.1.0-alpha.1');
  writeFileSync(
    join(root, 'package-lock.json'),
    JSON.stringify({ version: '0.1.0' }),
  );
  assert.throws(() => releaseMetadata(root), /versions differ/);
});
test('CI 门禁拒绝其他 commit、仿冒来源、旧绿灯后的失败和未完成检查', () => {
  checkCI(sha, checks());
  assert.throws(() =>
    checkCI(
      sha,
      checks().map((r) => ({ ...r, head_sha: head })),
    ),
  );
  assert.throws(() =>
    checkCI(
      sha,
      checks().map((r) => ({ ...r, app: { slug: 'other' } })),
    ),
  );
  assert.throws(() =>
    checkCI(sha, [
      ...checks(),
      { ...checks()[0], id: 99, conclusion: 'failure' },
    ]),
  );
  assert.throws(() =>
    checkCI(
      sha,
      checks().map((r) => ({ ...r, status: 'in_progress' })),
    ),
  );
});
test('review 门禁拒绝自批、过期批准、dismissed 和未解决的 changes requested', () => {
  assert.equal(checkReview(pr, [approved]), 'reviewer');
  assert.equal(
    checkReview(pr, [approved, { ...approved, id: 2, state: 'COMMENTED' }]),
    'reviewer',
  );
  assert.throws(() =>
    checkReview(pr, [{ ...approved, user: { login: 'author', type: 'User' } }]),
  );
  assert.throws(() =>
    checkReview(pr, [{ ...approved, user: { login: 'AUTHOR', type: 'User' } }]),
  );
  assert.throws(() => checkReview(pr, [{ ...approved, commit_id: sha }]));
  assert.throws(() =>
    checkReview(pr, [approved, { ...approved, id: 2, state: 'DISMISSED' }]),
  );
  assert.throws(() =>
    checkReview(pr, [
      approved,
      {
        ...approved,
        id: 2,
        state: 'CHANGES_REQUESTED',
        user: { login: 'other', type: 'User' },
      },
    ]),
  );
});
test('发布核验要求 main 归属、合并 PR 与精确 review 证据，缺证据关闭门禁', async () => {
  const request = async (path: string) =>
    path.startsWith('/compare/')
      ? { merge_base_commit: { sha } }
      : path.includes('check-runs')
        ? { check_runs: checks() }
        : path.includes('/commits/')
          ? [pr]
          : path.includes('/reviews')
            ? [approved]
            : pr;
  const result = await verifyHosting(sha, request);
  assert.equal(result.pr, 1);
  assert.equal(result.reviewer, 'reviewer');
  await assert.rejects(
    () =>
      verifyHosting(sha, async (path) =>
        path.startsWith('/compare/')
          ? { merge_base_commit: { sha: head } }
          : request(path),
      ),
    /not on main/,
  );
  await assert.rejects(
    () =>
      verifyHosting(sha, async (path) =>
        path.includes('/commits/') && path.includes('/pulls')
          ? []
          : request(path),
      ),
    /no associated/,
  );
  await assert.rejects(
    () =>
      verifyHosting(sha, async (path) =>
        path.includes('/reviews') ? [] : request(path),
      ),
    /No independent/,
  );
});
test('review 翻页后的撤销不能被第一页批准掩盖', async () => {
  const first = [
    approved,
    ...Array.from({ length: 99 }, (_, i) => ({
      ...approved,
      id: i + 2,
      state: 'COMMENTED',
    })),
  ];
  const request = async (path: string) =>
    path.startsWith('/compare/')
      ? { merge_base_commit: { sha } }
      : path.includes('check-runs')
        ? { check_runs: checks() }
        : path.includes('/commits/')
          ? [pr]
          : path.includes('/reviews')
            ? path.includes('page=2')
              ? [{ ...approved, id: 200, state: 'DISMISSED' }]
              : first
            : pr;
  await assert.rejects(() => verifyHosting(sha, request), /No independent/);
});
test('只读 tag 核验拒绝轻量 tag、错误 SHA 与脏工作区', (t) => {
  const root = fixture(t),
    tag = 'v0.1.0-alpha.1';
  const git = (args: string[]) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  git(['init']);
  git(['add', '.']);
  git([
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-m',
    'fixture',
  ]);
  git(['tag', tag]);
  assert.throws(() => verifyLocalTag(root, tag), /annotated/);
  git(['tag', '-d', tag]);
  git([
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'tag',
    '-a',
    tag,
    '-m',
    'candidate',
  ]);
  assert.ok(verifyLocalTag(root, tag).commit);
  assert.throws(() => verifyLocalTag(root, 'v0.1.0'), /version differ/);
  writeFileSync(join(root, 'new.txt'), 'new');
  assert.throws(() => verifyLocalTag(root, tag), /clean/);
  git(['add', 'new.txt']);
  git([
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-m',
    'later',
  ]);
  assert.throws(() => verifyLocalTag(root, tag), /checked-out commit/);
});
