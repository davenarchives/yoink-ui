import {
  rgbaToHex,
  type CaptureStats,
  type DesignDocument,
  type DesignNode,
  type RGBA,
  type StyleGuide,
} from '@ui-figma/schema';
import { extractPageDesign } from '../../capture-server/src/extractor';

function collectStats(root: DesignNode, durationMs: number): CaptureStats {
  const stats: CaptureStats = {
    totalNodes: 0,
    frameNodes: 0,
    textNodes: 0,
    imageNodes: 0,
    svgNodes: 0,
    durationMs,
  };
  function visit(n: DesignNode) {
    stats.totalNodes++;
    if (n.type === 'FRAME' || n.type === 'RECTANGLE') stats.frameNodes++;
    else if (n.type === 'TEXT') stats.textNodes++;
    else if (n.type === 'IMAGE') stats.imageNodes++;
    else if (n.type === 'SVG') stats.svgNodes++;
    for (const c of n.children) visit(c);
  }
  visit(root);
  return stats;
}

function colorDist(a: RGBA, b: RGBA): number {
  return Math.sqrt((a.r - b.r) ** 2 + (a.g - b.g) ** 2 + (a.b - b.b) ** 2);
}

function buildStyleGuide(
  siteName: string,
  url: string,
  root: DesignNode,
  logo: { logoSvg?: string; logoBase64?: string }
): StyleGuide {
  const colorMap = new Map<string, { hex: string; rgba: RGBA; count: number }>();
  const fontMap = new Map<string, { family: string; weights: Set<number>; count: number }>();

  function addColor(rgba: RGBA, weight = 1) {
    if (rgba.a < 0.25) return;
    const hex = rgbaToHex(rgba);
    const cur = colorMap.get(hex);
    if (cur) cur.count += weight;
    else colorMap.set(hex, { hex, rgba: { ...rgba, a: 1 }, count: weight });
  }

  function visit(n: DesignNode) {
    for (const f of n.fills) {
      if (f.type === 'SOLID') addColor(f.color, 2);
    }
    if (n.text) {
      addColor(n.text.color, 1);
      const fam = n.text.fontFamily;
      const cur = fontMap.get(fam);
      if (cur) {
        cur.count++;
        cur.weights.add(n.text.fontWeight);
      } else {
        fontMap.set(fam, { family: fam, weights: new Set([n.text.fontWeight]), count: 1 });
      }
    }
    for (const c of n.children) visit(c);
  }
  visit(root);

  const sorted = Array.from(colorMap.values()).sort((a, b) => b.count - a.count);
  const colors: typeof sorted = [];
  for (const c of sorted) {
    if (colors.length >= 5) break;
    if (colors.every((p) => colorDist(p.rgba, c.rgba) >= 0.14)) colors.push(c);
  }
  for (const c of sorted) {
    if (colors.length >= 5) break;
    if (!colors.includes(c)) colors.push(c);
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
    colors,
    fonts,
    logoSvg: logo.logoSvg,
    logoBase64: logo.logoBase64,
  };
}

function extractLogoInPage(): { logoSvg?: string; logoBase64?: string } {
  const imgs = Array.from(
    document.querySelectorAll(
      'header img[alt*="logo" i], header img[class*="logo" i], nav img[alt*="logo" i], img[alt*="logo" i], header img, nav img'
    )
  ) as HTMLImageElement[];

  for (const img of imgs) {
    const r = img.getBoundingClientRect();
    if (r.width < 12 || r.height < 12 || r.width > 260) continue;
    try {
      if (img.complete && img.naturalWidth > 0) {
        const s = Math.min(1, 256 / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.naturalWidth * s));
        c.height = Math.max(1, Math.round(img.naturalHeight * s));
        const ctx = c.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, c.width, c.height);
          const out = c.toDataURL('image/png');
          const idx = out.indexOf(',');
          if (idx !== -1) return { logoBase64: out.slice(idx + 1) };
        }
      }
    } catch {
      // Cross-origin tainted; try next
    }
  }

  const svgs = Array.from(
    document.querySelectorAll(
      'header svg[class*="logo" i], nav svg[class*="logo" i], header a svg, nav a svg, header svg, nav svg'
    )
  ) as SVGSVGElement[];
  for (const svg of svgs) {
    const r = svg.getBoundingClientRect();
    if (r.width >= 16 && r.width <= 220 && r.height >= 16 && r.height <= 220) {
      const clone = svg.cloneNode(true) as SVGSVGElement;
      clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      const color = window.getComputedStyle(svg).color || '#111111';
      return { logoSvg: clone.outerHTML.replace(/currentColor/gi, color) };
    }
  }
  return {};
}

