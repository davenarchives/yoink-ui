import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const releaseDir = resolve(rootDir, 'release');

function zipFolder(stageDir, zipPath) {
  rmSync(zipPath, { force: true });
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
  console.log(`  Packaged: ${zipPath}`);
}

// 1. Package Chrome Extension (.zip)
const extDir = resolve(rootDir, 'packages/chrome-extension');
if (!existsSync(resolve(extDir, 'dist/popup.js'))) {
  console.error('Chrome extension dist/ not found. Run `npm run build` first.');
  process.exit(1);
}
const extStage = resolve(releaseDir, 'yoinkui-chrome-extension');
rmSync(extStage, { recursive: true, force: true });
mkdirSync(extStage, { recursive: true });
cpSync(resolve(extDir, 'manifest.json'), resolve(extStage, 'manifest.json'));
cpSync(resolve(extDir, 'dist'), resolve(extStage, 'dist'), { recursive: true });
cpSync(resolve(extDir, 'icons'), resolve(extStage, 'icons'), { recursive: true });
zipFolder(extStage, resolve(releaseDir, 'yoinkui-chrome-extension-v1.0.0.zip'));

// 2. Package Figma Plugin (.zip) — ready for Figma Desktop "Import from manifest..." with zero Node.js
const figmaDir = resolve(rootDir, 'packages/figma-plugin');
if (!existsSync(resolve(figmaDir, 'dist/code.js'))) {
  console.error('Figma plugin dist/ not found. Run `npm run build` first.');
  process.exit(1);
}
const figmaStage = resolve(releaseDir, 'yoinkui-figma-plugin');
rmSync(figmaStage, { recursive: true, force: true });
mkdirSync(figmaStage, { recursive: true });
cpSync(resolve(figmaDir, 'manifest.json'), resolve(figmaStage, 'manifest.json'));
cpSync(resolve(figmaDir, 'dist'), resolve(figmaStage, 'dist'), { recursive: true });
zipFolder(figmaStage, resolve(releaseDir, 'yoinkui-figma-plugin-v1.0.0.zip'));
