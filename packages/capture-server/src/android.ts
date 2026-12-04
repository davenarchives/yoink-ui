import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import type {
  AndroidCaptureRequest,
  AndroidDevice,
  DesignDocument,
  DesignNode,
  RGBA,
} from '@ui-figma/schema';
import { rgbaToHex } from '@ui-figma/schema';
import { extractPageDesign } from './extractor.js';
import { collectStats, extractAppLogo, extractStyleGuide, hydrateImages } from './browser.js';
import { preScrollAndResetDesktop } from './desktop.js';

const execFileAsync = promisify(execFile);

let cachedAdbPath: string | null = null;

export function resolveAdbPath(): string {
  if (cachedAdbPath && existsSync(cachedAdbPath)) return cachedAdbPath;

  if (process.env.ADB_PATH && existsSync(process.env.ADB_PATH)) {
    cachedAdbPath = process.env.ADB_PATH;
    return cachedAdbPath;
  }

  if (process.platform === 'win32') {
    const candidates = [
      join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk', 'platform-tools', 'adb.exe'),
      'C:\\Android\\Sdk\\platform-tools\\adb.exe',
      'C:\\platform-tools\\adb.exe',
    ];
    for (const c of candidates) {
      if (c && existsSync(c)) {
        cachedAdbPath = c;
        return c;
      }
    }
  } else {
    const candidates = [
      join(process.env.HOME || '', 'Library', 'Android', 'sdk', 'platform-tools', 'adb'),
      join(process.env.HOME || '', 'Android', 'Sdk', 'platform-tools', 'adb'),
    ];
    for (const c of candidates) {
      if (c && existsSync(c)) {
        cachedAdbPath = c;
        return c;
      }
    }
  }

  return 'adb';
}

async function runAdbText(args: string[], timeoutMs = 10_000): Promise<string> {
  const adb = resolveAdbPath();
  const { stdout } = await execFileAsync(adb, args, {
    timeout: timeoutMs,
    maxBuffer: 25 * 1024 * 1024,
    encoding: 'utf8',
  });
  return stdout;
}

async function runAdbBuffer(args: string[], timeoutMs = 12_000): Promise<Buffer> {
  const adb = resolveAdbPath();
  const { stdout } = await execFileAsync(adb, args, {
    timeout: timeoutMs,
    maxBuffer: 30 * 1024 * 1024,
    encoding: 'buffer',
  });
  return stdout;
}

async function findWebviewSockets(serial: string): Promise<string[]> {
  try {
    const unixOut = await runAdbText(['-s', serial, 'shell', 'cat', '/proc/net/unix'], 4000);
    const matches = unixOut.match(/@(webview_devtools_remote_\d+|chrome_devtools_remote)/g) ?? [];
    return Array.from(new Set(matches.map((m) => m.slice(1))));
  } catch {
    return [];
  }
}

export async function listAndroidDevices(): Promise<AndroidDevice[]> {
  const out = await runAdbText(['devices', '-l']);
  const lines = out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('List of devices') && !l.startsWith('* '));

  const devices: AndroidDevice[] = [];
  for (const line of lines) {
    const parts = line.split(/\s+/);
    const serial = parts[0];
    const state = parts[1] || 'unknown';
    if (!serial) continue;
    const modelMatch = line.match(/model:([^\s]+)/);
    const model = modelMatch ? modelMatch[1].replace(/_/g, ' ') : serial;
    const webviewSockets = state === 'device' ? await findWebviewSockets(serial) : [];
    devices.push({ serial, state, model, webviewSockets });
  }
  return devices;
}

// ── Mode 1: Android WebView / Capacitor / Tauri Mobile CDP Capture ──────

