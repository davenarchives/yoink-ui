import crypto from 'node:crypto';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import {
  rgbaToHex,
  VIEWPORT_PRESETS,
  type CaptureRequest,
  type CaptureSiteRequest,
  type CaptureStats,
  type CaptureViewport,
  type DesignDocument,
  type DesignNode,
  type DiscoveredRoute,
  type RGBA,
  type SiteDocument,
  type StyleGuide,
} from '@ui-figma/schema';
import { extractPageDesign } from './extractor.js';

let browserInstance: Browser | null = null;

async function getBrowser(): Promise<Browser> {
  if (browserInstance && browserInstance.isConnected()) {
    return browserInstance;
  }
  browserInstance = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });
  return browserInstance;
}

export async function closeBrowser(): Promise<void> {
  if (browserInstance) {
    await browserInstance.close();
    browserInstance = null;
  }
}

function resolveViewport(vp: CaptureRequest['viewport']): CaptureViewport {
  if (!vp) return VIEWPORT_PRESETS.desktop;
  if (typeof vp === 'string') {
    return VIEWPORT_PRESETS[vp] ?? VIEWPORT_PRESETS.desktop;
  }
  return {
    width: Math.min(2560, Math.max(320, Math.round(vp.width || 1440))),
    height: Math.min(2560, Math.max(400, Math.round(vp.height || 900))),
    preset: 'custom',
  };
}

export function collectStats(root: DesignNode, durationMs: number): CaptureStats {
  const stats: CaptureStats = {
    totalNodes: 0,
    frameNodes: 0,
    textNodes: 0,
    imageNodes: 0,
    svgNodes: 0,
    durationMs,
  };

  function visit(node: DesignNode) {
    stats.totalNodes++;
    if (node.type === 'FRAME' || node.type === 'RECTANGLE') stats.frameNodes++;
    else if (node.type === 'TEXT') stats.textNodes++;
    else if (node.type === 'IMAGE') stats.imageNodes++;
    else if (node.type === 'SVG') stats.svgNodes++;
    for (const c of node.children) visit(c);
  }
  visit(root);
  return stats;
}

function colorDistance(a: RGBA, b: RGBA): number {
  return Math.sqrt((a.r - b.r) ** 2 + (a.g - b.g) ** 2 + (a.b - b.b) ** 2);
}

export function extractStyleGuide(
  siteName: string,
  url: string,
  roots: DesignNode[],
  extras?: { logoSvg?: string; logoBase64?: string; previewScreenshot?: string }
): StyleGuide {
  const colorMap = new Map<string, { hex: string; rgba: RGBA; count: number }>();
  const fontMap = new Map<string, { family: string; weights: Set<number>; count: number }>();

  function addColor(rgba: RGBA, weight = 1) {
    if (rgba.a < 0.25) return;
    const hex = rgbaToHex(rgba);
    const existing = colorMap.get(hex);
    if (existing) existing.count += weight;
    else colorMap.set(hex, { hex, rgba: { ...rgba, a: 1 }, count: weight });
  }

  function visit(node: DesignNode) {
    for (const f of node.fills) {
      if (f.type === 'SOLID') addColor(f.color, 2);
    }
    if (node.text) {
      addColor(node.text.color, 1);
      const fam = node.text.fontFamily;
      const existing = fontMap.get(fam);
      if (existing) {
        existing.count++;
        existing.weights.add(node.text.fontWeight);
      } else {
        fontMap.set(fam, {
          family: fam,
          weights: new Set([node.text.fontWeight]),
          count: 1,
        });
      }
    }
    for (const c of node.children) visit(c);
  }

  for (const r of roots) visit(r);

  // Pick up to 5 visually distinct colors so near-identical blacks/grays don't crowd out brand accents
  const sortedColors = Array.from(colorMap.values()).sort((a, b) => b.count - a.count);
  const distinctColors: typeof sortedColors = [];
  for (const candidate of sortedColors) {
    if (distinctColors.length >= 5) break;
    if (distinctColors.every((picked) => colorDistance(picked.rgba, candidate.rgba) >= 0.14)) {
      distinctColors.push(candidate);
    }
  }
  // If fewer than 5 distinct, pad from remaining
  for (const candidate of sortedColors) {
    if (distinctColors.length >= 5) break;
    if (!distinctColors.includes(candidate)) distinctColors.push(candidate);
  }

  const fonts = Array.from(fontMap.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 4)
    .map((f) => ({
      family: f.family,
      weights: Array.from(f.weights).sort((a, b) => a - b),
      count: f.count,
    }));

  return {
    siteName,
    url,
    colors: distinctColors,
    fonts,
    logoSvg: extras?.logoSvg,
    logoBase64: extras?.logoBase64,
    previewScreenshot: extras?.previewScreenshot,
  };
}

