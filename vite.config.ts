import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';
import { frontendLicenses, frontendPackages } from './scripts/licenses.ts';
export default defineConfig({
  plugins: [
    {
      name: 'distribution-notices',
      generateBundle(_options, bundle) {
        const bundled = new Set<string>();
        for (const item of Object.values(bundle))
          if (item.type === 'chunk')
            for (const id of Object.keys(item.modules)) {
              const match = id
                .replaceAll('\\', '/')
                .match(/\/node_modules\/((?:@[^/]+\/)?[^/]+)/);
              if (match) bundled.add(match[1]);
            }
        for (const name of bundled)
          if (!frontendPackages.includes(name))
            this.error(
              `Review the frontend license notice for ${name} before bundling it.`,
            );
        this.emitFile({
          type: 'asset',
          fileName: 'THIRD_PARTY_LICENSES.txt',
          source: frontendLicenses(),
        });
        this.emitFile({
          type: 'asset',
          fileName: 'LICENSE.txt',
          source: readFileSync('LICENSE', 'utf8'),
        });
        this.emitFile({
          type: 'asset',
          fileName: 'NOTICE.txt',
          source: readFileSync('NOTICE', 'utf8'),
        });
      },
    },
  ],
  root: 'apps/web',
  build: { outDir: '../../dist', emptyOutDir: true },
  server: { port: 5173, proxy: { '/api': 'http://127.0.0.1:4317' } },
});
