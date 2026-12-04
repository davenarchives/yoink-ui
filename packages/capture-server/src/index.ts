import express from 'express';
import cors from 'cors';
import type {
  AndroidCaptureRequest,
  CaptureRequest,
  CaptureSiteRequest,
  DesignDocument,
  DesktopCaptureRequest,
  SiteDocument,
} from '@ui-figma/schema';
import { captureSite, captureWebsite, closeBrowser, discoverSiteRoutes } from './browser.js';
import {
  captureDesktopApp,
  captureDesktopAppTabs,
  launchDesktopApp,
  listDesktopTargets,
  type DesktopCaptureTabsRequest,
} from './desktop.js';
import { captureAndroidApp, listAndroidDevices } from './android.js';

const PORT = Number(process.env.PORT) || 4000;
const MAX_CACHED_CAPTURES = 25;

const app = express();
app.use(cors({ origin: true }));
app.use(express.json({ limit: '50mb' }));

// In-memory LRU stores so the Figma plugin can fetch captures by ID
const captureStore = new Map<string, DesignDocument>();
const siteStore = new Map<string, SiteDocument>();

function normalizeUrl(raw: string): string {
  const trimmed = raw.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

function saveCapture(doc: DesignDocument) {
  if (captureStore.size >= MAX_CACHED_CAPTURES) {
    const oldestKey = captureStore.keys().next().value;
    if (oldestKey) captureStore.delete(oldestKey);
  }
  captureStore.set(doc.id, doc);
}

function saveSite(site: SiteDocument) {
  if (siteStore.size >= 10) {
    const oldestKey = siteStore.keys().next().value;
    if (oldestKey) siteStore.delete(oldestKey);
  }
  siteStore.set(site.id, site);
}

app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'yonkui-capture-server',
    version: '1.0.0',
    cachedCaptures: captureStore.size,
    cachedSites: siteStore.size,
  });
});

app.get('/api/captures', (_req, res) => {
  const list = Array.from(captureStore.values())
    .reverse()
    .map(({ id, url, title, capturedAt, viewport, stats }) => ({
      id,
      url,
      title,
      capturedAt,
      viewport,
      stats,
    }));
  res.json({ captures: list });
});

app.get('/api/captures/:id', (req, res) => {
  const id = req.params.id;
  if (id.startsWith('site_')) {
    const site = siteStore.get(id);
    if (!site) {
      res.status(404).json({ error: `Site capture "${id}" not found.` });
      return;
    }
    res.json(site);
    return;
  }

  const doc = captureStore.get(id);
  if (!doc) {
    res.status(404).json({ error: `Capture "${id}" not found.` });
    return;
  }
  res.json(doc);
});

app.post('/api/discover', async (req, res) => {
  const { url, maxPages } = req.body as { url?: string; maxPages?: number };
  if (!url || typeof url !== 'string') {
    res.status(400).json({ error: 'Missing required "url" string.' });
    return;
  }

  try {
    const result = await discoverSiteRoutes(normalizeUrl(url), maxPages ?? 10);
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Route discovery failed';
    res.status(500).json({ error: message });
  }
});

app.post('/api/capture', async (req, res) => {
  const body = req.body as Partial<CaptureRequest>;
  if (!body?.url || typeof body.url !== 'string') {
    res.status(400).json({ error: 'Missing required "url" string in request body.' });
    return;
  }

  const url = normalizeUrl(body.url);

  try {
    console.log(`[capture] Starting capture for ${url}...`);
    const doc = await captureWebsite({
      url,
      viewport: body.viewport,
      fullPage: body.fullPage,
      includeAutoLayout: body.includeAutoLayout,
      maxNodes: body.maxNodes,
    });
    saveCapture(doc);
    console.log(
      `[capture] Done ${doc.id} (${doc.stats.totalNodes} nodes in ${doc.stats.durationMs}ms)`
    );
    res.json(doc);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown capture error';
    console.error(`[capture] Failed for ${url}:`, message);
    res.status(500).json({ error: message });
  }
});