/**
 * Finds the best app/site logo:
 * 1. Explicit logo <img> in header/nav or top-left of page (rendered <= 240px)
 * 2. Header/nav/top-left <svg> logo
 * 3. Fallback to apple-touch-icon / favicon (with WebP/AVIF/ICO -> PNG conversion)
 */
export async function extractAppLogo(
  page: Page,
  context: BrowserContext,
  baseUrl: string
): Promise<{ logoSvg?: string; logoBase64?: string }> {
  try {
    const candidate = await page.evaluate(() => {
      function imgToBase64(img: HTMLImageElement): string | null {
        try {
          if (!img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) return null;
          const maxDim = 256;
          const ratio = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
          const c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(img.naturalWidth * ratio));
          c.height = Math.max(1, Math.round(img.naturalHeight * ratio));
          const ctx = c.getContext('2d');
          if (!ctx) return null;
          ctx.drawImage(img, 0, 0, c.width, c.height);
          const dataUrl = c.toDataURL('image/png');
          const idx = dataUrl.indexOf(',');
          return idx !== -1 ? dataUrl.slice(idx + 1) : null;
        } catch {
          return null;
        }
      }

      // 1. Check explicit logo <img> or any small <img> in header / nav / top-left navbar
      const explicitImgs = Array.from(
        document.querySelectorAll(
          'header img[alt*="logo" i], header img[class*="logo" i], nav img[alt*="logo" i], img[alt*="logo" i], header img, nav img, aside img'
        )
      ) as HTMLImageElement[];

      const topLeftImgs = (Array.from(document.querySelectorAll('img')) as HTMLImageElement[]).filter(
        (img) => {
          const r = img.getBoundingClientRect();
          return r.top >= -5 && r.top < 140 && r.left < 420 && r.width >= 16 && r.width <= 240 && r.height >= 16 && r.height <= 160;
        }
      );

      for (const img of [...explicitImgs, ...topLeftImgs]) {
        const r = img.getBoundingClientRect();
        if (r.width < 12 || r.height < 12 || r.width > 260) continue;
        const b64 = imgToBase64(img);
        if (b64) return { kind: 'base64' as const, data: b64 };
        const src = img.currentSrc || img.src;
        if (src) return { kind: 'url' as const, data: src };
      }

      // 2. Check header / nav / top-left SVG logo
      const svgs = Array.from(
        document.querySelectorAll(
          'header svg[class*="logo" i], nav svg[class*="logo" i], header a svg, nav a svg, aside a svg, header svg, nav svg'
        )
      ) as SVGSVGElement[];

      for (const svg of svgs) {
        const rect = svg.getBoundingClientRect();
        if (rect.width >= 16 && rect.width <= 220 && rect.height >= 16 && rect.height <= 220) {
          const clone = svg.cloneNode(true) as SVGSVGElement;
          clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
          const color = window.getComputedStyle(svg).color || '#111111';
          return {
            kind: 'svg' as const,
            data: clone.outerHTML.replace(/currentColor/gi, color),
          };
        }
      }

      // 3. Fallback to apple-touch-icon or favicon
      const iconLink = document.querySelector(
        'link[rel="apple-touch-icon"], link[rel="icon"][sizes*="192"], link[rel="icon"][sizes*="180"], link[rel="icon"][type="image/svg+xml"], link[rel="icon"], link[rel="shortcut icon"]'
      ) as HTMLLinkElement | null;
      if (iconLink?.href) {
        return { kind: 'url' as const, data: iconLink.href };
      }
      return null;
    });

    if (!candidate) return {};
    if (candidate.kind === 'svg') return { logoSvg: candidate.data };
    if (candidate.kind === 'base64') return { logoBase64: candidate.data };

    // Fetch URL via Playwright and convert any raster format (WebP/AVIF/ICO/PNG/JPG) to PNG
    const resolved = new URL(candidate.data, baseUrl).href;
    const res = await context.request.get(resolved, { timeout: 5000 });
    if (!res.ok()) return {};
    const ct = (res.headers()['content-type'] ?? '').toLowerCase();
    const buf = await res.body();
    if (buf.byteLength === 0 || buf.byteLength > 2_000_000) return {};

    if (ct.includes('svg') || resolved.toLowerCase().endsWith('.svg')) {
      const svgText = buf.toString('utf-8');
      if (svgText.includes('<svg')) return { logoSvg: svgText };
    }
    if (ct.includes('png') || ct.includes('jpeg') || ct.includes('jpg')) {
      return { logoBase64: buf.toString('base64') };
    }

    // Convert WebP / AVIF / ICO to PNG in Chromium
    const mime = ct.split(';')[0] || 'image/png';
    const dataUrl = `data:${mime};base64,${buf.toString('base64')}`;
    const pngBase64 = await page
      .evaluate(async (src: string) => {
        try {
          const r = await fetch(src);
          const blob = await r.blob();
          const bitmap = await createImageBitmap(blob);
          const s = Math.min(256, Math.max(bitmap.width, bitmap.height));
          const ratio = s / Math.max(bitmap.width, bitmap.height);
          const c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(bitmap.width * ratio));
          c.height = Math.max(1, Math.round(bitmap.height * ratio));
          const ctx = c.getContext('2d');
          if (!ctx) return null;
          ctx.drawImage(bitmap, 0, 0, c.width, c.height);
          const out = c.toDataURL('image/png');
          const idx = out.indexOf(',');
          return idx !== -1 ? out.slice(idx + 1) : null;
        } catch {
          return null;
        }
      }, dataUrl)
      .catch(() => null);

    return pngBase64 ? { logoBase64: pngBase64 } : {};
  } catch {
    return {};
  }
}