async function captureAndroidWebview(
  serial: string,
  socketName: string,
  screenName?: string
): Promise<DesignDocument> {
  const start = Date.now();
  const LOCAL_PORT = 9223;

  await runAdbText(['-s', serial, 'forward', `tcp:${LOCAL_PORT}`, `localabstract:${socketName}`]);
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${LOCAL_PORT}`);

  try {
    const allPages = browser.contexts().flatMap((c) => c.pages());
    const validPages = allPages.filter((p) => {
      const u = p.url();
      return u && u !== 'about:blank' && !u.startsWith('devtools://');
    });
    if (validPages.length === 0) {
      throw new Error(`No inspectable WebView page found on socket "${socketName}".`);
    }

    const page = validPages[0];
    await preScrollAndResetDesktop(page).catch(() => {});

    const dims = await page.evaluate(() => {
      const w = globalThis as unknown as { __name?: (target: unknown) => unknown };
      if (!w.__name) w.__name = (target: unknown) => target;
      return {
        width: Math.max(320, window.innerWidth || 390),
        height: Math.max(500, window.innerHeight || 844),
        title: document.title || 'Mobile App',
      };
    });

    const root = await page.evaluate(extractPageDesign, {
      maxNodes: 2000,
      includeAutoLayout: true,
      viewportWidth: dims.width,
      viewportHeight: dims.height,
      fullPage: true,
    });

    const pageUrl = page.url();
    await hydrateImages(root, page.context(), page, pageUrl);
    const logo = await extractAppLogo(page, page.context(), pageUrl);

    let previewScreenshot: string | undefined;
    let rawPreviewB64: string | undefined;
    try {
      const buf = await page.screenshot({ type: 'jpeg', quality: 78, fullPage: false });
      rawPreviewB64 = buf.toString('base64');
      previewScreenshot = `data:image/jpeg;base64,${rawPreviewB64}`;
    } catch {
      // Non-fatal
    }

    const title = screenName?.trim() || dims.title;
    const durationMs = Date.now() - start;
    const styleGuide = extractStyleGuide(title, pageUrl, [root], {
      ...logo,
      previewScreenshot: rawPreviewB64,
    });

    return {
      id: `cap_${crypto.randomBytes(4).toString('hex')}`,
      url: pageUrl,
      path: screenName?.trim() || 'Mobile',
      title,
      capturedAt: new Date().toISOString(),
      viewport: { width: dims.width, height: dims.height, preset: 'mobile' },
      root,
      stats: collectStats(root, durationMs),
      styleGuide,
      previewScreenshot,
    };
  } finally {
    await browser.close().catch(() => {});
    await runAdbText(['-s', serial, 'forward', '--remove', `tcp:${LOCAL_PORT}`]).catch(() => {});
  }
}

// ── Mode 2: Native Android UIAutomator XML + Screenshot Sampling ────────

interface UiNodeXml {
  className: string;
  resourceId: string;
  text: string;
  contentDesc: string;
  packageName: string;
  clickable: boolean;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  children: UiNodeXml[];
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)));
}

function parseUiAutomatorXml(xml: string): UiNodeXml[] {
  const roots: UiNodeXml[] = [];
  const stack: UiNodeXml[] = [];
  const tagRegex = /<(\/?)node\b([^>]*?)(\/?)>/g;

  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(xml)) !== null) {
    const isClosing = match[1] === '/';
    const attrStr = match[2];
    const isSelfClosing = match[3] === '/';

    if (isClosing) {
      stack.pop();
      continue;
    }

    const attrs: Record<string, string> = {};
    const attrRegex = /([\w-]+)="([^"]*)"/g;
    let aMatch: RegExpExecArray | null;
    while ((aMatch = attrRegex.exec(attrStr)) !== null) {
      attrs[aMatch[1]] = decodeXmlEntities(aMatch[2]);
    }

    const bMatch = (attrs.bounds || '').match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
    const x1 = bMatch ? Number(bMatch[1]) : 0;
    const y1 = bMatch ? Number(bMatch[2]) : 0;
    const x2 = bMatch ? Number(bMatch[3]) : 0;
    const y2 = bMatch ? Number(bMatch[4]) : 0;

    const node: UiNodeXml = {
      className: attrs.class || 'android.view.View',
      resourceId: attrs['resource-id'] || '',
      text: (attrs.text || '').trim(),
      contentDesc: (attrs['content-desc'] || '').trim(),
      packageName: attrs.package || '',
      clickable: attrs.clickable === 'true',
      x1,
      y1,
      x2,
      y2,
      children: [],
    };

    if (stack.length === 0) {
      roots.push(node);
    } else {
      stack[stack.length - 1].children.push(node);
    }

    if (!isSelfClosing) {
      stack.push(node);
    }
  }

  return roots;
}

/**
 * Crops out Android system bars from 1 or more sequential `screencap -p` frames,
 * detects sticky headers / bottom tab bars, aligns pixel overlaps between frames,
 * stitches them into one seamless full-length mobile image, and extracts a 5-color palette.
 */
async function stitchAndCropAndroidFrames(
  framePngs: Buffer[],
  cropTopPx: number,
  cropBottomPx: number
): Promise<{
  stitchedBase64: string;
  previewBase64: string;
  stitchedW: number;
  stitchedH: number;
  rootBg: RGBA;
  palette: Array<{ hex: string; rgba: RGBA; count: number }>;
}> {
  const dataUrls = framePngs.map((b) => `data:image/png;base64,${b.toString('base64')}`);
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });

  try {
    const page = await browser.newPage();
    await page.evaluate(() => {
      const w = globalThis as unknown as { __name?: (target: unknown) => unknown };
      if (!w.__name) w.__name = (target: unknown) => target;
    });

    const result = await page.evaluate(
      async ({
        urls,
        topPx,
        bottomPx,
      }: {
        urls: string[];
        topPx: number;
        bottomPx: number;
      }) => {
        const bitmaps: ImageBitmap[] = [];
        for (const u of urls) {
          const r = await fetch(u);
          bitmaps.push(await createImageBitmap(await r.blob()));
        }

        const rawW = bitmaps[0].width;
        const rawH = bitmaps[0].height;
        const safeTop = Math.max(0, Math.min(Math.round(topPx), Math.floor(rawH * 0.15)));
        const safeBottom = Math.max(0, Math.min(Math.round(bottomPx), Math.floor(rawH * 0.15)));
        const frameW = rawW;
        const frameH = Math.max(100, rawH - safeTop - safeBottom);

        // Render each cropped frame onto its own canvas + get pixel arrays
        const frames = bitmaps.map((bm) => {
          const c = document.createElement('canvas');
          c.width = frameW;
          c.height = frameH;
          const ctx = c.getContext('2d', { willReadFrequently: true })!;
          ctx.drawImage(bm, 0, safeTop, frameW, frameH, 0, 0, frameW, frameH);
          return { canvas: c, data: ctx.getImageData(0, 0, frameW, frameH).data };
        });

        // Helper: average RGB difference between row yA in frame A and row yB in frame B
        const rowDiff = (a: Uint8ClampedArray, yA: number, b: Uint8ClampedArray, yB: number) => {
          let sum = 0;
          let count = 0;
          const stepX = Math.max(4, Math.floor(frameW / 60));
          const offA = yA * frameW * 4;
          const offB = yB * frameW * 4;
          for (let x = Math.floor(frameW * 0.08); x < frameW * 0.92; x += stepX) {
            const idx = x * 4;
            sum +=
              Math.abs(a[offA + idx] - b[offB + idx]) +
              Math.abs(a[offA + idx + 1] - b[offB + idx + 1]) +
              Math.abs(a[offA + idx + 2] - b[offB + idx + 2]);
            count++;
          }
          return count > 0 ? sum / (count * 3) : 255;
        };

        // Detect sticky top header & sticky bottom tab bar (identical rows between frame 0 and frame 1)
        let stickyTop = 0;
        let stickyBottom = 0;
        if (frames.length >= 2) {
          const f0 = frames[0].data;
          const f1 = frames[1].data;
          const maxStickyTop = Math.floor(frameH * 0.16);
          for (let y = 0; y < maxStickyTop; y++) {
            if (rowDiff(f0, y, f1, y) < 3.5) stickyTop = y + 1;
            else break;
          }
          const maxStickyBottom = Math.floor(frameH * 0.18);
          for (let i = 0; i < maxStickyBottom; i++) {
            const y = frameH - 1 - i;
            if (rowDiff(f0, y, f1, y) < 3.5) stickyBottom = i + 1;
            else break;
          }
        }

        const scrollStart = stickyTop;
        const scrollEnd = frameH - stickyBottom;
        const scrollH = Math.max(40, scrollEnd - scrollStart);

        // Compute pixel deltaY for each subsequent frame by matching a 48px signature band
        const appends: Array<{ frameIdx: number; srcY: number; height: number }> = [];
        const BAND_H = Math.min(64, Math.floor(scrollH * 0.18));

        for (let i = 1; i < frames.length; i++) {
          const prev = frames[i - 1].data;
          const curr = frames[i].data;

          // Check if frame is practically identical to previous (already at bottom of page)
          let sameSum = 0;
          let sameCount = 0;
          for (let y = scrollStart + 20; y < scrollEnd - 20; y += 24) {
            sameSum += rowDiff(prev, y, curr, y);
            sameCount++;
          }
          if (sameCount > 0 && sameSum / sameCount < 2.2) {
            break;
          }

          // Match the bottom signature band of `prev` scrollable area against `curr`
          const prevBandTop = scrollEnd - BAND_H - 12;
          let bestY = -1;
          let bestScore = Infinity;

          // Coarse search (step 4px), then fine search (+/- 6px)
          for (let y = scrollStart; y <= prevBandTop - 20; y += 4) {
            let s = 0;
            for (let dy = 0; dy < BAND_H; dy += 8) {
              s += rowDiff(prev, prevBandTop + dy, curr, y + dy);
            }
            const avg = s / Math.ceil(BAND_H / 8);
            if (avg < bestScore) {
              bestScore = avg;
              bestY = y;
            }
          }

          if (bestY >= 0) {
            let refinedY = bestY;
            let refinedScore = bestScore;
            for (let y = Math.max(scrollStart, bestY - 6); y <= Math.min(prevBandTop - 10, bestY + 6); y++) {
              let s = 0;
              for (let dy = 0; dy < BAND_H; dy += 4) {
                s += rowDiff(prev, prevBandTop + dy, curr, y + dy);
              }
              const avg = s / Math.ceil(BAND_H / 4);
              if (avg < refinedScore) {
                refinedScore = avg;
                refinedY = y;
              }
            }

            const newStartInCurr = refinedY + BAND_H + 12;
            const newHeight = scrollEnd - newStartInCurr;
            if (refinedScore < 22 && newHeight > 24) {
              appends.push({ frameIdx: i, srcY: newStartInCurr, height: newHeight });
            } else {
              break;
            }
          }
        }

        const totalExtraH = appends.reduce((sum, a) => sum + a.height, 0);
        const totalH = Math.min(frameH + totalExtraH, 14000);

        // Downscale if needed so Figma createImage() never hits its 4096px dimension limit
        const maxFigmaDim = 3800;
        const outScale = Math.min(1, maxFigmaDim / Math.max(frameW, totalH));
        const outW = Math.max(1, Math.round(frameW * outScale));
        const outH = Math.max(1, Math.round(totalH * outScale));

        const outCanvas = document.createElement('canvas');
        outCanvas.width = outW;
        outCanvas.height = outH;
        const outCtx = outCanvas.getContext('2d', { willReadFrequently: true })!;

        // 1. Draw Frame 0 up to scrollEnd
        outCtx.drawImage(
          frames[0].canvas,
          0,
          0,
          frameW,
          scrollEnd,
          0,
          0,
          outW,
          Math.round(scrollEnd * outScale)
        );

        // 2. Draw each newly scrolled non-overlapping slice
        let destY = scrollEnd;
        for (const a of appends) {
          if (destY + a.height + stickyBottom > totalH) break;
          outCtx.drawImage(
            frames[a.frameIdx].canvas,
            0,
            a.srcY,
            frameW,
            a.height,
            0,
            Math.round(destY * outScale),
            outW,
            Math.round(a.height * outScale)
          );
          destY += a.height;
        }

        // 3. Draw sticky bottom tab bar ONCE at the very bottom
        if (stickyBottom > 0) {
          outCtx.drawImage(
            frames[0].canvas,
            0,
            scrollEnd,
            frameW,
            stickyBottom,
            0,
            Math.round(destY * outScale),
            outW,
            Math.round(stickyBottom * outScale)
          );
        }

        // Sample dominant surface color & 5-color palette from the first frame
        const f0Data = frames[0].data;
        const rootIdx = (Math.min(12, frameH - 1) * frameW + Math.floor(frameW * 0.5)) * 4;
        const rootBg: RGBA = {
          r: f0Data[rootIdx] / 255,
          g: f0Data[rootIdx + 1] / 255,
          b: f0Data[rootIdx + 2] / 255,
          a: 1,
        };

        const buckets = new Map<string, { r: number; g: number; b: number; count: number }>();
        const step = Math.max(8, Math.floor(frameW / 40));
        for (let y = 10; y < frameH - 10; y += step) {
          for (let x = 10; x < frameW - 10; x += step) {
            const idx = (y * frameW + x) * 4;
            const qr = Math.round(f0Data[idx] / 24) * 24;
            const qg = Math.round(f0Data[idx + 1] / 24) * 24;
            const qb = Math.round(f0Data[idx + 2] / 24) * 24;
            const key = `${qr},${qg},${qb}`;
            const cur = buckets.get(key);
            if (cur) cur.count++;
            else buckets.set(key, { r: qr / 255, g: qg / 255, b: qb / 255, count: 1 });
          }
        }
        const sortedBuckets = Array.from(buckets.values()).sort((a, b) => b.count - a.count);
        const pickedColors: Array<{ rgba: RGBA; count: number }> = [];
        for (const b of sortedBuckets) {
          if (pickedColors.length >= 5) break;
          const distOk = pickedColors.every(
            (p) =>
              Math.sqrt((p.rgba.r - b.r) ** 2 + (p.rgba.g - b.g) ** 2 + (p.rgba.b - b.b) ** 2) >=
              0.18
          );
          if (distOk) {
            pickedColors.push({ rgba: { r: Math.min(1, b.r), g: Math.min(1, b.g), b: Math.min(1, b.b), a: 1 }, count: b.count });
          }
        }

        const stitchedUrl = outCanvas.toDataURL('image/png');
        const previewUrl = frames[0].canvas.toDataURL('image/jpeg', 0.82);

        return {
          stitchedBase64: stitchedUrl.slice(stitchedUrl.indexOf(',') + 1),
          previewBase64: previewUrl.slice(previewUrl.indexOf(',') + 1),
          stitchedW: frameW,
          stitchedH: Math.round(destY + stickyBottom),
          rootBg,
          pickedColors,
        };
      },
      {
        urls: dataUrls,
        topPx: cropTopPx,
        bottomPx: cropBottomPx,
      }
    );

    return {
      stitchedBase64: result.stitchedBase64,
      previewBase64: result.previewBase64,
      stitchedW: result.stitchedW,
      stitchedH: result.stitchedH,
      rootBg: result.rootBg,
      palette: result.pickedColors.map((c) => ({
        hex: rgbaToHex(c.rgba),
        rgba: c.rgba,
        count: c.count,
      })),
    };
  } finally {
    await browser.close();
  }
}

/**
 * Detects Android system status bar height (top) and navigation bar height (bottom)
 * from UIAutomator XML and `adb shell dumpsys window`, so they can be cleanly cropped out.
 */
async function detectAndroidSystemBarInsets(
  serial: string,
  xmlRoots: UiNodeXml[],
  devH: number
): Promise<{ top: number; bottom: number }> {
  let top = 0;
  let bottom = 0;

  function scanXml(nodes: UiNodeXml[]) {
    for (const n of nodes) {
      const rid = n.resourceId.toLowerCase();
      if (rid.includes('statusbarbackground') && n.y1 === 0 && n.y2 > 0 && n.y2 < devH * 0.12) {
        top = Math.max(top, n.y2);
      }
      if (
        rid.includes('navigationbarbackground') &&
        n.y2 >= devH - 4 &&
        n.y1 > devH * 0.85
      ) {
        bottom = Math.max(bottom, devH - n.y1);
      }
      scanXml(n.children);
    }
  }
  scanXml(xmlRoots);

  if (top === 0 || bottom === 0) {
    try {
      const dump = await runAdbText(['-s', serial, 'shell', 'dumpsys', 'window', 'displays'], 4000);
      // Match `mStable=(0,108)-(1080,2268)` or `InsetsSource type=statusBars frame=[0,0][1080,108]`
      const statusMatch = dump.match(/statusBars[^\n]*frame=\[\d+,0\]\[\d+,(\d+)\]/i);
      if (top === 0 && statusMatch) top = Number(statusMatch[1]) || 0;

      const navMatch = dump.match(/navigationBars[^\n]*frame=\[\d+,(\d+)\]\[\d+,(\d+)\]/i);
      if (bottom === 0 && navMatch) {
        const h = Number(navMatch[2]) - Number(navMatch[1]);
        if (h > 0 && h < devH * 0.15) bottom = h;
      }

      const stableMatch = dump.match(/mStable=\(\d+,(\d+)\)-\(\d+,(\d+)\)/);
      if (stableMatch) {
        if (top === 0) top = Number(stableMatch[1]) || 0;
        if (bottom === 0) bottom = Math.max(0, devH - Number(stableMatch[2]));
      }
    } catch {
      // Fallback below
    }
  }

  // Conservative safe defaults if OEM ROM hides inset values (~3.6% top status bar, ~5% bottom 3-button nav)
  if (top === 0) top = Math.round(devH * 0.038);
  if (bottom === 0) bottom = Math.round(devH * 0.052);

  return { top, bottom };
}

async function captureAndroidNative(
  serial: string,
  screenName?: string,
  targetWidth = 390,
  fullScroll = true,
  maxScrolls = 5
): Promise<DesignDocument> {
  const start = Date.now();

  // 1. Capture initial screen PNG via ADB
  const firstPng = await runAdbBuffer(['-s', serial, 'exec-out', 'screencap', '-p']);
  if (firstPng.byteLength < 100) {
    throw new Error('Failed to capture Android screen via adb screencap.');
  }

  // Read PNG width & height from PNG IHDR header (bytes 16..24)
  const devW = firstPng.readUInt32BE(16) || 1080;
  const devH = firstPng.readUInt32BE(20) || 2400;

  // 2. Dump UIAutomator XML to detect active package name and exact system bar insets
  let xmlRoots: UiNodeXml[] = [];
  let detectedPkg = '';
  try {
    await runAdbText(['-s', serial, 'shell', 'uiautomator', 'dump', '/sdcard/uifigma_dump.xml']);
    const xml = await runAdbText(['-s', serial, 'exec-out', 'cat', '/sdcard/uifigma_dump.xml']);
    xmlRoots = parseUiAutomatorXml(xml);
    const findPkg = (nodes: UiNodeXml[]) => {
      for (const n of nodes) {
        if (!detectedPkg && n.packageName && n.packageName !== 'com.android.systemui') {
          detectedPkg = n.packageName;
          return;
        }
        findPkg(n.children);
      }
    };
    findPkg(xmlRoots);
  } catch {
    // Non-fatal: continue with screenshot crop
  }

  // 3. Auto-scroll via ADB swipe to capture full scrollable screen
  const frames: Buffer[] = [firstPng];
  if (fullScroll) {
    const cx = Math.round(devW * 0.5);
    const yStart = Math.round(devH * 0.72);
    const yEnd = Math.round(devH * 0.28);
    const scrollLimit = Math.min(8, Math.max(1, maxScrolls));

    for (let i = 0; i < scrollLimit; i++) {
      await runAdbText([
        '-s',
        serial,
        'shell',
        'input',
        'swipe',
        String(cx),
        String(yStart),
        String(cx),
        String(yEnd),
        '420',
      ]).catch(() => {});
      await new Promise((r) => setTimeout(r, 650));

      const nextPng = await runAdbBuffer(['-s', serial, 'exec-out', 'screencap', '-p']).catch(
        () => null
      );
      if (!nextPng || nextPng.byteLength < 100) break;
      // Exact buffer equality means we already hit the bottom
      if (nextPng.equals(frames[frames.length - 1])) break;
      frames.push(nextPng);
    }
  }

  // 4. Crop out Android native status bar + nav bar, align overlaps, and stitch seamlessly
  const insets = await detectAndroidSystemBarInsets(serial, xmlRoots, devH);
  const { stitchedBase64, previewBase64, stitchedW, stitchedH, rootBg, palette } =
    await stitchAndCropAndroidFrames(frames, insets.top, insets.bottom);

  const scale = targetWidth / stitchedW;
  const logicalW = Math.round(stitchedW * scale);
  const logicalH = Math.round(stitchedH * scale);

  const appTitle =
    screenName?.trim() ||
    (detectedPkg ? detectedPkg.split('.').pop() || detectedPkg : 'Android App');

  const root: DesignNode = {
    id: 'root',
    name: appTitle,
    tag: 'android-screen',
    type: 'FRAME',
    x: 0,
    y: 0,
    absX: 0,
    absY: 0,
    width: logicalW,
    height: logicalH,
    opacity: 1,
    clipsContent: true,
    fills: [
      { type: 'SOLID', color: rootBg },
      { type: 'IMAGE', imageBase64: stitchedBase64, scaleMode: 'FILL' },
    ],
    strokes: [],
    cornerRadius: [24, 24, 24, 24],
    effects: [],
    children: [],
  };

  const durationMs = Date.now() - start;
  const styleGuide = {
    siteName: appTitle,
    url: `android://${detectedPkg || serial}`,
    colors: palette.length > 0 ? palette : [{ hex: rgbaToHex(rootBg), rgba: rootBg, count: 1 }],
    fonts: [{ family: 'Inter', weights: [400, 600, 700], count: 1 }],
    previewScreenshot: previewBase64,
  };

  return {
    id: `cap_${crypto.randomBytes(4).toString('hex')}`,
    url: `android://${detectedPkg || serial}`,
    path: screenName?.trim() || 'Mobile',
    title: appTitle,
    capturedAt: new Date().toISOString(),
    viewport: { width: logicalW, height: logicalH, preset: 'mobile' },
    root,
    stats: collectStats(root, durationMs),
    styleGuide,
    previewScreenshot: `data:image/jpeg;base64,${previewBase64}`,
  };
}

