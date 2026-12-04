import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { chromium, type Page } from 'playwright';
import type {
  DesignDocument,
  DesignNode,
  DesktopCaptureRequest,
  DesktopTarget,
  SiteDocument,
} from '@ui-figma/schema';
import { extractPageDesign } from './extractor.js';
import { collectStats, extractAppLogo, extractStyleGuide, hydrateImages } from './browser.js';

interface RawCdpTarget {
  id: string;
  title?: string;
  url?: string;
  type?: string;
}

function validatePort(port?: number): number {
  const p = Number(port) || 9222;
  if (!Number.isInteger(p) || p < 1024 || p > 65535) {
    throw new Error('CDP port must be an integer between 1024 and 65535.');
  }
  return p;
}

/**
 * Lists open inspectable windows/webviews exposed over Chrome DevTools Protocol (Electron / Tauri / WebView2).
 */
export async function listDesktopTargets(port = 9222): Promise<DesktopTarget[]> {
  const safePort = validatePort(port);
  const res = await fetch(`http://127.0.0.1:${safePort}/json/list`, {
    signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) {
    throw new Error(`CDP endpoint returned HTTP ${res.status} on port ${safePort}.`);
  }

  const raw = (await res.json()) as RawCdpTarget[];
  return raw
    .filter(
      (t) =>
        t.type === 'page' &&
        t.url &&
        t.url !== 'about:blank' &&
        !t.url.startsWith('devtools://') &&
        !t.url.startsWith('chrome-extension://')
    )
    .map((t) => ({
      id: t.id,
      title: t.title?.trim() || t.url || 'Untitled Window',
      url: t.url || '',
      type: t.type || 'page',
    }));
}

/**
 * Launches a local Electron or Tauri/WebView2 desktop app with remote debugging enabled on the chosen port,
 * then polls until its window appears on CDP.
 */
export async function launchDesktopApp(
  exePath: string,
  port = 9222
): Promise<{ port: number; targets: DesktopTarget[] }> {
  const cleanedPath = exePath.trim().replace(/^["']|["']$/g, '');
  if (!cleanedPath || !existsSync(cleanedPath)) {
    throw new Error(`Executable not found: ${cleanedPath}`);
  }

  const safePort = validatePort(port);

  // If the app is already running with CDP on this port, reuse it immediately
  try {
    const existing = await listDesktopTargets(safePort);
    if (existing.length > 0) {
      return { port: safePort, targets: existing };
    }
  } catch {
    // Not running on CDP yet — clear any lingering non-CDP single-instance process on Windows
    if (process.platform === 'win32') {
      const exeName = basename(cleanedPath);
      if (exeName.toLowerCase().endsWith('.exe')) {
        try {
          execFileSync('taskkill', ['/F', '/IM', exeName], { stdio: 'ignore' });
          await new Promise((r) => setTimeout(r, 400));
        } catch {
          // Process wasn't running
        }
      }
    }
  }

  const appDir = dirname(cleanedPath);
  // Electron apps have `resources/` or `icudtl.dat`; Tauri/WebView2 apps do not and may exit on unknown CLI flags.
  const isElectron =
    existsSync(join(appDir, 'resources')) || existsSync(join(appDir, 'icudtl.dat'));
  const spawnArgs = isElectron ? [`--remote-debugging-port=${safePort}`] : [];

  const spawnEnv = {
    ...process.env,
    // Enables CDP automatically for Tauri / WebView2 apps on Windows
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${safePort}`,
  };

  if (process.platform === 'win32') {
    // Use PowerShell Start-Process (ShellExecuteEx + SW_SHOWNORMAL) so Windows always shows the GUI window
    const argList =
      spawnArgs.length > 0 ? ` -ArgumentList ${spawnArgs.map((a) => `'${a}'`).join(',')}` : '';
    const psCmd = `Start-Process -FilePath '${cleanedPath.replace(/'/g, "''")}' -WorkingDirectory '${appDir.replace(/'/g, "''")}'${argList}`;
    const child = spawn('powershell.exe', ['-NoProfile', '-Command', psCmd], {
      cwd: appDir,
      stdio: 'ignore',
      env: spawnEnv,
    });
    child.unref();
  } else {
    const child = spawn(cleanedPath, spawnArgs, {
      cwd: appDir,
      detached: true,
      stdio: 'ignore',
      env: spawnEnv,
    });
    child.unref();
  }

  // Wait up to 9 seconds for CDP to come online with at least one page target
  const deadline = Date.now() + 9000;
  while (Date.now() < deadline) {
    try {
      const targets = await listDesktopTargets(safePort);
      if (targets.length > 0) {
        return { port: safePort, targets };
      }
    } catch {
      // App is still starting up
    }
    await new Promise((r) => setTimeout(r, 450));
  }

  throw new Error(
    `Launched app, but no CDP window appeared on port ${safePort}. Make sure it is an Electron or Tauri/WebView2 app (and close any existing instance first).`
  );
}

/**
 * For cross-origin <video> elements where canvas.drawImage() is tainted, takes a direct Playwright
 * screenshot of the visible <video> element. (YouTube <iframe> embeds use clean HD thumbnails instead
 * of element screenshots so floating UI overlays on top of the iframe are never duplicated.)
 */
async function hydrateVideoScreenshots(root: DesignNode, page: Page): Promise<void> {
  const videoNodes: DesignNode[] = [];
  function findVideos(n: DesignNode) {
    if (n.tag === 'video') {
      const hasImg = n.fills.some((f) => f.type === 'IMAGE' && f.imageBase64);
      if (!hasImg) videoNodes.push(n);
    }
    for (const c of n.children) findVideos(c);
  }
  findVideos(root);
  if (videoNodes.length === 0) return;

  try {
    const videos = page.locator('video');
    const count = await videos.count();
    for (let i = 0; i < Math.min(count, videoNodes.length); i++) {
      const v = videos.nth(i);
      const box = await v.boundingBox().catch(() => null);
      if (!box || box.width < 10 || box.height < 10) continue;
      const buf = await v.screenshot({ type: 'jpeg', quality: 82 }).catch(() => null);
      if (buf && buf.byteLength > 0 && buf.byteLength < 2_500_000) {
        videoNodes[i].fills = [
          {
            type: 'IMAGE',
            imageBase64: buf.toString('base64'),
            scaleMode: 'FILL',
          },
        ];
      }
    }
  } catch {
    // Non-fatal
  }
}

/**
 * Briefly scrolls the largest inner scroll container to trigger lazy-loaded posters,
 * then resets all scroll containers cleanly back to top (scrollTop = 0).
 */
export async function preScrollAndResetDesktop(page: Page): Promise<void> {
  await page.evaluate(async () => {
    let mainScroller: Element | null = null;
    let maxScrollable = 0;
    for (const el of Array.from(document.querySelectorAll('*'))) {
      const diff = el.scrollHeight - el.clientHeight;
      if (diff > maxScrollable && el.clientHeight > 200) {
        const ov = window.getComputedStyle(el).overflowY;
        if (ov === 'auto' || ov === 'scroll') {
          maxScrollable = diff;
          mainScroller = el;
        }
      }
    }

    if (mainScroller && maxScrollable > 100) {
      const limit = Math.min(mainScroller.scrollHeight, 10000);
      const step = Math.max(500, mainScroller.clientHeight * 0.85);
      for (let y = 0; y <= limit; y += step) {
        mainScroller.scrollTop = y;
        await new Promise((r) => setTimeout(r, 140));
      }
      // Wait briefly for newly revealed lazy images to finish loading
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
        new Promise((r) => setTimeout(r, 2000)),
      ]);
    }

    window.scrollTo(0, 0);
    for (const el of Array.from(document.querySelectorAll('*'))) {
      if (el.scrollTop > 0) el.scrollTop = 0;
      if (el.scrollLeft > 0) el.scrollLeft = 0;
    }
  });
  await page.waitForTimeout(220);
}

/**
 * Attaches Playwright to a live Electron/Tauri desktop app over CDP and extracts the active window
 * into a Figma-ready DesignDocument without closing the app.
 */
export async function captureDesktopApp(req: DesktopCaptureRequest): Promise<DesignDocument> {
  const start = Date.now();
  const safePort = validatePort(req.port);
  const fullPage = req.fullPage ?? false;
  const includeAutoLayout = req.includeAutoLayout ?? true;
  const maxNodes = Math.min(5000, Math.max(100, req.maxNodes ?? 2500));

  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${safePort}`);

  try {
    const contexts = browser.contexts();
    const allPages = contexts.flatMap((c) => c.pages());
    const validPages = allPages.filter((p) => {
      const u = p.url();
      return u && !u.startsWith('devtools://') && !u.startsWith('chrome-extension://');
    });

    if (validPages.length === 0) {
      throw new Error(`No inspectable desktop app windows found on CDP port ${safePort}.`);
    }

    const page =
      (req.targetUrl ? validPages.find((p) => p.url() === req.targetUrl) : undefined) ??
      validPages[0];

    // Pre-scroll inner containers for lazy images, then reset cleanly to top
    await preScrollAndResetDesktop(page);

    const dims = await page.evaluate(() => ({
      width: Math.max(320, window.innerWidth || document.documentElement.clientWidth || 1280),
      height: Math.max(300, window.innerHeight || document.documentElement.clientHeight || 800),
      title: document.title || 'Desktop App',
    }));

    // Prevent esbuild/tsx `keepNames` helper (`__name`) from throwing inside browser context
    await page.evaluate(() => {
      const w = globalThis as unknown as { __name?: (target: unknown) => unknown };
      if (!w.__name) w.__name = (target: unknown) => target;
    });

    const root = await page.evaluate(extractPageDesign, {
      maxNodes,
      includeAutoLayout,
      viewportWidth: dims.width,
      viewportHeight: dims.height,
      fullPage,
    });

    const pageUrl = page.url();
    await hydrateImages(root, page.context(), page, pageUrl);
    await hydrateVideoScreenshots(root, page);
    const logo = await extractAppLogo(page, page.context(), pageUrl);

    let previewScreenshot: string | undefined;
    let rawPreviewB64: string | undefined;
    try {
      const screenshotBuf = await page.screenshot({
        type: 'jpeg',
        quality: 75,
        fullPage: false,
      });
      rawPreviewB64 = screenshotBuf.toString('base64');
      previewScreenshot = `data:image/jpeg;base64,${rawPreviewB64}`;
    } catch {
      // Some WebView2/Electron windows may restrict screenshots; non-fatal
    }

    const durationMs = Date.now() - start;
    const id = `cap_${crypto.randomBytes(4).toString('hex')}`;
    const styleGuide = extractStyleGuide(dims.title, pageUrl, [root], {
      ...logo,
      previewScreenshot: rawPreviewB64,
    });

    let pathname = '/';
    try {
      pathname = new URL(pageUrl).pathname || '/';
    } catch {
      // Custom protocols like tauri:// or app://
    }

    return {
      id,
      url: pageUrl,
      path: pathname,
      title: dims.title,
      capturedAt: new Date().toISOString(),
      viewport: {
        width: dims.width,
        height: dims.height,
        preset: 'custom',
      },
      root,
      stats: collectStats(root, durationMs),
      styleGuide,
      previewScreenshot,
    };
  } finally {
    // Disconnects Playwright from CDP cleanly without closing the user's running desktop app
    await browser.close().catch(() => {});
  }
}

export interface DesktopCaptureTabsRequest extends DesktopCaptureRequest {
  maxTabs?: number;
}

/**
 * Automatically clicks through every main navigation / sidebar tab in a live Electron/Tauri desktop app,
 * capturing each tab's full UI into a single organized SiteDocument + shared Style Guide.
 */
export async function captureDesktopAppTabs(
  req: DesktopCaptureTabsRequest
): Promise<SiteDocument> {
  const start = Date.now();
  const safePort = validatePort(req.port);
  const fullPage = req.fullPage ?? true;
  const includeAutoLayout = req.includeAutoLayout ?? true;
  const maxNodes = Math.min(5000, Math.max(100, req.maxNodes ?? 2500));
  const maxTabs = Math.min(12, Math.max(1, req.maxTabs ?? 8));

  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${safePort}`);

  try {
    const allPages = browser.contexts().flatMap((c) => c.pages());
    const validPages = allPages.filter((p) => {
      const u = p.url();
      return u && u !== 'about:blank' && !u.startsWith('devtools://') && !u.startsWith('chrome-extension://');
    });

    if (validPages.length === 0) {
      throw new Error(`No inspectable desktop app windows found on CDP port ${safePort}.`);
    }

    const page =
      (req.targetUrl ? validPages.find((p) => p.url() === req.targetUrl) : undefined) ??
      validPages[0];

    // Shim esbuild/tsx __name helper BEFORE any page.evaluate containing nested functions
    await page.evaluate(() => {
      const w = globalThis as unknown as { __name?: (target: unknown) => unknown };
      if (!w.__name) w.__name = (target: unknown) => target;
    });

    // Tag clickable navigation items in sidebar / navbar / tablist so we can click each reliably
    const tabItems = await page.evaluate((limit: number) => {
      const IGNORE_WORDS =
        /\b(close|minimize|maximize|logout|log out|sign out|exit|quit|back|forward|discord|github|twitter)\b/i;

      const containers = Array.from(
        document.querySelectorAll(
          'aside, nav, [role="tablist"], [role="navigation"], [class*="sidebar" i], [class*="sidenav" i], [class*="rail" i]'
        )
      );

      // Prefer vertical left-side navigation rail or primary nav
      const seen = new Set<Element>();
      const found: Array<{ idx: number; label: string }> = [];

      const collectFrom = (root: Element) => {
        const clickables = Array.from(
          root.querySelectorAll('a, button, [role="tab"], [role="menuitem"]')
        );
        for (const el of clickables) {
          if (seen.has(el) || found.length >= limit) continue;
          const style = window.getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden') continue;
          const rect = el.getBoundingClientRect();
          if (rect.width < 16 || rect.height < 16) continue;
          // Skip top-right window controls (minimize/maximize/close)
          if (rect.top < 44 && rect.left > window.innerWidth - 260) continue;
          // Skip bottom-most logout button if it's isolated at the very bottom-left
          const label =
            el.getAttribute('aria-label') ||
            el.getAttribute('title') ||
            el.getAttribute('data-tooltip') ||
            (el.textContent ?? '').replace(/\s+/g, ' ').trim();
          if (label && IGNORE_WORDS.test(label)) continue;

          seen.add(el);
          const idx = found.length;
          el.setAttribute('data-uifigma-tab', String(idx));
          found.push({ idx, label: label || `Tab ${idx + 1}` });
        }
      };

      for (const c of containers) {
        const r = c.getBoundingClientRect();
        // Prioritize left sidebar rails (width < 280, height > 200)
        if (r.width > 0 && r.width < 280 && r.height > 200) {
          collectFrom(c);
        }
      }
      if (found.length === 0) {
        for (const c of containers) collectFrom(c);
      }

      return found;
    }, maxTabs);

    const dims = await page.evaluate(() => ({
      width: Math.max(320, window.innerWidth || document.documentElement.clientWidth || 1280),
      height: Math.max(300, window.innerHeight || document.documentElement.clientHeight || 800),
      title: document.title || 'Desktop App',
    }));

    const pageUrl = page.url();
    const logo = await extractAppLogo(page, page.context(), pageUrl);
    const pages: DesignDocument[] = [];
    let firstRawPreviewB64: string | undefined;

    const captureCurrentState = async (tabLabel: string, index: number) => {
      const tabStart = Date.now();
      await preScrollAndResetDesktop(page);
      await page.evaluate(() => {
        const w = globalThis as unknown as { __name?: (target: unknown) => unknown };
        if (!w.__name) w.__name = (target: unknown) => target;
      });

      const root = await page.evaluate(extractPageDesign, {
        maxNodes,
        includeAutoLayout,
        viewportWidth: dims.width,
        viewportHeight: dims.height,
        fullPage,
      });

      const currentUrl = page.url();
      await hydrateImages(root, page.context(), page, currentUrl);
      await hydrateVideoScreenshots(root, page);

      let previewScreenshot: string | undefined;
      if (index === 0) {
        try {
          const screenshotBuf = await page.screenshot({
            type: 'jpeg',
            quality: 75,
            fullPage: false,
          });
          firstRawPreviewB64 = screenshotBuf.toString('base64');
          previewScreenshot = `data:image/jpeg;base64,${firstRawPreviewB64}`;
        } catch {
          // Non-fatal
        }
      }

      const durationMs = Date.now() - tabStart;
      pages.push({
        id: `cap_${crypto.randomBytes(4).toString('hex')}`,
        url: currentUrl,
        path: tabLabel,
        title: dims.title,
        capturedAt: new Date().toISOString(),
        viewport: { width: dims.width, height: dims.height, preset: 'custom' },
        root,
        stats: collectStats(root, durationMs),
        previewScreenshot,
      });
    };

    if (tabItems.length <= 1) {
      await captureCurrentState('Main', 0);
    } else {
      for (let i = 0; i < tabItems.length; i++) {
        const item = tabItems[i];
        try {
          const loc = page.locator(`[data-uifigma-tab="${item.idx}"]`).first();
          await loc.click({ timeout: 2500 });
          await page.waitForTimeout(850);
          await captureCurrentState(item.label, i);
        } catch (err) {
          console.warn(
            `[desktop-tabs] Skipping tab "${item.label}":`,
            err instanceof Error ? err.message : err
          );
        }
      }
    }

    // Clean up temporary attributes
    await page
      .evaluate(() => {
        for (const el of Array.from(document.querySelectorAll('[data-uifigma-tab]'))) {
          el.removeAttribute('data-uifigma-tab');
        }
      })
      .catch(() => {});

    if (pages.length === 0) {
      throw new Error('Could not capture any tabs from the desktop app.');
    }

    const styleGuide = extractStyleGuide(
      dims.title,
      pageUrl,
      pages.map((p) => p.root),
      {
        ...logo,
        previewScreenshot: firstRawPreviewB64,
      }
    );

    const totalNodes = pages.reduce((sum, p) => sum + p.stats.totalNodes, 0);

    return {
      id: `site_${crypto.randomBytes(4).toString('hex')}`,
      siteName: dims.title,
      baseUrl: pageUrl,
      capturedAt: new Date().toISOString(),
      viewport: { width: dims.width, height: dims.height, preset: 'custom' },
      styleGuide,
      pages,
      totalNodes,
      durationMs: Date.now() - start,
    };
  } finally {
    await browser.close().catch(() => {});
  }
}