/**
 * Scrolls down the page in steps to trigger lazy-loaded images and scroll-reveal animations,
 * waits briefly for images to decode, then scrolls back to top.
 */
async function autoScrollAndLoadImages(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const totalHeight = Math.min(document.documentElement.scrollHeight, 12000);
    const step = Math.max(400, window.innerHeight * 0.8);
    for (let y = 0; y < totalHeight; y += step) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 120));
    }
    window.scrollTo(0, 0);

    // Wait up to 2.5s for visible <img> elements to finish loading
    const imgs = Array.from(document.querySelectorAll('img'));
    await Promise.race([
      Promise.all(
        imgs.map((img) => {
          if (img.complete && img.naturalWidth > 0) return Promise.resolve();
          return new Promise<void>((resolve) => {
            img.addEventListener('load', () => resolve(), { once: true });
            img.addEventListener('error', () => resolve(), { once: true });
          });
        })
      ),
      new Promise((r) => setTimeout(r, 2500)),
    ]);
  });
  await page.waitForTimeout(250);
}

/**
 * Fetches remaining cross-origin images via Playwright and converts WebP/AVIF/etc. to PNG
 * inside the browser canvas so Figma `figma.createImage()` renders 100% of assets.
 */
export async function hydrateImages(
  root: DesignNode,
  context: BrowserContext,
  page: Page,
  baseUrl: string
): Promise<void> {
  const MAX_IMAGES = 200;
  const MAX_BYTES = 2_500_000;

  const urlToNodes = new Map<
    string,
    Array<{ node: DesignNode; fill: Extract<DesignNode['fills'][number], { type: 'IMAGE' }> }>
  >();
  const blobUrlToNodes = new Map<
    string,
    Array<{ node: DesignNode; fill: Extract<DesignNode['fills'][number], { type: 'IMAGE' }> }>
  >();

  function collect(node: DesignNode) {
    for (const fill of node.fills) {
      if (fill.type === 'IMAGE' && fill.imageUrl && !fill.imageBase64) {
        if (fill.imageUrl.startsWith('data:image/')) {
          const commaIdx = fill.imageUrl.indexOf(',');
          if (commaIdx !== -1 && fill.imageUrl.includes(';base64,')) {
            fill.imageBase64 = fill.imageUrl.slice(commaIdx + 1);
          }
          continue;
        }
        if (fill.imageUrl.startsWith('blob:')) {
          const list = blobUrlToNodes.get(fill.imageUrl) ?? [];
          list.push({ node, fill });
          blobUrlToNodes.set(fill.imageUrl, list);
          continue;
        }
        try {
          const resolved = new URL(fill.imageUrl, baseUrl).href;
          if (!resolved.startsWith('http://') && !resolved.startsWith('https://')) continue;
          const list = urlToNodes.get(resolved) ?? [];
          list.push({ node, fill });
          urlToNodes.set(resolved, list);
        } catch {
          // Ignore invalid URLs
        }
      }
    }
    for (const c of node.children) collect(c);
  }
  collect(root);

  // 1. Hydrate in-memory `blob:` URLs directly inside the browser page (used for backdrops & cached covers)
  if (blobUrlToNodes.size > 0) {
    const blobUrls = Array.from(blobUrlToNodes.keys()).slice(0, 40);
    const decodedBlobs = await page
      .evaluate(async (urls: string[]) => {
        const out: Record<string, string> = {};
        for (const u of urls) {
          try {
            const r = await fetch(u);
            const blob = await r.blob();
            const bitmap = await createImageBitmap(blob);
            const maxDim = 1400;
            const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
            const cw = Math.max(1, Math.round(bitmap.width * scale));
            const ch = Math.max(1, Math.round(bitmap.height * scale));
            const c = document.createElement('canvas');
            c.width = cw;
            c.height = ch;
            const ctx = c.getContext('2d');
            if (!ctx) continue;
            ctx.drawImage(bitmap, 0, 0, cw, ch);
            const dataUrl = c.toDataURL('image/png');
            const idx = dataUrl.indexOf(',');
            if (idx !== -1 && dataUrl.length < 2_500_000) {
              out[u] = dataUrl.slice(idx + 1);
            }
          } catch {
            // Skip unreadable blob
          }
        }
        return out;
      }, blobUrls)
      .catch(() => ({} as Record<string, string>));

    for (const [bUrl, b64] of Object.entries(decodedBlobs)) {
      const targets = blobUrlToNodes.get(bUrl);
      if (!targets) continue;
      for (const { fill } of targets) {
        fill.imageBase64 = b64;
      }
    }
  }

  const entries = Array.from(urlToNodes.entries()).slice(0, MAX_IMAGES);
  const failedUrls: Array<{
    url: string;
    targets: Array<{ node: DesignNode; fill: Extract<DesignNode['fills'][number], { type: 'IMAGE' }> }>;
  }> = [];

  // Fetch external images in batches of 10 with 1 retry to avoid CDN rate-limits dropping random thumbnails
  const BATCH_SIZE = 10;
  for (let i = 0; i < entries.length; i += BATCH_SIZE) {
    const batch = entries.slice(i, i + BATCH_SIZE);
    await Promise.all(
      batch.map(async ([url, targets]) => {
        try {
          let res = await context.request.get(url, { timeout: 7000 }).catch(() => null);
          if (!res || !res.ok()) {
            // One quick retry for transient mobile/CDN hiccups
            res = await context.request.get(url, { timeout: 7000 }).catch(() => null);
          }
          // Fallback for YouTube maxresdefault.jpg when a video only has hqdefault.jpg
          if ((!res || !res.ok()) && url.includes('i.ytimg.com/vi/') && url.endsWith('/maxresdefault.jpg')) {
            res = await context.request
              .get(url.replace('/maxresdefault.jpg', '/hqdefault.jpg'), { timeout: 6000 })
              .catch(() => null);
          }
          if (!res || !res.ok()) {
            failedUrls.push({ url, targets });
            return;
          }
          const contentType = (res.headers()['content-type'] ?? '').toLowerCase();
          const buf = await res.body();
          if (buf.byteLength === 0 || buf.byteLength > MAX_BYTES) return;

          // If the <img> points to an SVG file, upgrade the node to native SVG!
          if (contentType.includes('svg') || url.toLowerCase().endsWith('.svg')) {
            const svgText = buf.toString('utf-8');
            if (svgText.includes('<svg')) {
              for (const { node } of targets) {
                if (node.type === 'IMAGE') {
                  node.type = 'SVG';
                  node.svgMarkup = svgText;
                  node.fills = [];
                }
              }
              return;
            }
          }

          // Check magic bytes to verify true PNG/JPEG/GIF (some CDNs serve WebP under image/png headers)
          const isTruePng =
            buf.byteLength > 8 &&
            buf[0] === 0x89 &&
            buf[1] === 0x50 &&
            buf[2] === 0x4e &&
            buf[3] === 0x47;
          const isTrueJpg =
            buf.byteLength > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
          const isTrueGif =
            buf.byteLength > 4 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46;

          if ((isTruePng || isTrueJpg || isTrueGif) && buf.byteLength < 300_000) {
            const b64 = buf.toString('base64');
            for (const { fill } of targets) {
              fill.imageBase64 = b64;
            }
            return;
          }

          // WebP / AVIF / large 4K PNGs: decode in Chromium and re-encode as <= 1400px PNG
          const mime =
            contentType.split(';')[0] ||
            (isTruePng ? 'image/png' : isTrueJpg ? 'image/jpeg' : 'image/webp');
          const dataUrl = `data:${mime};base64,${buf.toString('base64')}`;
          const pngBase64 = await page
            .evaluate(async (src: string) => {
              try {
                const res = await fetch(src);
                const blob = await res.blob();
                const bitmap = await createImageBitmap(blob);
                const maxDim = 1400;
                const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
                const cw = Math.max(1, Math.round(bitmap.width * scale));
                const ch = Math.max(1, Math.round(bitmap.height * scale));
                const c = document.createElement('canvas');
                c.width = cw;
                c.height = ch;
                const ctx = c.getContext('2d');
                if (!ctx) return null;
                ctx.drawImage(bitmap, 0, 0, cw, ch);
                const out = c.toDataURL('image/png');
                const idx = out.indexOf(',');
                return idx !== -1 ? out.slice(idx + 1) : null;
              } catch {
                return null;
              }
            }, dataUrl)
            .catch(() => null);

          if (pngBase64) {
            for (const { fill } of targets) {
              fill.imageBase64 = pngBase64;
            }
          }
        } catch {
          failedUrls.push({ url, targets });
        }
      })
    );
  }

  // 2. Fallback for custom Tauri/Electron protocols (e.g. http://yorumi-media.localhost/stream?...)
  //    that only exist inside WebView2: try in-page fetch first, then direct Playwright element screenshot!
  if (failedUrls.length > 0) {
    const retrySubset = failedUrls.slice(0, 12);
    for (const { url, targets } of retrySubset) {
      let b64: string | null = await page
        .evaluate(async (u: string) => {
          try {
            const r = await fetch(u);
            if (!r.ok) return null;
            const blob = await r.blob();
            const bitmap = await createImageBitmap(blob);
            const maxDim = 1200;
            const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
            const cw = Math.max(1, Math.round(bitmap.width * scale));
            const ch = Math.max(1, Math.round(bitmap.height * scale));
            const c = document.createElement('canvas');
            c.width = cw;
            c.height = ch;
            const ctx = c.getContext('2d');
            if (!ctx) return null;
            ctx.drawImage(bitmap, 0, 0, cw, ch);
            const out = c.toDataURL('image/jpeg', 0.85);
            const idx = out.indexOf(',');
            return idx !== -1 && out.length < 2_000_000 ? out.slice(idx + 1) : null;
          } catch {
            return null;
          }
        }, url)
        .catch(() => null);

      if (!b64) {
        try {
          const escaped = url.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
          const imgLoc = page.locator(`img[src="${escaped}"]`).first();
          const box = await imgLoc.boundingBox().catch(() => null);
          if (box && box.width >= 10 && box.height >= 10) {
            const buf = await imgLoc.screenshot({ type: 'jpeg', quality: 82 }).catch(() => null);
            if (buf && buf.byteLength > 0 && buf.byteLength < 2_000_000) {
              b64 = buf.toString('base64');
            }
          }
        } catch {
          // Skip if not visible
        }
      }

      if (b64) {
        for (const { fill } of targets) {
          fill.imageBase64 = b64;
        }
      }
    }
  }
}

