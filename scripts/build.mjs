import { build } from 'esbuild';

const shared = { bundle: true, sourcemap: true, logLevel: 'info' };

await Promise.all([
  build({
    ...shared,
    entryPoints: ['src/client/main.ts'],
    outfile: 'public/bundle.js',
    platform: 'browser',
    format: 'esm',
    target: ['es2022'],
    minify: true,
  }),
  build({
    ...shared,
    entryPoints: ['src/server/index.ts'],
    outfile: 'dist/server.js',
    platform: 'node',
    format: 'esm',
    target: ['node20'],
    packages: 'external',
  }),
]);
