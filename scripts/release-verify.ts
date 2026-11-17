import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { releaseMetadata } from './release-check.ts';

export const requiredChecks = [
  'Check (ubuntu-latest)',
  'Check (windows-latest)',
];

export function checkCI(sha: string, runs: any[]) {
  for (const name of requiredChecks) {
    const run = runs
      .filter(
        (r) =>
          r.name === name &&
          r.head_sha === sha &&
          r.app?.slug === 'github-actions',
      )
      .sort((a, b) => b.id - a.id)[0];
    if (!run || run.status !== 'completed' || run.conclusion !== 'success')
      throw Error(`Required CI is not successful for this commit: ${name}`);
  }
}
export function checkReview(pr: any, reviews: any[]) {
  const latest = new Map<string, any>();
  for (const r of reviews) {
    if (
      !['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state) ||
      !r.user?.login
    )
      continue;
    const key = r.user.login.toLowerCase();
    const previous = latest.get(key);
    if (!previous || r.id > previous.id) latest.set(key, r);
  }
  if ([...latest.values()].some((r) => r.state === 'CHANGES_REQUESTED'))
    throw Error('Unresolved changes requested');
  const approval = [...latest.values()].find(
    (r) =>
      r.state === 'APPROVED' &&
      r.commit_id === pr.head.sha &&
      r.user.type === 'User' &&
      r.user.login.toLowerCase() !== pr.user.login.toLowerCase() &&
      ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(r.author_association),
  );
  if (!approval)
    throw Error('No independent maintainer approval for the reviewed head');
  return approval.user.login;
}

type Request = (path: string) => Promise<any>;
async function pages(request: Request, path: string, key?: string) {
  const all: any[] = [];
  for (let page = 1; page <= 10; page++) {
    const result = await request(
      path + (path.includes('?') ? '&' : '?') + `per_page=100&page=${page}`,
    );
    const items = key ? result[key] : result;
    if (!Array.isArray(items)) throw Error('Invalid hosting evidence response');
    all.push(...items);
    if (items.length < 100) return all;
  }
  throw Error(
    'Too much hosting evidence; narrow the release candidate before retrying',
  );
}
export async function verifyHosting(sha: string, request: Request) {
  const comparison = await request(`/compare/${sha}...main`);
  if (comparison.merge_base_commit?.sha !== sha)
    throw Error('Release commit is not on main');
  checkCI(
    sha,
    await pages(request, `/commits/${sha}/check-runs?filter=all`, 'check_runs'),
  );
  const prs = await pages(request, `/commits/${sha}/pulls`);
  const candidates = prs.filter(
    (pr) =>
      pr.merged_at && pr.base?.ref === 'main' && pr.merge_commit_sha === sha,
  );
  if (!candidates.length)
    throw Error('Release commit has no associated merged main PR');
  for (const candidate of candidates) {
    // Re-fetch the PR rather than trusting the smaller commit association response.
    const pr = await request(`/pulls/${candidate.number}`);
    if (!pr.merged_at || pr.base?.ref !== 'main' || pr.merge_commit_sha !== sha)
      continue;
    try {
      const reviewer = checkReview(
        pr,
        await pages(request, `/pulls/${pr.number}/reviews`),
      );
      return { commit: sha, pr: pr.number, reviewer, ci: requiredChecks };
    } catch (error) {
      if (candidates.length === 1) throw error;
    }
  }
  throw Error('No merged PR satisfies the independent review gate');
}

export function verifyLocalTag(root: string, tag: string) {
  const metadata = releaseMetadata(root);
  if (tag !== metadata.tag) throw Error('Tag and package version differ');
  const git = (args: string[]) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  if (git(['status', '--porcelain']))
    throw Error('Release worktree must be clean');
  if (git(['cat-file', '-t', `refs/tags/${tag}`]) !== 'tag')
    throw Error('Release requires an annotated tag');
  const commit = git(['rev-parse', `refs/tags/${tag}^{commit}`]);
  if (commit !== git(['rev-parse', 'HEAD']))
    throw Error('Tag does not identify the checked-out commit');
  return { ...metadata, commit };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    const tagIndex = process.argv.indexOf('--tag'),
      tag =
        tagIndex >= 0 ? process.argv[tagIndex + 1] : process.env.RELEASE_TAG;
    const local = verifyLocalTag(process.cwd(), tag || '');
    const repo = process.env.GITHUB_REPOSITORY,
      token = process.env.GITHUB_TOKEN;
    if (
      !repo ||
      !/^[A-Za-z0-9_-][A-Za-z0-9_.-]*\/[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(
        repo,
      ) ||
      !token
    )
      throw Error(
        'GitHub repository and read token are required; hosting gates were not verified',
      );
    const request: Request = async (path) => {
      const response = await fetch(
        `https://api.github.com/repos/${repo}${path}`,
        {
          headers: {
            authorization: `Bearer ${token}`,
            accept: 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
          },
          redirect: 'error',
          signal: AbortSignal.timeout(15000),
        },
      );
      if (!response.ok)
        throw Error(
          `Could not verify hosting evidence (HTTP ${response.status})`,
        );
      return response.json();
    };
    console.log(
      JSON.stringify(
        {
          ...local,
          ...(await verifyHosting(local.commit, request)),
          hostingGatesVerified: true,
        },
        null,
        2,
      ),
    );
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
