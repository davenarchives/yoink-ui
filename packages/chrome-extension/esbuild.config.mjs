import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = dirname(fileURLToPath(import.meta.url));
const distDir = resolve(__dirname, 'dist');
mkdirSync(distDir, { recursive: true });

await esbuild.build({
  entryPoints: [resolve(__dirname, 'src/popup.ts')],
  bundle: true,
  outfile: resolve(distDir, 'popup.js'),
  target: ['chrome115'],
  format: 'iife',
  logLevel: 'info',
});

await esbuild.build({
  entryPoints: [resolve(__dirname, 'src/content-extractor.ts')],
  bundle: true,
  outfile: resolve(distDir, 'content-extractor.js'),
  target: ['chrome115'],
  format: 'iife',
  logLevel: 'info',
});

copyFileSync(resolve(__dirname, 'src/popup.html'), resolve(distDir, 'popup.html'));