async function captureSinglePageInContext(
  context: BrowserContext,
  targetUrl: string,
  viewport: CaptureViewport,
  fullPage: boolean,
  includeAutoLayout: boolean,
  maxNodes: number,
  includeScreenshot: boolean
): Promise<DesignDocument> {
  const start = Date.now();
  const parsedUrl = new URL(targetUrl);
  const page = await context.newPage();

  try {
    await page.goto(parsedUrl.href, {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    });

    await page.waitForLoadState('networkidle', { timeout: 6_000 }).catch(() => {});
    await page.evaluate(() => document.fonts?.ready).catch(() => {});
    if (fullPage) {
      await autoScrollAndLoadImages(page).catch(() => {});
    } else {
      await page.waitForTimeout(400);
    }

    const title = (await page.title()) || parsedUrl.hostname;

    // Prevent esbuild/tsx `keepNames` helper (`__name`) from throwing inside browser context
    await page.evaluate(() => {
      const w = globalThis as unknown as { __name?: (target: unknown) => unknown };
      if (!w.__name) w.__name = (target: unknown) => target;
    });

    const root = await page.evaluate(extractPageDesign, {
      maxNodes,
      includeAutoLayout,
      viewportWidth: viewport.width,
      viewportHeight: viewport.height,
      fullPage,
    });

    await hydrateImages(root, context, page, parsedUrl.href);
    const logo = await extractAppLogo(page, context, parsedUrl.href);

    let previewScreenshot: string | undefined;
    let rawPreviewB64: string | undefined;
    if (includeScreenshot) {
      const screenshotBuf = await page.screenshot({
        type: 'jpeg',
        quality: 75,
        fullPage: false, // Clean above-the-fold hero shot for Style Guide prototype card
      });
      rawPreviewB64 = screenshotBuf.toString('base64');
      previewScreenshot = `data:image/jpeg;base64,${rawPreviewB64}`;
    }

    const durationMs = Date.now() - start;
    const id = `cap_${crypto.randomBytes(4).toString('hex')}`;
    const styleGuide = extractStyleGuide(title, parsedUrl.href, [root], {
      ...logo,
      previewScreenshot: rawPreviewB64,
    });

    return {
      id,
      url: parsedUrl.href,
      path: parsedUrl.pathname || '/',
      title,
      capturedAt: new Date().toISOString(),
      viewport,
      root,
      stats: collectStats(root, durationMs),
      styleGuide,
      previewScreenshot,
    };
  } finally {
    await page.close();
  }
}

