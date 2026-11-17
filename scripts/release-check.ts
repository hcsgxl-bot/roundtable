import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function validVersion(value: string) {
  const number = '(?:0|[1-9][0-9]*)',
    pre = '(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)';
  return new RegExp(
    `^${number}\\.${number}\\.${number}(?:-${pre}(?:\\.${pre})*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$`,
  ).test(value);
}
export function releaseMetadata(root = process.cwd()) {
  const json = (name: string) =>
    JSON.parse(readFileSync(resolve(root, name), 'utf8'));
  const pkg = json('package.json'),
    lock = json('package-lock.json'),
    version = pkg.version;
  if (typeof version !== 'string' || !validVersion(version))
    throw Error('Invalid release version');
  if (lock.version !== version || lock.packages?.['']?.version !== version)
    throw Error('Package and lockfile versions differ');
  const spec = `docs/specs/${version}.md`;
  if (
    !readFileSync(resolve(root, spec), 'utf8')
      .replaceAll('\r\n', '\n')
      .startsWith(`# Spec: ${version}\n`)
  )
    throw Error('Version spec is missing or mismatched');
  if (
    !readFileSync(resolve(root, 'CHANGELOG.md'), 'utf8').includes(
      `## ${version} — `,
    )
  )
    throw Error('Version changelog entry is missing');
  return { version, tag: `v${version}`, spec };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  console.log(
    JSON.stringify(
      { ...releaseMetadata(), hostingGatesVerified: false },
      null,
      2,
    ),
  );
}
