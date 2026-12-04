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
 * Uses a short-lived Playwright page canvas to sample exact pixel colors and crop image regions
 * from the Android `screencap -p` PNG so native Android controls get real colors and icons.
 */
async function enrichNativeNodesFromScreenshot(
  root: DesignNode,
  screenshotPng: Buffer,
  scaleFactor: number
): Promise<{ width: number; height: number; rootBg: RGBA }> {
  const b64Png = screenshotPng.toString('base64');
  const flatNodes: Array<{
    id: string;
    type: DesignNode['type'];
    absX: number;
    absY: number;
    width: number;
    height: number;
    hasText: boolean;
    needsCrop: boolean;
  }> = [];

  function collect(n: DesignNode) {
    flatNodes.push({
      id: n.id,
      type: n.type,
      absX: n.absX,
      absY: n.absY,
      width: n.width,
      height: n.height,
      hasText: Boolean(n.text),
      needsCrop: n.type === 'IMAGE',
    });
    for (const c of n.children) collect(c);
  }
  collect(root);

  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage();
    await page.evaluate(() => {
      const w = globalThis as unknown as { __name?: (target: unknown) => unknown };
      if (!w.__name) w.__name = (target: unknown) => target;
    });
    const sampled = await page.evaluate(
      async ({
        dataUrl,
        items,
        scale,
      }: {
        dataUrl: string;
        items: typeof flatNodes;
        scale: number;
      }) => {
        const res = await fetch(dataUrl);
        const blob = await res.blob();
        const bitmap = await createImageBitmap(blob);
        const c = document.createElement('canvas');
        c.width = bitmap.width;
        c.height = bitmap.height;
        const ctx = c.getContext('2d', { willReadFrequently: true })!;
        ctx.drawImage(bitmap, 0, 0);

        const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(v)));
        const getPixel = (px: number, py: number): RGBA => {
          const d = ctx.getImageData(clamp(px, 0, c.width - 1), clamp(py, 0, c.height - 1), 1, 1).data;
          return { r: d[0] / 255, g: d[1] / 255, b: d[2] / 255, a: 1 };
        };

        const rootBg = getPixel(c.width * 0.5, c.height * 0.12);
        const results: Record<
          string,
          { bg?: RGBA; textColor?: RGBA; imageBase64?: string }
        > = {};

        let cropCount = 0;
        for (const it of items) {
          const px = clamp(it.absX / scale, 0, c.width - 1);
          const py = clamp(it.absY / scale, 0, c.height - 1);
          const pw = clamp(it.width / scale, 1, c.width - px);
          const ph = clamp(it.height / scale, 1, c.height - py);

          if (it.needsCrop && cropCount < 60 && pw >= 8 && ph >= 8) {
            cropCount++;
            const maxDim = 600;
            const s = Math.min(1, maxDim / Math.max(pw, ph));
            const cropCanvas = document.createElement('canvas');
            cropCanvas.width = Math.max(1, Math.round(pw * s));
            cropCanvas.height = Math.max(1, Math.round(ph * s));
            const cropCtx = cropCanvas.getContext('2d')!;
            cropCtx.drawImage(c, px, py, pw, ph, 0, 0, cropCanvas.width, cropCanvas.height);
            const out = cropCanvas.toDataURL('image/png');
            const idx = out.indexOf(',');
            results[it.id] = {
              imageBase64: idx !== -1 ? out.slice(idx + 1) : undefined,
            };
          } else if (it.hasText) {
            // Sample edge pixel as background, then find highest-contrast interior pixel for text color
            const edgeBg = getPixel(px + 2, py + 2);
            let bestFg: RGBA = edgeBg.r + edgeBg.g + edgeBg.b > 1.5
              ? { r: 0.08, g: 0.08, b: 0.1, a: 1 }
              : { r: 0.96, g: 0.96, b: 0.98, a: 1 };
            let bestDist = 0;
            const stepX = Math.max(1, Math.floor(pw / 10));
            const stepY = Math.max(1, Math.floor(ph / 6));
            for (let sy = py + 2; sy < py + ph - 2; sy += stepY) {
              for (let sx = px + 2; sx < px + pw - 2; sx += stepX) {
                const p = getPixel(sx, sy);
                const dist =
                  Math.abs(p.r - edgeBg.r) + Math.abs(p.g - edgeBg.g) + Math.abs(p.b - edgeBg.b);
                if (dist > bestDist) {
                  bestDist = dist;
                  bestFg = p;
                }
              }
            }
            results[it.id] = { textColor: bestFg };
          } else if (it.id !== 'root') {
            const cornerBg = getPixel(px + Math.min(6, pw / 4), py + Math.min(6, ph / 4));
            results[it.id] = { bg: cornerBg };
          }
        }

        return { width: bitmap.width, height: bitmap.height, rootBg, results };
      },
      {
        dataUrl: `data:image/png;base64,${b64Png}`,
        items: flatNodes,
        scale: scaleFactor,
      }
    );

    function apply(n: DesignNode, parentBg: RGBA) {
      const r = sampled.results[n.id];
      const currentBg = parentBg;
      if (r?.imageBase64 && n.type === 'IMAGE') {
        n.fills = [{ type: 'IMAGE', imageBase64: r.imageBase64, scaleMode: 'FILL' }];
      } else if (r?.textColor && n.text) {
        n.text.color = r.textColor;
      } else if (r?.bg && n.tag === 'button') {
        n.fills = [{ type: 'SOLID', color: r.bg }];
      }
      for (const c of n.children) apply(c, currentBg);
    }

    // Keep the crisp Android screenshot as the base visual fill on the mobile frame
    // so icons, backgrounds, and non-accessibility visuals are never lost on release APKs.
    root.fills = [
      { type: 'SOLID', color: sampled.rootBg },
      { type: 'IMAGE', imageBase64: b64Png, scaleMode: 'FILL' },
    ];
    apply(root, sampled.rootBg);

    return { width: sampled.width, height: sampled.height, rootBg: sampled.rootBg };
  } finally {
    await browser.close();
  }
}