export async function captureWebsite(req: CaptureRequest): Promise<DesignDocument> {
  const parsedUrl = new URL(req.url);
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are supported.');
  }

  const viewport = resolveViewport(req.viewport);
  const fullPage = req.fullPage ?? true;
  const includeAutoLayout = req.includeAutoLayout ?? true;
  const maxNodes = Math.min(5000, Math.max(100, req.maxNodes ?? 2500));

  const browser = await getBrowser();
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 1,
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
  });

  try {
    return await captureSinglePageInContext(
      context,
      parsedUrl.href,
      viewport,
      fullPage,
      includeAutoLayout,
      maxNodes,
      true
    );
  } finally {
    await context.close();
  }
}

/**
 * Discovers internal same-origin pages/routes from navigation links on the landing page.
 */
export async function discoverSiteRoutes(
  rawUrl: string,
  maxPages = 8
): Promise<{ siteName: string; baseUrl: string; routes: DiscoveredRoute[] }> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are supported.');
  }

  const browser = await getBrowser();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });

  try {
    const page = await context.newPage();
    await page.goto(parsed.href, { waitUntil: 'domcontentloaded', timeout: 25_000 });
    await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});

    const siteName = (await page.title()) || parsed.hostname;
    const links = await page.evaluate(() => {
      const results: Array<{ href: string; text: string; inNav: boolean }> = [];
      const anchors = Array.from(document.querySelectorAll('a[href]'));
      for (const a of anchors) {
        const href = (a as HTMLAnchorElement).href;
        if (!href) continue;
        const inNav = Boolean(a.closest('nav, header'));
        const text = (a.textContent ?? '').replace(/\s+/g, ' ').trim();
        results.push({ href, text, inNav });
      }
      return results;
    });

    const seen = new Set<string>();
    const normalize = (u: URL) => `${u.origin}${u.pathname.replace(/\/+$/, '') || '/'}`;

    const rootKey = normalize(parsed);
    seen.add(rootKey);

    const routes: DiscoveredRoute[] = [
      {
        url: parsed.href,
        path: parsed.pathname || '/',
        label: 'Home / Landing',
      },
    ];

    // Sort nav/header links first so top-level pages take priority
    const sorted = [...links].sort((a, b) => Number(b.inNav) - Number(a.inNav));

    for (const link of sorted) {
      if (routes.length >= maxPages) break;
      try {
        const u = new URL(link.href);
        if (u.origin !== parsed.origin) continue;
        if (/\.(pdf|png|jpg|jpeg|webp|svg|zip|exe|dmg|apk|mp4|xml|json)$/i.test(u.pathname)) {
          continue;
        }
        const key = normalize(u);
        if (seen.has(key)) continue;
        seen.add(key);

        routes.push({
          url: `${u.origin}${u.pathname}`,
          path: u.pathname || '/',
          label: link.text ? link.text.slice(0, 32) : u.pathname,
        });
      } catch {
        // Ignore invalid links
      }
    }

    return {
      siteName,
      baseUrl: parsed.origin,
      routes,
    };
  } finally {
    await context.close();
  }
}

