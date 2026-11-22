import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const frontendPackages = [
  'react',
  'react-dom',
  'scheduler',
  'qrcode-generator',
  'markdown-to-jsx',
];
export function frontendLicenses() {
  return frontendPackages
    .map((name) => {
      const pkg = JSON.parse(
        readFileSync(`node_modules/${name}/package.json`, 'utf8'),
      );
      const path =
        name === 'qrcode-generator'
          ? 'third_party/qrcode-generator.LICENSE'
          : `node_modules/${name}/LICENSE`;
      return `${name} ${pkg.version} — ${pkg.license}\n\n${readFileSync(path, 'utf8').trim()}\n`;
    })
    .join('\n----------------------------------------\n\n');
}
export function dependencyLicenseIssues() {
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  const allowed = new Set([
    'MIT',
    'ISC',
    'BSD-2-Clause',
    'BSD-3-Clause',
    'Apache-2.0',
    'BlueOak-1.0.0',
    '0BSD',
    'CC0-1.0',
  ]);
  return Object.entries(lock.packages)
    .filter(([path, pkg]: [string, any]) => path && !allowed.has(pkg.license))
    .map(([path, pkg]: [string, any]) => ({
      path,
      license: pkg.license || 'unspecified',
    }));
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const file = 'third_party/frontend-LICENSES.txt',
    expected = frontendLicenses();
  if (process.argv.includes('--write')) {
    writeFileSync(file, expected);
    console.log('Frontend notices updated.');
  } else {
    const issues = dependencyLicenseIssues();
    if (
      readFileSync(file, 'utf8').replaceAll('\r\n', '\n') !==
      expected.replaceAll('\r\n', '\n')
    )
      issues.push({
        path: file,
        license: 'stale; run npm run licenses:update',
      });
    console.log(
      JSON.stringify(
        { reviewedPackageLicenses: !issues.length, issues },
        null,
        2,
      ),
    );
    if (issues.length) process.exitCode = 1;
  }
}