export async function captureAndroidApp(req: AndroidCaptureRequest): Promise<DesignDocument> {
  const devices = await listAndroidDevices();
  const readyDevices = devices.filter((d) => d.state === 'device');
  if (readyDevices.length === 0) {
    throw new Error(
      'No authorized Android device or emulator found. Plug in your phone with USB Debugging enabled (or start an Android Emulator).'
    );
  }

  const device =
    (req.serial ? readyDevices.find((d) => d.serial === req.serial) : undefined) ?? readyDevices[0];

  const mode = req.mode ?? 'auto';
  const socket = req.webviewSocket || device.webviewSockets[0];

  if (mode === 'webview') {
    if (!socket) {
      throw new Error(
        `No debuggable WebView socket found on ${device.model}. Switch Capture Engine to "Auto" or "Native Android UIAutomator".`
      );
    }
    return captureAndroidWebview(device.serial, socket, req.screenName);
  }

  if (mode === 'auto' && socket) {
    try {
      return await captureAndroidWebview(device.serial, socket, req.screenName);
    } catch (err) {
      console.warn(
        '[android] WebView CDP failed, falling back to Native UIAutomator:',
        err instanceof Error ? err.message : err
      );
    }
  }

  return captureAndroidNative(
    device.serial,
    req.screenName,
    req.targetWidth ?? 390,
    req.fullScroll ?? true,
    req.maxScrolls ?? 5
  );
}