/**
 * Captures a full multi-page website into a single organized SiteDocument
 * (landing page + discovered/selected routes + shared StyleGuide).
 */
export async function captureSite(req: CaptureSiteRequest): Promise<SiteDocument> {
  const start = Date.now();
  const parsedUrl = new URL(req.url);
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are supported.');
  }

  const viewport = resolveViewport(req.viewport);
  const fullPage = req.fullPage ?? true;
  const includeAutoLayout = req.includeAutoLayout ?? true;
  const maxPages = Math.min(12, Math.max(1, req.maxPages ?? 6));

  let targetUrls: string[];
  let siteName = parsedUrl.hostname;

  if (req.urls && req.urls.length > 0) {
    targetUrls = req.urls.slice(0, maxPages);
  } else {
    const discovered = await discoverSiteRoutes(parsedUrl.href, maxPages);
    siteName = discovered.siteName;
    targetUrls = discovered.routes.map((r) => r.url);
  }

  const browser = await getBrowser();
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 1,
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
  });

  try {
    const pages: DesignDocument[] = [];
    for (const url of targetUrls) {
      try {
        const doc = await captureSinglePageInContext(
          context,
          url,
          viewport,
          fullPage,
          includeAutoLayout,
          2000,
          pages.length === 0 // only include heavy screenshot on first page
        );
        pages.push(doc);
      } catch (err) {
        console.warn(`[capture-site] Skipping ${url}:`, err instanceof Error ? err.message : err);
      }
    }

    if (pages.length === 0) {
      throw new Error('Failed to capture any pages from this website.');
    }

    if (pages[0]?.title) {
      siteName = pages[0].title;
    }

    const firstGuide = pages[0]?.styleGuide;
    const styleGuide = extractStyleGuide(
      siteName,
      parsedUrl.href,
      pages.map((p) => p.root),
      {
        logoSvg: firstGuide?.logoSvg,
        logoBase64: firstGuide?.logoBase64,
        previewScreenshot: firstGuide?.previewScreenshot,
      }
    );
    const totalNodes = pages.reduce((sum, p) => sum + p.stats.totalNodes, 0);

    return {
      id: `site_${crypto.randomBytes(4).toString('hex')}`,
      siteName,
      baseUrl: parsedUrl.origin,
      capturedAt: new Date().toISOString(),
      viewport,
      styleGuide,
      pages,
      totalNodes,
      durationMs: Date.now() - start,
    };
  } finally {
    await context.close();
  }
}
