import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = dirname(fileURLToPath(import.meta.url));
const isWatch = process.argv.includes('--watch');

const distDir = resolve(__dirname, 'dist');
mkdirSync(distDir, { recursive: true });

function copyUi() {
  copyFileSync(resolve(__dirname, 'src/ui.html'), resolve(distDir, 'ui.html'));
}

const buildOptions = {
  entryPoints: [resolve(__dirname, 'src/code.ts')],
  bundle: true,
  outfile: resolve(distDir, 'code.js'),
  target: ['es2017'],
  format: 'iife',
  logLevel: 'info',
};

if (isWatch) {
  const ctx = await esbuild.context(buildOptions);
  await ctx.watch();
  copyUi();
  console.log('Watching Figma plugin...');
} else {
  await esbuild.build(buildOptions);
  copyUi();
}