async function captureAndroidNative(
  serial: string,
  screenName?: string,
  targetWidth = 390
): Promise<DesignDocument> {
  const start = Date.now();

  // 1. Capture live screen PNG via ADB
  const screencapPng = await runAdbBuffer(['-s', serial, 'exec-out', 'screencap', '-p']);
  if (screencapPng.byteLength < 100) {
    throw new Error('Failed to capture Android screen via adb screencap.');
  }

  // Read PNG width & height from PNG IHDR header (bytes 16..24)
  const devW = screencapPng.readUInt32BE(16) || 1080;
  const devH = screencapPng.readUInt32BE(20) || 2400;
  const scale = targetWidth / devW;
  const logicalW = Math.round(devW * scale);
  const logicalH = Math.round(devH * scale);

  // 2. Dump UIAutomator XML hierarchy
  await runAdbText(['-s', serial, 'shell', 'uiautomator', 'dump', '/sdcard/uifigma_dump.xml']);
  const xml = await runAdbText(['-s', serial, 'exec-out', 'cat', '/sdcard/uifigma_dump.xml']);
  const xmlRoots = parseUiAutomatorXml(xml);

  let idCounter = 0;
  const nextId = () => `and_${++idCounter}`;
  let detectedPkg = '';

  function convertXmlNode(u: UiNodeXml, parentAbsX: number, parentAbsY: number): DesignNode | null {
    const rawW = u.x2 - u.x1;
    const rawH = u.y2 - u.y1;
    if (rawW < 4 || rawH < 4) return null;
    if (!detectedPkg && u.packageName && u.packageName !== 'com.android.systemui') {
      detectedPkg = u.packageName;
    }

    const absX = Math.round(u.x1 * scale * 100) / 100;
    const absY = Math.round(u.y1 * scale * 100) / 100;
    const width = Math.max(1, Math.round(rawW * scale * 100) / 100);
    const height = Math.max(1, Math.round(rawH * scale * 100) / 100);
    const relX = Math.round((absX - parentAbsX) * 100) / 100;
    const relY = Math.round((absY - parentAbsY) * 100) / 100;

    const shortClass = u.className.split('.').pop() || 'View';
    const shortId = u.resourceId.includes('/') ? u.resourceId.split('/').pop()! : u.resourceId;
    const friendly = u.text
      ? u.text.slice(0, 28)
      : u.contentDesc
        ? `${shortClass} (${u.contentDesc.slice(0, 22)})`
        : shortId
          ? `${shortClass}#${shortId}`
          : shortClass;

    const children: DesignNode[] = [];
    for (const c of u.children) {
      const built = convertXmlNode(c, absX, absY);
      if (built) children.push(built);
    }

    // Leaf ImageView / ImageButton -> crop directly from screenshot!
    const isImage =
      /ImageView|ImageButton|Image$/i.test(shortClass) && children.length === 0 && !u.text;
    if (isImage) {
      return {
        id: nextId(),
        name: friendly,
        tag: 'img',
        type: 'IMAGE',
        x: relX,
        y: relY,
        absX,
        absY,
        width,
        height,
        opacity: 1,
        clipsContent: true,
        fills: [],
        strokes: [],
        cornerRadius: [Math.min(12, Math.min(width, height) * 0.12), Math.min(12, Math.min(width, height) * 0.12), Math.min(12, Math.min(width, height) * 0.12), Math.min(12, Math.min(width, height) * 0.12)],
        effects: [],
        children: [],
      };
    }

    // Text node (TextView, Button with text, EditText)
    if (u.text && children.length === 0) {
      // Estimate font size conservatively from BOTH height and width so narrow icon labels never clip
      const byHeight = height * 0.42;
      const byWidth = u.text.length > 0 ? (width * 1.55) / Math.max(2, u.text.length) : 14;
      const estFontSize = Math.min(20, Math.max(10, Math.round(Math.min(byHeight, byWidth))));
      const isButton = /Button$/i.test(shortClass) && height >= 30 && width >= 64;
      if (isButton && height >= 28 && width >= 48) {
        // Wrap button text inside a rounded button frame so its background fill is preserved!
        return {
          id: nextId(),
          name: friendly,
          tag: 'button',
          type: 'FRAME',
          x: relX,
          y: relY,
          absX,
          absY,
          width,
          height,
          opacity: 1,
          clipsContent: true,
          fills: [],
          strokes: [],
          cornerRadius: [12, 12, 12, 12],
          effects: [],
          children: [
            {
              id: nextId(),
              name: u.text.slice(0, 28),
              tag: '#text',
              type: 'TEXT',
              x: 8,
              y: Math.max(2, Math.round((height - estFontSize * 1.2) / 2)),
              absX: absX + 8,
              absY: absY + Math.max(2, Math.round((height - estFontSize * 1.2) / 2)),
              width: Math.max(10, width - 16),
              height: Math.max(12, Math.round(estFontSize * 1.3)),
              opacity: 1,
              clipsContent: false,
              fills: [],
              strokes: [],
              cornerRadius: [0, 0, 0, 0],
              effects: [],
              text: {
                characters: u.text,
                fontFamily: 'Roboto',
                fontSize: estFontSize,
                fontWeight: 600,
                fontStyle: 'normal',
                textAlign: 'CENTER',
                color: { r: 1, g: 1, b: 1, a: 1 },
              },
              children: [],
            },
          ],
        };
      }

      return {
        id: nextId(),
        name: friendly,
        tag: '#text',
        type: 'TEXT',
        x: relX,
        y: relY,
        absX,
        absY,
        width,
        height,
        opacity: 1,
        clipsContent: false,
        fills: [],
        strokes: [],
        cornerRadius: [0, 0, 0, 0],
        effects: [],
        text: {
          characters: u.text,
          fontFamily: 'Roboto',
          fontSize: estFontSize,
          fontWeight: estFontSize >= 18 ? 700 : 400,
          fontStyle: 'normal',
          textAlign: 'LEFT',
          color: { r: 0.1, g: 0.1, b: 0.12, a: 1 },
        },
        children: [],
      };
    }

    if (children.length === 0) return null;

    // Flatten redundant single-child containers of identical size
    if (
      children.length === 1 &&
      Math.abs(children[0].width - width) < 2 &&
      Math.abs(children[0].height - height) < 2
    ) {
      const only = children[0];
      return {
        ...only,
        x: Math.round((only.absX - parentAbsX) * 100) / 100,
        y: Math.round((only.absY - parentAbsY) * 100) / 100,
      };
    }

    return {
      id: nextId(),
      name: friendly,
      tag: shortClass.toLowerCase(),
      type: 'FRAME',
      x: relX,
      y: relY,
      absX,
      absY,
      width,
      height,
      opacity: 1,
      clipsContent: true,
      fills: [],
      strokes: [],
      cornerRadius: [0, 0, 0, 0],
      effects: [],
      children,
    };
  }

  const rootChildren: DesignNode[] = [];
  for (const r of xmlRoots) {
    const built = convertXmlNode(r, 0, 0);
    if (built) rootChildren.push(built);
  }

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
    fills: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1, a: 1 } }],
    strokes: [],
    cornerRadius: [0, 0, 0, 0],
    effects: [],
    children: rootChildren,
  };

  await enrichNativeNodesFromScreenshot(root, screencapPng, scale);

  const rawPreviewB64 = screencapPng.toString('base64');
  const durationMs = Date.now() - start;
  const styleGuide = extractStyleGuide(appTitle, `android://${detectedPkg || serial}`, [root], {
    previewScreenshot: rawPreviewB64,
  });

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
    previewScreenshot: `data:image/png;base64,${rawPreviewB64}`,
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

  return captureAndroidNative(device.serial, req.screenName, req.targetWidth ?? 390);
}
