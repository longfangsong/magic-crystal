import { spawn } from 'node:child_process';
import * as esbuild from 'esbuild';

const client = await esbuild.context({
  entryPoints: ['src/client/main.ts'],
  outfile: 'public/bundle.js',
  bundle: true,
  sourcemap: true,
  platform: 'browser',
  format: 'esm',
  target: ['es2022'],
  logLevel: 'info',
});
await client.watch();

const server = spawn('npx', ['tsx', 'watch', 'src/server/index.ts'], { stdio: 'inherit' });

const bye = () => { client.dispose(); server.kill(); process.exit(0); };
process.on('SIGINT', bye);
process.on('SIGTERM', bye);
