import type {
  AutoLayoutConfig,
  DesignNode,
  Fill,
  GradientStop,
  RGBA,
  ShadowEffect,
  Stroke,
  TextStyle,
} from '@ui-figma/schema';

export interface ExtractOptions {
  maxNodes: number;
  includeAutoLayout: boolean;
  viewportWidth: number;
  viewportHeight: number;
  fullPage: boolean;
}

/**
 * Self-contained DOM + Computed CSS extractor executed inside Playwright's `page.evaluate`.
 * Do NOT reference external closures or imported runtime helpers inside this function.
 */
export function extractPageDesign(options: ExtractOptions): DesignNode {
  const SKIP_TAGS = new Set([
    'SCRIPT',
    'STYLE',
    'NOSCRIPT',
    'META',
    'LINK',
    'HEAD',
    'TITLE',
    'TEMPLATE',
    'AUDIO',
    'SOURCE',
    'TRACK',
    'BR',
    'WBR',
  ]);

  let idCounter = 0;
  let nodeCount = 0;
  const nextId = () => `n_${++idCounter}`;

  // Reusable 1x1 canvas for normalizing any CSS color (rgb, rgba, hsl, oklch, lab, etc.)
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = 1;
  colorCanvas.height = 1;
  const colorCtx = colorCanvas.getContext('2d', { willReadFrequently: true });

  function parseColor(cssColor: string | null | undefined, allowTransparent = false): RGBA | null {
    if (!cssColor || cssColor === 'none') return null;
    if (cssColor === 'transparent') {
      return allowTransparent ? { r: 0, g: 0, b: 0, a: 0 } : null;
    }

    // Fast path for rgb() / rgba()
    const rgbMatch = cssColor.match(
      /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i
    );
    if (rgbMatch) {
      let a = 1;
      if (rgbMatch[4] !== undefined) {
        a = rgbMatch[4].endsWith('%')
          ? parseFloat(rgbMatch[4]) / 100
          : parseFloat(rgbMatch[4]);
      }
      if (!allowTransparent && a <= 0.001) return null;
      return {
        r: Math.min(1, Math.max(0, parseFloat(rgbMatch[1]) / 255)),
        g: Math.min(1, Math.max(0, parseFloat(rgbMatch[2]) / 255)),
        b: Math.min(1, Math.max(0, parseFloat(rgbMatch[3]) / 255)),
        a: Math.min(1, Math.max(0, a)),
      };
    }

    if (!colorCtx) return null;
    colorCtx.clearRect(0, 0, 1, 1);
    colorCtx.fillStyle = 'rgba(0,0,0,0)';
    colorCtx.fillStyle = cssColor;
    colorCtx.fillRect(0, 0, 1, 1);
    const data = colorCtx.getImageData(0, 0, 1, 1).data;
    const a = data[3] / 255;
    if (!allowTransparent && a <= 0.001) return null;
    return {
      r: data[0] / 255,
      g: data[1] / 255,
      b: data[2] / 255,
      a,
    };
  }

  function parseLinearGradient(bgImage: string): Fill | null {
    const match = bgImage.match(/linear-gradient\((.+)\)/i);
    if (!match) return null;

    // Split top-level commas (ignoring commas inside rgb(...))
    const parts: string[] = [];
    let current = '';
    let depth = 0;
    for (const ch of match[1]) {
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      if (ch === ',' && depth === 0) {
        parts.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    if (current.trim()) parts.push(current.trim());
    if (parts.length < 2) return null;

    let angleDeg = 180;
    let startIdx = 0;
    const first = parts[0].toLowerCase();
    if (first.endsWith('deg')) {
      angleDeg = parseFloat(first);
      startIdx = 1;
    } else if (first.startsWith('to ')) {
      if (first.includes('right') && first.includes('bottom')) angleDeg = 135;
      else if (first.includes('left') && first.includes('bottom')) angleDeg = 225;
      else if (first.includes('right') && first.includes('top')) angleDeg = 45;
      else if (first.includes('left') && first.includes('top')) angleDeg = 315;
      else if (first.includes('right')) angleDeg = 90;
      else if (first.includes('left')) angleDeg = 270;
      else if (first.includes('top')) angleDeg = 0;
      else angleDeg = 180;
      startIdx = 1;
    }

    const rawStops = parts.slice(startIdx);
    const stops: GradientStop[] = [];
    rawStops.forEach((raw, idx) => {
      const stopMatch = raw.match(/(.+?)(?:\s+([\d.]+)%)?$/);
      if (!stopMatch) return;
      const color = parseColor(stopMatch[1].trim(), true);
      if (!color) return;
      const pos =
        stopMatch[2] !== undefined
          ? parseFloat(stopMatch[2]) / 100
          : rawStops.length > 1
            ? idx / (rawStops.length - 1)
            : 0;
      stops.push({ position: Math.min(1, Math.max(0, pos)), color });
    });

    if (stops.length < 2) return null;
    return { type: 'GRADIENT_LINEAR', angleDeg, stops };
  }

  function parseRadialGradient(bgImage: string): Fill | null {
    const match = bgImage.match(/radial-gradient\((.+)\)/i);
    if (!match) return null;

    const parts: string[] = [];
    let current = '';
    let depth = 0;
    for (const ch of match[1]) {
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      if (ch === ',' && depth === 0) {
        parts.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    if (current.trim()) parts.push(current.trim());
    if (parts.length < 2) return null;

    // Skip optional shape/position descriptor (e.g. "circle at 20% 30%", "ellipse at top")
    const firstLower = parts[0].toLowerCase();
    const hasShape =
      firstLower.includes('circle') ||
      firstLower.includes('ellipse') ||
      firstLower.includes('at ') ||
      firstLower.includes('closest-') ||
      firstLower.includes('farthest-');
    const rawStops = hasShape ? parts.slice(1) : parts;
    const stops: GradientStop[] = [];
    rawStops.forEach((raw, idx) => {
      const stopMatch = raw.match(/(.+?)(?:\s+([\d.]+)%)?$/);
      if (!stopMatch) return;
      const color = parseColor(stopMatch[1].trim(), true);
      if (!color) return;
      const pos =
        stopMatch[2] !== undefined
          ? parseFloat(stopMatch[2]) / 100
          : rawStops.length > 1
            ? idx / (rawStops.length - 1)
            : 0;
      stops.push({ position: Math.min(1, Math.max(0, pos)), color });
    });

    if (stops.length < 2) return null;
    return { type: 'GRADIENT_RADIAL', stops };
  }

  function parseFills(style: CSSStyleDeclaration): Fill[] {
    const fills: Fill[] = [];

    const bgColor = parseColor(style.backgroundColor);
    if (bgColor) {
      fills.push({ type: 'SOLID', color: bgColor });
    }

    const bgImage = style.backgroundImage;
    if (bgImage && bgImage !== 'none') {
      // In Figma, later fills paint ON TOP of earlier fills (opposite of CSS).
      // So push IMAGE first (bottom), then GRADIENT overlay on top!
      const urlMatch = bgImage.match(/url\(["']?([^"')]+)["']?\)/i);
      if (urlMatch && urlMatch[1]) {
        const bgSize = style.backgroundSize;
        fills.push({
          type: 'IMAGE',
          imageUrl: urlMatch[1],
          scaleMode: bgSize === 'contain' ? 'FIT' : 'FILL',
        });
      }
      if (bgImage.includes('radial-gradient')) {
        const rad = parseRadialGradient(bgImage);
        if (rad) fills.push(rad);
      }
      if (bgImage.includes('linear-gradient')) {
        const grad = parseLinearGradient(bgImage);
        if (grad) fills.push(grad);
      }
    }

    return fills;
  }

  function parsePseudoOverlayFills(el: Element): Fill[] {
    const extra: Fill[] = [];
    for (const pseudo of ['::before', '::after'] as const) {
      const ps = window.getComputedStyle(el, pseudo);
      if (!ps || ps.content === 'none' || ps.display === 'none' || ps.visibility === 'hidden') {
        continue;
      }
      const op = parseFloat(ps.opacity);
      if (Number.isFinite(op) && op <= 0.01) continue;
      if (ps.backgroundImage && ps.backgroundImage !== 'none') {
        const pf = parseFills(ps);
        for (const f of pf) {
          if (f.type === 'IMAGE' || f.type === 'GRADIENT_LINEAR') {
            extra.push(f);
          }
        }
      }
    }
    return extra;
  }

  function parseStrokes(style: CSSStyleDeclaration): Stroke[] {
    const top = style.borderTopStyle !== 'none' ? parseFloat(style.borderTopWidth) || 0 : 0;
    const right = style.borderRightStyle !== 'none' ? parseFloat(style.borderRightWidth) || 0 : 0;
    const bottom =
      style.borderBottomStyle !== 'none' ? parseFloat(style.borderBottomWidth) || 0 : 0;
    const left = style.borderLeftStyle !== 'none' ? parseFloat(style.borderLeftWidth) || 0 : 0;

    const maxW = Math.max(top, right, bottom, left);
    if (maxW <= 0) return [];

    const colorStr =
      top > 0
        ? style.borderTopColor
        : right > 0
          ? style.borderRightColor
          : bottom > 0
            ? style.borderBottomColor
            : style.borderLeftColor;

    const color = parseColor(colorStr);
    if (!color) return [];

    return [
      {
        color,
        weight: maxW,
        top,
        right,
        bottom,
        left,
      },
    ];
  }

  function parseCornerRadius(
    style: CSSStyleDeclaration,
    width: number,
    height: number
  ): [number, number, number, number] {
    const maxR = Math.min(width, height) / 2;
    const clamp = (val: string) => {
      if (!val) return 0;
      const n = parseFloat(val) || 0;
      if (val.endsWith('%')) {
        return Math.min(maxR, (n / 100) * Math.min(width, height));
      }
      return Math.min(maxR, Math.max(0, n));
    };
    return [
      clamp(style.borderTopLeftRadius),
      clamp(style.borderTopRightRadius),
      clamp(style.borderBottomRightRadius),
      clamp(style.borderBottomLeftRadius),
    ];
  }

  function parseShadows(style: CSSStyleDeclaration): ShadowEffect[] {
    const raw = style.boxShadow;
    if (!raw || raw === 'none') return [];

    const shadows: ShadowEffect[] = [];
    // Split shadows by top-level commas
    const parts: string[] = [];
    let current = '';
    let depth = 0;
    for (const ch of raw) {
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      if (ch === ',' && depth === 0) {
        parts.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    if (current.trim()) parts.push(current.trim());

    for (const part of parts) {
      const inset = /\binset\b/i.test(part);
      const colorMatch = part.match(/(rgba?\([^)]+\)|hsla?\([^)]+\)|#[0-9a-f]{3,8})/i);
      const color = parseColor(colorMatch ? colorMatch[1] : 'rgba(0,0,0,0.25)');
      if (!color) continue;

      const withoutColor = part
        .replace(/(rgba?\([^)]+\)|hsla?\([^)]+\)|#[0-9a-f]{3,8})/gi, '')
        .replace(/\binset\b/gi, '')
        .trim();
      const nums = withoutColor.match(/-?[\d.]+px/g)?.map((n) => parseFloat(n)) ?? [];
      if (nums.length < 2) continue;

      shadows.push({
        type: inset ? 'INNER_SHADOW' : 'DROP_SHADOW',
        color,
        offsetX: nums[0] ?? 0,
        offsetY: nums[1] ?? 0,
        radius: Math.max(0, nums[2] ?? 0),
        spread: nums[3] ?? 0,
      });
    }

    // Also capture CSS `filter: blur(Npx)` (used for ambient glow backgrounds)
    const filter = style.filter;
    if (filter && filter !== 'none') {
      const blurMatch = filter.match(/blur\(([\d.]+)px\)/i);
      if (blurMatch) {
        const radius = parseFloat(blurMatch[1]);
        if (radius > 0) {
          shadows.push({
            type: 'LAYER_BLUR',
            color: { r: 0, g: 0, b: 0, a: 1 },
            offsetX: 0,
            offsetY: 0,
            radius: Math.min(250, radius * 2),
            spread: 0,
          });
        }
      }
    }

    return shadows;
  }

  function parseAutoLayout(style: CSSStyleDeclaration): AutoLayoutConfig | undefined {
    if (!options.includeAutoLayout) return undefined;
    if (style.display !== 'flex' && style.display !== 'inline-flex') return undefined;

    const isColumn = style.flexDirection.startsWith('column');
    const gapStr = isColumn ? style.rowGap || style.gap : style.columnGap || style.gap;
    const gap = gapStr && gapStr !== 'normal' ? parseFloat(gapStr) || 0 : 0;

    const mapPrimary = (jc: string): AutoLayoutConfig['primaryAxisAlign'] => {
      if (jc === 'center') return 'CENTER';
      if (jc === 'flex-end' || jc === 'end') return 'MAX';
      if (jc === 'space-between') return 'SPACE_BETWEEN';
      return 'MIN';
    };

    const mapCounter = (ai: string): AutoLayoutConfig['counterAxisAlign'] => {
      if (ai === 'center') return 'CENTER';
      if (ai === 'flex-end' || ai === 'end') return 'MAX';
      return 'MIN';
    };

    return {
      direction: isColumn ? 'VERTICAL' : 'HORIZONTAL',
      gap: Math.max(0, Math.round(gap)),
      paddingTop: Math.max(0, Math.round(parseFloat(style.paddingTop) || 0)),
      paddingRight: Math.max(0, Math.round(parseFloat(style.paddingRight) || 0)),
      paddingBottom: Math.max(0, Math.round(parseFloat(style.paddingBottom) || 0)),
      paddingLeft: Math.max(0, Math.round(parseFloat(style.paddingLeft) || 0)),
      primaryAxisAlign: mapPrimary(style.justifyContent),
      counterAxisAlign: mapCounter(style.alignItems),
      wrap: style.flexWrap === 'wrap',
    };
  }

  function transformText(text: string, transform: string): string {
    if (transform === 'uppercase') return text.toUpperCase();
    if (transform === 'lowercase') return text.toLowerCase();
    if (transform === 'capitalize') {
      return text.replace(/\b\w/g, (c) => c.toUpperCase());
    }
    return text;
  }

  function buildTextStyle(characters: string, style: CSSStyleDeclaration): TextStyle {
    const fontFamily =
      style.fontFamily
        .split(',')[0]
        ?.replace(/['"]/g, '')
        .trim() || 'Inter';
    const fontSize = parseFloat(style.fontSize) || 14;
    const fontWeight = parseInt(style.fontWeight, 10) || 400;
    const lineHeight = parseFloat(style.lineHeight);
    const letterSpacing = parseFloat(style.letterSpacing);
    const color = parseColor(style.color) ?? { r: 0, g: 0, b: 0, a: 1 };

    let textAlign: TextStyle['textAlign'] = 'LEFT';
    if (style.textAlign === 'center') textAlign = 'CENTER';
    else if (style.textAlign === 'right' || style.textAlign === 'end') textAlign = 'RIGHT';
    else if (style.textAlign === 'justify') textAlign = 'JUSTIFIED';

    let textDecoration: TextStyle['textDecoration'] = 'NONE';
    if (style.textDecorationLine.includes('underline')) textDecoration = 'UNDERLINE';
    else if (style.textDecorationLine.includes('line-through')) textDecoration = 'STRIKETHROUGH';

    return {
      characters: transformText(characters, style.textTransform),
      fontFamily,
      fontSize: Math.round(fontSize * 100) / 100,
      fontWeight,
      fontStyle: style.fontStyle === 'italic' ? 'italic' : 'normal',
      lineHeightPx: Number.isFinite(lineHeight) ? Math.round(lineHeight * 100) / 100 : undefined,
      letterSpacingPx: Number.isFinite(letterSpacing)
        ? Math.round(letterSpacing * 100) / 100
        : undefined,
      textAlign,
      color,
      textDecoration,
    };
  }

  function friendlyName(el: Element): string {
    const tag = el.tagName.toLowerCase();
    const aria = el.getAttribute('aria-label');
    if (aria && aria.trim()) return `${tag} (${aria.trim().slice(0, 28)})`;
    const id = el.getAttribute('id');
    if (id && id.trim()) return `${tag}#${id.trim().slice(0, 24)}`;
    if (typeof el.className === 'string' && el.className.trim()) {
      const firstClass = el.className.trim().split(/\s+/)[0];
      if (firstClass && firstClass.length <= 28) return `${tag}.${firstClass}`;
    }
    return tag;
  }

  function serializeSvg(svgEl: SVGSVGElement, width: number, height: number, style: CSSStyleDeclaration): string {
    const clone = svgEl.cloneNode(true) as SVGSVGElement;
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('width', String(Math.max(1, Math.round(width))));
    clone.setAttribute('height', String(Math.max(1, Math.round(height))));
    if (!clone.getAttribute('viewBox') && svgEl.viewBox?.baseVal?.width) {
      const vb = svgEl.viewBox.baseVal;
      clone.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.width} ${vb.height}`);
    }
    const resolvedColor = style.color || '#000000';
    let html = clone.outerHTML;
    html = html.replace(/currentColor/gi, resolvedColor);
    return html;
  }

  const maxHeightLimit = options.fullPage
    ? Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0, options.viewportHeight)
    : options.viewportHeight;

  function walkElement(el: Element, parentAbsX: number, parentAbsY: number): DesignNode | null {
    if (nodeCount >= options.maxNodes) return null;
    if (SKIP_TAGS.has(el.tagName)) return null;

    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return null;

    const opacity = parseFloat(style.opacity);
    if (Number.isFinite(opacity) && opacity <= 0.001) return null;

    const rect = el.getBoundingClientRect();
    const absX = Math.round((rect.left + window.scrollX) * 100) / 100;
    const absY = Math.round((rect.top + window.scrollY) * 100) / 100;
    const width = Math.round(rect.width * 100) / 100;
    const height = Math.round(rect.height * 100) / 100;

    if (!options.fullPage && absY > maxHeightLimit + 100) return null;

    const relX = Math.round((absX - parentAbsX) * 100) / 100;
    const relY = Math.round((absY - parentAbsY) * 100) / 100;
    const parsedZ = parseInt(style.zIndex, 10);
    const zIndex = Number.isFinite(parsedZ) ? parsedZ : 0;

    // 1. SVG Element
    if (el.tagName.toLowerCase() === 'svg' && el instanceof SVGSVGElement) {
      if (width < 1 || height < 1) return null;
      nodeCount++;
      return {
        id: nextId(),
        name: friendlyName(el),
        tag: 'svg',
        type: 'SVG',
        x: relX,
        y: relY,
        absX,
        absY,
        width,
        height,
        opacity: Number.isFinite(opacity) ? opacity : 1,
        clipsContent: false,
        zIndex,
        fills: [],
        strokes: [],
        cornerRadius: [0, 0, 0, 0],
        effects: [],
        svgMarkup: serializeSvg(el, width, height, style),
        children: [],
      };
    }

    // 2. Image Element (with in-page canvas PNG conversion for WebP/AVIF/etc.)
    if (el.tagName === 'IMG') {
      if (width < 1 || height < 1) return null;
      const img = el as HTMLImageElement;
      const src = img.currentSrc || img.src;
      if (!src) return null;

      let imageBase64: string | undefined;
      try {
        if (img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
          const maxDim = 1400;
          const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
          const cw = Math.max(1, Math.round(img.naturalWidth * scale));
          const ch = Math.max(1, Math.round(img.naturalHeight * scale));
          const c = document.createElement('canvas');
          c.width = cw;
          c.height = ch;
          const ctx = c.getContext('2d');
          if (ctx) {
            ctx.drawImage(img, 0, 0, cw, ch);
            const dataUrl = c.toDataURL('image/png');
            const commaIdx = dataUrl.indexOf(',');
            if (commaIdx !== -1 && dataUrl.length < 2_500_000) {
              imageBase64 = dataUrl.slice(commaIdx + 1);
            }
          }
        }
      } catch {
        // Cross-origin tainted canvas: Node-side Playwright hydrator will fetch & convert it
      }

      nodeCount++;
      return {
        id: nextId(),
        name: img.alt?.trim() ? `img (${img.alt.trim().slice(0, 24)})` : friendlyName(el),
        tag: 'img',
        type: 'IMAGE',
        x: relX,
        y: relY,
        absX,
        absY,
        width,
        height,
        opacity: Number.isFinite(opacity) ? opacity : 1,
        clipsContent: true,
        fills: [
          {
            type: 'IMAGE',
            imageUrl: src,
            imageBase64,
            scaleMode: style.objectFit === 'cover' ? 'FILL' : 'FIT',
          },
        ],
        strokes: parseStrokes(style),
        cornerRadius: parseCornerRadius(style, width, height),
        effects: parseShadows(style),
        children: [],
      };
    }

    // 2b. Canvas Element
    if (el.tagName === 'CANVAS') {
      if (width < 1 || height < 1) return null;
      let imageBase64: string | undefined;
      try {
        const dataUrl = (el as HTMLCanvasElement).toDataURL('image/png');
        const commaIdx = dataUrl.indexOf(',');
        if (commaIdx !== -1 && dataUrl.length < 2_500_000) {
          imageBase64 = dataUrl.slice(commaIdx + 1);
        }
      } catch {
        // Ignore tainted canvas
      }
      if (!imageBase64) return null;
      nodeCount++;
      return {
        id: nextId(),
        name: friendlyName(el),
        tag: 'canvas',
        type: 'IMAGE',
        x: relX,
        y: relY,
        absX,
        absY,
        width,
        height,
        opacity: Number.isFinite(opacity) ? opacity : 1,
        clipsContent: true,
        fills: [{ type: 'IMAGE', imageBase64, scaleMode: 'FILL' }],
        strokes: parseStrokes(style),
        cornerRadius: parseCornerRadius(style, width, height),
        effects: parseShadows(style),
        children: [],
      };
    }

    // 2c. Video Element (capture current live video frame via canvas, fallback to poster)
    if (el.tagName === 'VIDEO') {
      if (width < 1 || height < 1) return null;
      const video = el as HTMLVideoElement;
      let imageBase64: string | undefined;
      try {
        if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
          const maxDim = 1400;
          const scale = Math.min(1, maxDim / Math.max(video.videoWidth, video.videoHeight));
          const cw = Math.max(1, Math.round(video.videoWidth * scale));
          const ch = Math.max(1, Math.round(video.videoHeight * scale));
          const c = document.createElement('canvas');
          c.width = cw;
          c.height = ch;
          const ctx = c.getContext('2d');
          if (ctx) {
            ctx.drawImage(video, 0, 0, cw, ch);
            const dataUrl = c.toDataURL('image/jpeg', 0.85);
            const commaIdx = dataUrl.indexOf(',');
            if (commaIdx !== -1 && dataUrl.length < 2_500_000) {
              imageBase64 = dataUrl.slice(commaIdx + 1);
            }
          }
        }
      } catch {
        // Cross-origin video frame tainted; will fall back to poster or Playwright element screenshot
      }

      const posterUrl = video.poster || undefined;
      nodeCount++;
      return {
        id: nextId(),
        name: friendlyName(el),
        tag: 'video',
        type: 'IMAGE',
        x: relX,
        y: relY,
        absX,
        absY,
        width,
        height,
        opacity: Number.isFinite(opacity) ? opacity : 1,
        clipsContent: true,
        zIndex,
        fills: imageBase64
          ? [{ type: 'IMAGE', imageBase64, scaleMode: style.objectFit === 'cover' ? 'FILL' : 'FIT' }]
          : posterUrl
            ? [{ type: 'IMAGE', imageUrl: posterUrl, scaleMode: style.objectFit === 'cover' ? 'FILL' : 'FIT' }]
            : [{ type: 'SOLID', color: { r: 0.06, g: 0.06, b: 0.08, a: 1 } }],
        strokes: parseStrokes(style),
        cornerRadius: parseCornerRadius(style, width, height),
        effects: parseShadows(style),
        children: [],
      };
    }

    // 2d. Iframe Element (e.g. YouTube / embedded video players -> screenshot hydrated by Playwright)
    if (el.tagName === 'IFRAME') {
      if (width < 10 || height < 10) return null;
      const iframe = el as HTMLIFrameElement;
      const src = iframe.src || '';
      const ytMatch = src.match(/youtube(?:-nocookie)?\.com\/embed\/([a-zA-Z0-9_-]{6,})/);
      const fallbackThumb = ytMatch
        ? `https://i.ytimg.com/vi/${ytMatch[1]}/maxresdefault.jpg`
        : undefined;
      nodeCount++;
      return {
        id: nextId(),
        name: friendlyName(el),
        tag: 'iframe',
        type: 'IMAGE',
        x: relX,
        y: relY,
        absX,
        absY,
        width,
        height,
        opacity: Number.isFinite(opacity) ? opacity : 1,
        clipsContent: true,
        zIndex,
        fills: fallbackThumb
          ? [{ type: 'IMAGE', imageUrl: fallbackThumb, scaleMode: 'FILL' }]
          : [{ type: 'SOLID', color: { r: 0.05, g: 0.05, b: 0.07, a: 1 } }],
        strokes: parseStrokes(style),
        cornerRadius: parseCornerRadius(style, width, height),
        effects: parseShadows(style),
        children: [],
      };
    }

    // 3. Input / Textarea placeholder or value text
    const isFormInput = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA';
    const fills = [...parseFills(style), ...parsePseudoOverlayFills(el)];
    const strokes = parseStrokes(style);
    const effects = parseShadows(style);
    const cornerRadius = parseCornerRadius(style, width, height);
    const autoLayout = parseAutoLayout(style);
    const isScrollContainer =
      style.overflow === 'auto' ||
      style.overflow === 'scroll' ||
      style.overflowY === 'auto' ||
      style.overflowY === 'scroll';

    const clipsContent = options.fullPage
      ? style.overflow === 'hidden' ||
        style.overflow === 'clip' ||
        style.overflowX === 'hidden' ||
        style.overflowY === 'hidden'
      : isScrollContainer ||
        style.overflow === 'hidden' ||
        style.overflow === 'clip' ||
        style.overflowX === 'hidden' ||
        style.overflowY === 'hidden';

    const effectiveHeight =
      options.fullPage && isScrollContainer && el.scrollHeight > height
        ? Math.min(el.scrollHeight, 18000)
        : height;

    const children: DesignNode[] = [];

    if (isFormInput) {
      const inputEl = el as HTMLInputElement | HTMLTextAreaElement;
      const val = inputEl.value || inputEl.placeholder;
      if (val && width > 0 && height > 0) {
        const padLeft = parseFloat(style.paddingLeft) || 8;
        const padTop = parseFloat(style.paddingTop) || 4;
        const padRight = parseFloat(style.paddingRight) || 8;
        const padBottom = parseFloat(style.paddingBottom) || 4;
        nodeCount++;
        children.push({
          id: nextId(),
          name: val.slice(0, 28),
          tag: '#text',
          type: 'TEXT',
          x: padLeft,
          y: padTop,
          absX: absX + padLeft,
          absY: absY + padTop,
          width: Math.max(1, width - padLeft - padRight),
          height: Math.max(1, height - padTop - padBottom),
          opacity: inputEl.value ? 1 : 0.55,
          clipsContent: false,
          fills: [],
          strokes: [],
          cornerRadius: [0, 0, 0, 0],
          effects: [],
          text: buildTextStyle(val, style),
          children: [],
        });
      }
    } else {
      // Walk child nodes (both Elements and Text nodes)
      for (const child of Array.from(el.childNodes)) {
        if (nodeCount >= options.maxNodes) break;

        if (child.nodeType === Node.TEXT_NODE) {
          const rawText = child.textContent ?? '';
          if (!rawText.trim()) continue;

          const fullRange = document.createRange();
          fullRange.selectNodeContents(child);
          const clientRects = Array.from(fullRange.getClientRects()).filter(
            (r) => r.width >= 0.5 && r.height >= 0.5
          );
          if (clientRects.length === 0) continue;

          // Single-line text: fast path
          if (clientRects.length === 1) {
            const cleaned = rawText.replace(/\s+/g, ' ').trim();
            if (!cleaned) continue;
            const textRect = clientRects[0];
            const tAbsX = Math.round((textRect.left + window.scrollX) * 100) / 100;
            const tAbsY = Math.round((textRect.top + window.scrollY) * 100) / 100;
            const tWidth = Math.round(textRect.width * 100) / 100;
            const tHeight = Math.round(textRect.height * 100) / 100;
            if (!options.fullPage && tAbsY > maxHeightLimit + 100) continue;

            nodeCount++;
            children.push({
              id: nextId(),
              name: cleaned.slice(0, 32),
              tag: '#text',
              type: 'TEXT',
              x: Math.round((tAbsX - absX) * 100) / 100,
              y: Math.round((tAbsY - absY) * 100) / 100,
              absX: tAbsX,
              absY: tAbsY,
              width: tWidth,
              height: tHeight,
              opacity: 1,
              clipsContent: false,
              fills: [],
              strokes: [],
              cornerRadius: [0, 0, 0, 0],
              effects: [],
              text: buildTextStyle(cleaned, style),
              children: [],
            });
          } else {
            // Multi-line inline text: split into individual visual lines so inline badges never overlap
            const lineBuckets: Array<{
              top: number;
              left: number;
              right: number;
              bottom: number;
              text: string;
            }> = [];

            // Tokenize into words + spaces to measure each token's line quickly
            const tokenRegex = /\S+\s*/g;
            let match: RegExpExecArray | null;
            const tokenRange = document.createRange();

            while ((match = tokenRegex.exec(rawText)) !== null) {
              const startOffset = match.index;
              const endOffset = startOffset + match[0].length;
              tokenRange.setStart(child, startOffset);
              tokenRange.setEnd(child, endOffset);
              const r = tokenRange.getBoundingClientRect();
              if (r.width < 0.5 || r.height < 0.5) continue;

              const existing = lineBuckets.find((b) => Math.abs(b.top - r.top) < Math.max(4, r.height * 0.45));
              if (existing) {
                existing.left = Math.min(existing.left, r.left);
                existing.right = Math.max(existing.right, r.right);
                existing.bottom = Math.max(existing.bottom, r.bottom);
                existing.text += match[0];
              } else {
                lineBuckets.push({
                  top: r.top,
                  left: r.left,
                  right: r.right,
                  bottom: r.bottom,
                  text: match[0],
                });
              }
            }

            for (const line of lineBuckets) {
              if (nodeCount >= options.maxNodes) break;
              const cleaned = line.text.replace(/\s+/g, ' ').trim();
              if (!cleaned) continue;

              const tAbsX = Math.round((line.left + window.scrollX) * 100) / 100;
              const tAbsY = Math.round((line.top + window.scrollY) * 100) / 100;
              const tWidth = Math.round((line.right - line.left) * 100) / 100;
              const tHeight = Math.round((line.bottom - line.top) * 100) / 100;
              if (!options.fullPage && tAbsY > maxHeightLimit + 100) continue;

              nodeCount++;
              children.push({
                id: nextId(),
                name: cleaned.slice(0, 32),
                tag: '#text',
                type: 'TEXT',
                x: Math.round((tAbsX - absX) * 100) / 100,
                y: Math.round((tAbsY - absY) * 100) / 100,
                absX: tAbsX,
                absY: tAbsY,
                width: Math.max(1, tWidth),
                height: Math.max(1, tHeight),
                opacity: 1,
                clipsContent: false,
                fills: [],
                strokes: [],
                cornerRadius: [0, 0, 0, 0],
                effects: [],
                text: buildTextStyle(cleaned, style),
                children: [],
              });
            }
          }
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          const childNode = walkElement(child as Element, absX, absY);
          if (childNode) children.push(childNode);
        }
      }
    }

    const hasVisuals = fills.length > 0 || strokes.length > 0 || effects.length > 0;
    if (!hasVisuals && children.length === 0) return null;
    if (width < 1 && height < 1 && children.length === 0) return null;

    // Stably sort children by CSS z-index so overlapping cards/carousels/modals stack accurately
    if (children.some((c) => (c.zIndex ?? 0) !== 0)) {
      children.sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));
    }

    // Flatten purely structural single-child wrapper with no visual styling or autoLayout
    if (
      !hasVisuals &&
      !autoLayout &&
      !clipsContent &&
      zIndex === 0 &&
      (opacity === 1 || !Number.isFinite(opacity)) &&
      children.length === 1 &&
      el.tagName !== 'BODY'
    ) {
      const only = children[0];
      return {
        ...only,
        x: Math.round((only.absX - parentAbsX) * 100) / 100,
        y: Math.round((only.absY - parentAbsY) * 100) / 100,
      };
    }

    nodeCount++;
    return {
      id: nextId(),
      name: friendlyName(el),
      tag: el.tagName.toLowerCase(),
      type: children.length === 0 && hasVisuals ? 'RECTANGLE' : 'FRAME',
      x: relX,
      y: relY,
      absX,
      absY,
      width: Math.max(1, width),
      height: Math.max(1, effectiveHeight),
      opacity: Number.isFinite(opacity) ? opacity : 1,
      clipsContent,
      zIndex,
      fills,
      strokes,
      cornerRadius,
      effects,
      autoLayout,
      children,
    };
  }

  const body = document.body;
  const htmlStyle = window.getComputedStyle(document.documentElement);
  const bodyStyle = window.getComputedStyle(body);

  const rootBg =
    parseColor(bodyStyle.backgroundColor) ??
    parseColor(htmlStyle.backgroundColor) ?? { r: 1, g: 1, b: 1, a: 1 };

  const rootExtraFills = [
    ...parseFills(htmlStyle).filter((f) => f.type !== 'SOLID'),
    ...parseFills(bodyStyle).filter((f) => f.type !== 'SOLID'),
    ...parsePseudoOverlayFills(body),
  ];

  const rootHeight = options.fullPage
    ? Math.max(
        document.documentElement.scrollHeight,
        body.scrollHeight,
        options.viewportHeight
      )
    : options.viewportHeight;

  const rootChildren: DesignNode[] = [];
  for (const child of Array.from(body.children)) {
    const node = walkElement(child, 0, 0);
    if (node) rootChildren.push(node);
  }
  if (rootChildren.some((c) => (c.zIndex ?? 0) !== 0)) {
    rootChildren.sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));
  }

  // If fullPage is true and an inner scroll container is taller than body.scrollHeight, expand root to fit
  let finalRootHeight = rootHeight;
  if (options.fullPage) {
    for (const c of rootChildren) {
      const bottom = c.y + c.height;
      if (bottom > finalRootHeight && bottom < 20000) {
        finalRootHeight = Math.ceil(bottom);
      }
    }
  }

  return {
    id: 'root',
    name: document.title?.trim() || window.location.hostname || 'Page',
    tag: 'body',
    type: 'FRAME',
    x: 0,
    y: 0,
    absX: 0,
    absY: 0,
    width: options.viewportWidth,
    height: finalRootHeight,
    opacity: 1,
    clipsContent: true,
    fills: [{ type: 'SOLID', color: rootBg }, ...rootExtraFills],
    strokes: [],
    cornerRadius: [0, 0, 0, 0],
    effects: [],
    children: rootChildren,
  };
}
