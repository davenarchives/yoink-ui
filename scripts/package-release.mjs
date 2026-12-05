import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const extDir = resolve(rootDir, 'packages/chrome-extension');
const releaseDir = resolve(rootDir, 'release');
const stageDir = resolve(releaseDir, 'yoinkui-chrome-extension');
const zipPath = resolve(releaseDir, 'yoinkui-chrome-extension-v1.0.0.zip');

if (!existsSync(resolve(extDir, 'dist/popup.js'))) {
  console.error('Chrome extension dist/ not found. Run `npm run build` first.');
  process.exit(1);
}

rmSync(stageDir, { recursive: true, force: true });
rmSync(zipPath, { force: true });
mkdirSync(stageDir, { recursive: true });

cpSync(resolve(extDir, 'manifest.json'), resolve(stageDir, 'manifest.json'));
cpSync(resolve(extDir, 'dist'), resolve(stageDir, 'dist'), { recursive: true });
cpSync(resolve(extDir, 'icons'), resolve(stageDir, 'icons'), { recursive: true });

if (process.platform === 'win32') {
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      `Compress-Archive -Path '${stageDir}\\*' -DestinationPath '${zipPath}' -Force`,
    ],
    { stdio: 'inherit' }
  );
} else {
  execFileSync('zip', ['-r', zipPath, '.'], { cwd: stageDir, stdio: 'inherit' });
}

rmSync(stageDir, { recursive: true, force: true });
console.log(`\n  Packaged: ${zipPath}\n`);