app.post('/api/capture-site', async (req, res) => {
  const body = req.body as Partial<CaptureSiteRequest>;
  if (!body?.url || typeof body.url !== 'string') {
    res.status(400).json({ error: 'Missing required "url" string in request body.' });
    return;
  }

  const url = normalizeUrl(body.url);

  try {
    console.log(`[capture-site] Crawling & capturing ${url} (max ${body.maxPages ?? 6} pages)...`);
    const site = await captureSite({
      url,
      viewport: body.viewport,
      fullPage: body.fullPage,
      includeAutoLayout: body.includeAutoLayout,
      urls: body.urls,
      maxPages: body.maxPages,
    });
    saveSite(site);
    console.log(
      `[capture-site] Done ${site.id} (${site.pages.length} pages, ${site.totalNodes} nodes in ${site.durationMs}ms)`
    );
    res.json(site);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Site capture failed';
    console.error(`[capture-site] Failed for ${url}:`, message);
    res.status(500).json({ error: message });
  }
});

app.get('/api/desktop/targets', async (req, res) => {
  const port = Number(req.query.port) || 9222;
  try {
    const targets = await listDesktopTargets(port);
    res.json({ port, targets });
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : `No desktop app found on CDP port ${port}. Launch the app with --remote-debugging-port=${port}.`;
    res.status(502).json({ error: message });
  }
});

app.post('/api/desktop/launch', async (req, res) => {
  const { exePath, port } = req.body as { exePath?: string; port?: number };
  if (!exePath || typeof exePath !== 'string') {
    res.status(400).json({ error: 'Missing required "exePath" string.' });
    return;
  }

  try {
    console.log(`[desktop] Launching ${exePath} on CDP port ${port ?? 9222}...`);
    const result = await launchDesktopApp(exePath, port ?? 9222);
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to launch desktop app';
    res.status(500).json({ error: message });
  }
});

app.post('/api/desktop/capture', async (req, res) => {
  const body = req.body as DesktopCaptureRequest;
  try {
    console.log(`[desktop] Capturing live app window on CDP port ${body?.port ?? 9222}...`);
    const doc = await captureDesktopApp(body ?? {});
    saveCapture(doc);
    console.log(
      `[desktop] Done ${doc.id} "${doc.title}" (${doc.stats.totalNodes} nodes in ${doc.stats.durationMs}ms)`
    );
    res.json(doc);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Desktop capture failed';
    console.error('[desktop] Capture failed:', message);
    res.status(500).json({ error: message });
  }
});

app.post('/api/desktop/capture-tabs', async (req, res) => {
  const body = req.body as DesktopCaptureTabsRequest;
  try {
    console.log(
      `[desktop-tabs] Auto-capturing up to ${body?.maxTabs ?? 8} navbar tabs on CDP port ${body?.port ?? 9222}...`
    );
    const site = await captureDesktopAppTabs(body ?? {});
    saveSite(site);
    console.log(
      `[desktop-tabs] Done ${site.id} (${site.pages.length} tabs, ${site.totalNodes} nodes in ${site.durationMs}ms)`
    );
    res.json(site);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Desktop tabs capture failed';
    console.error('[desktop-tabs] Failed:', message);
    res.status(500).json({ error: message });
  }
});

app.get('/api/android/devices', async (_req, res) => {
  try {
    const devices = await listAndroidDevices();
    res.json({ devices });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to list ADB devices';
    res.status(500).json({ error: message });
  }
});

app.post('/api/android/capture', async (req, res) => {
  const body = req.body as AndroidCaptureRequest;
  try {
    console.log(
      `[android] Capturing Android screen (${body?.mode ?? 'auto'}) on ${body?.serial ?? 'default device'}...`
    );
    const doc = await captureAndroidApp(body ?? {});
    saveCapture(doc);
    console.log(
      `[android] Done ${doc.id} "${doc.title}" (${doc.stats.totalNodes} nodes in ${doc.stats.durationMs}ms)`
    );
    res.json(doc);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Android capture failed';
    console.error('[android] Capture failed:', message);
    res.status(500).json({ error: message });
  }
});

const server = app.listen(PORT, () => {
  console.log(`\n  YonkUI Capture Server running at http://localhost:${PORT}`);
  console.log(`  POST http://localhost:${PORT}/api/capture`);
  console.log(`  POST http://localhost:${PORT}/api/capture-site`);
  console.log(`  POST http://localhost:${PORT}/api/desktop/capture`);
  console.log(`  POST http://localhost:${PORT}/api/android/capture\n`);
});

process.on('SIGINT', async () => {
  await closeBrowser();
  server.close(() => process.exit(0));
});
process.on('SIGTERM', async () => {
  await closeBrowser();
  server.close(() => process.exit(0));
});