async function hydrateInPageImages(root: DesignNode): Promise<void> {
  const targets: Array<{ url: string; fill: Extract<DesignNode['fills'][number], { type: 'IMAGE' }> }> = [];
  function collect(n: DesignNode) {
    for (const f of n.fills) {
      if (f.type === 'IMAGE' && f.imageUrl && !f.imageBase64) {
        if (f.imageUrl.startsWith('data:image/') && f.imageUrl.includes(';base64,')) {
          f.imageBase64 = f.imageUrl.slice(f.imageUrl.indexOf(',') + 1);
        } else {
          targets.push({ url: f.imageUrl, fill: f });
        }
      }
    }
    for (const c of n.children) collect(c);
  }
  collect(root);

  const uniqueUrls = Array.from(new Set(targets.map((t) => t.url))).slice(0, 60);
  const cache = new Map<string, string>();

  await Promise.all(
    uniqueUrls.map(async (url) => {
      try {
        const res = await fetch(url, { mode: 'cors' });
        if (!res.ok) return;
        const blob = await res.blob();
        const bitmap = await createImageBitmap(blob);
        const s = Math.min(1, 1200 / Math.max(bitmap.width, bitmap.height));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(bitmap.width * s));
        c.height = Math.max(1, Math.round(bitmap.height * s));
        const ctx = c.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(bitmap, 0, 0, c.width, c.height);
        const out = c.toDataURL('image/png');
        const idx = out.indexOf(',');
        if (idx !== -1 && out.length < 2_000_000) {
          cache.set(url, out.slice(idx + 1));
        }
      } catch {
        // Cross-origin without CORS headers; skipped gracefully in pure-browser mode
      }
    })
  );

  for (const t of targets) {
    const b64 = cache.get(t.url);
    if (b64) t.fill.imageBase64 = b64;
  }
}

declare global {
  interface Window {
    __yoinkuiExtract?: (opts: {
      fullPage: boolean;
      includeAutoLayout: boolean;
    }) => Promise<DesignDocument>;
  }
}

window.__yoinkuiExtract = async (opts) => {
  const start = Date.now();
  const prevScrollX = window.scrollX;
  const prevScrollY = window.scrollY;
  window.scrollTo(0, 0);

  const viewportWidth = Math.max(320, window.innerWidth);
  const viewportHeight = Math.max(400, window.innerHeight);

  const root = extractPageDesign({
    maxNodes: 2500,
    includeAutoLayout: opts.includeAutoLayout,
    viewportWidth,
    viewportHeight,
    fullPage: opts.fullPage,
  });

  await hydrateInPageImages(root);
  const logo = extractLogoInPage();
  const title = document.title?.trim() || window.location.hostname || 'Page';
  const durationMs = Date.now() - start;

  window.scrollTo(prevScrollX, prevScrollY);

  return {
    id: `ext_${Math.random().toString(36).slice(2, 10)}`,
    url: window.location.href,
    path: window.location.pathname || '/',
    title,
    capturedAt: new Date().toISOString(),
    viewport: {
      width: viewportWidth,
      height: viewportHeight,
      preset: viewportWidth <= 500 ? 'mobile' : viewportWidth <= 900 ? 'tablet' : 'desktop',
    },
    root,
    stats: collectStats(root, durationMs),
    styleGuide: buildStyleGuide(title, window.location.href, root, logo),
  };
};
