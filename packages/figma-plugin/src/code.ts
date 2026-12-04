import type {
  DesignDocument,
  DesignNode,
  Fill,
  RGBA,
  ShadowEffect,
  SiteDocument,
  Stroke,
  StyleGuide,
} from '@ui-figma/schema';

figma.showUI(__html__, { width: 410, height: 610, themeColors: true });

const SETTINGS_KEY = 'yoinkui_settings_v1';

interface PluginSettings {
  serverUrl?: string;
  lastUrl?: string;
  lastExePath?: string;
  cdpPort?: string;
  includeStyleGuide?: boolean;
  applyAutoLayout?: boolean;
}

interface PluginMessage {
  type: 'import-design' | 'import-site' | 'load-settings' | 'save-settings';
  doc?: DesignDocument;
  site?: SiteDocument;
  applyAutoLayout?: boolean;
  includeStyleGuide?: boolean;
  settings?: PluginSettings;
}

const fontCache = new Map<string, FontName>();

/** Pure-JS base64 decoder (Figma main sandbox does not guarantee `atob`). */
function decodeBase64(base64: string): Uint8Array {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = base64.replace(/[^A-Za-z0-9+/=]/g, '');
  const len = clean.length;
  let pad = 0;
  if (clean.endsWith('==')) pad = 2;
  else if (clean.endsWith('=')) pad = 1;

  const byteLen = (len * 3) / 4 - pad;
  const bytes = new Uint8Array(byteLen);
  let p = 0;

  for (let i = 0; i < len; i += 4) {
    const a = chars.indexOf(clean[i]);
    const b = chars.indexOf(clean[i + 1]);
    const c = chars.indexOf(clean[i + 2]);
    const d = chars.indexOf(clean[i + 3]);

    const n = (a << 18) | (b << 12) | ((c & 63) << 6) | (d & 63);
    if (p < byteLen) bytes[p++] = (n >> 16) & 255;
    if (p < byteLen) bytes[p++] = (n >> 8) & 255;
    if (p < byteLen) bytes[p++] = n & 255;
  }
  return bytes;
}

function mapFontStyle(weight: number, isItalic: boolean): string[] {
  const base =
    weight >= 800
      ? ['Extra Bold', 'ExtraBold', 'Black', 'Bold']
      : weight >= 700
        ? ['Bold', 'Semi Bold', 'SemiBold']
        : weight >= 600
          ? ['Semi Bold', 'SemiBold', 'Medium', 'Bold']
          : weight >= 500
            ? ['Medium', 'Regular']
            : weight <= 300
              ? ['Light', 'Regular']
              : ['Regular'];

  if (!isItalic) return base;
  return [...base.map((s) => `${s} Italic`), ...base];
}

async function resolveFont(
  family: string,
  weight: number,
  fontStyle: 'normal' | 'italic'
): Promise<FontName> {
  const key = `${family}|${weight}|${fontStyle}`;
  const cached = fontCache.get(key);
  if (cached) return cached;

  const styles = mapFontStyle(weight, fontStyle === 'italic');
  const familiesToTry = [family, 'Inter', 'Roboto'];

  for (const fam of familiesToTry) {
    for (const style of styles) {
      try {
        const candidate: FontName = { family: fam, style };
        await figma.loadFontAsync(candidate);
        fontCache.set(key, candidate);
        return candidate;
      } catch {
        // Try next candidate
      }
    }
  }

  const fallback: FontName = { family: 'Inter', style: 'Regular' };
  await figma.loadFontAsync(fallback);
  fontCache.set(key, fallback);
  return fallback;
}

function toRgb(c: RGBA): RGB {
  return { r: c.r, g: c.g, b: c.b };
}

function linearGradientTransform(angleDeg: number): Transform {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return [
    [cos, sin, 0.5 - 0.5 * cos - 0.5 * sin],
    [-sin, cos, 0.5 + 0.5 * sin - 0.5 * cos],
  ];
}

function convertFills(fills: Fill[]): Paint[] {
  const paints: Paint[] = [];

  for (const fill of fills) {
    if (fill.type === 'SOLID') {
      paints.push({
        type: 'SOLID',
        color: toRgb(fill.color),
        opacity: fill.color.a,
      });
    } else if (fill.type === 'GRADIENT_LINEAR' && fill.stops.length >= 2) {
      paints.push({
        type: 'GRADIENT_LINEAR',
        gradientTransform: linearGradientTransform(fill.angleDeg),
        gradientStops: fill.stops.map((s) => ({
          position: s.position,
          color: { r: s.color.r, g: s.color.g, b: s.color.b, a: s.color.a },
        })),
      });
    } else if (fill.type === 'GRADIENT_RADIAL' && fill.stops.length >= 2) {
      paints.push({
        type: 'GRADIENT_RADIAL',
        gradientTransform: [
          [1, 0, 0],
          [0, 1, 0],
        ],
        gradientStops: fill.stops.map((s) => ({
          position: s.position,
          color: { r: s.color.r, g: s.color.g, b: s.color.b, a: s.color.a },
        })),
      });
    } else if (fill.type === 'IMAGE' && fill.imageBase64) {
      try {
        const bytes = decodeBase64(fill.imageBase64);
        const image = figma.createImage(bytes);
        paints.push({
          type: 'IMAGE',
          imageHash: image.hash,
          scaleMode: fill.scaleMode ?? 'FILL',
        });
      } catch {
        // Skip undecodable image instead of covering posters with an opaque gray box
      }
    }
  }

  return paints;
}

function convertEffects(effects: ShadowEffect[]): Effect[] {
  return effects.map((e) => {
    if (e.type === 'LAYER_BLUR') {
      return {
        type: 'LAYER_BLUR',
        radius: e.radius,
        visible: true,
      } as BlurEffect;
    }
    return {
      type: e.type,
      color: { r: e.color.r, g: e.color.g, b: e.color.b, a: e.color.a },
      offset: { x: e.offsetX, y: e.offsetY },
      radius: e.radius,
      spread: e.spread,
      visible: true,
      blendMode: 'NORMAL',
    };
  });
}

function applyStrokes(target: GeometryMixin & IndividualStrokesMixin, strokes: Stroke[]) {
  if (strokes.length === 0) return;
  const s = strokes[0];
  target.strokes = [
    {
      type: 'SOLID',
      color: toRgb(s.color),
      opacity: s.color.a,
    },
  ];
  target.strokeWeight = s.weight;
  if (
    s.top !== undefined &&
    s.right !== undefined &&
    s.bottom !== undefined &&
    s.left !== undefined
  ) {
    target.strokeTopWeight = s.top;
    target.strokeRightWeight = s.right;
    target.strokeBottomWeight = s.bottom;
    target.strokeLeftWeight = s.left;
  }
}

function applyCornerRadius(
  target: RectangleCornerMixin,
  radius: [number, number, number, number]
) {
  const [tl, tr, br, bl] = radius;
  if (tl > 0) target.topLeftRadius = tl;
  if (tr > 0) target.topRightRadius = tr;
  if (br > 0) target.bottomRightRadius = br;
  if (bl > 0) target.bottomLeftRadius = bl;
}

async function buildFigmaNode(
  node: DesignNode,
  applyAutoLayout: boolean,
  counter: { created: number; total: number }
): Promise<SceneNode | null> {
  const safeW = Math.max(1, node.width);
  const safeH = Math.max(1, node.height);

  counter.created++;
  if (counter.created % 25 === 0) {
    figma.ui.postMessage({
      type: 'progress',
      created: counter.created,
      total: counter.total,
    });
  }

  // 1. SVG Node
  if (node.type === 'SVG' && node.svgMarkup) {
    try {
      const svgFrame = figma.createNodeFromSvg(node.svgMarkup);
      svgFrame.name = node.name;
      svgFrame.x = node.x;
      svgFrame.y = node.y;
      svgFrame.resize(safeW, safeH);
      svgFrame.opacity = node.opacity;
      return svgFrame;
    } catch {
      const fallback = figma.createRectangle();
      fallback.name = `${node.name} (svg fallback)`;
      fallback.x = node.x;
      fallback.y = node.y;
      fallback.resize(safeW, safeH);
      fallback.fills = [{ type: 'SOLID', color: { r: 0.85, g: 0.85, b: 0.9 } }];
      return fallback;
    }
  }

  // 2. Text Node
  if (node.type === 'TEXT' && node.text) {
    const t = node.text;
    const textNode = figma.createText();
    const fontName = await resolveFont(t.fontFamily, t.fontWeight, t.fontStyle);
    textNode.fontName = fontName;
    textNode.name = node.name;
    textNode.characters = t.characters;
    textNode.fontSize = Math.max(1, t.fontSize);
    textNode.fills = [
      {
        type: 'SOLID',
        color: toRgb(t.color),
        opacity: t.color.a,
      },
    ];
    textNode.textAlignHorizontal = t.textAlign;
    if (t.lineHeightPx && t.lineHeightPx > 0) {
      textNode.lineHeight = { unit: 'PIXELS', value: t.lineHeightPx };
    }
    if (t.letterSpacingPx && Math.abs(t.letterSpacingPx) > 0.01) {
      textNode.letterSpacing = { unit: 'PIXELS', value: t.letterSpacingPx };
    }
    if (t.textDecoration && t.textDecoration !== 'NONE') {
      textNode.textDecoration = t.textDecoration;
    }

    textNode.x = node.x;
    textNode.y = node.y;

    // Single-line text nodes use WIDTH_AND_HEIGHT so font metric differences don't cause unwanted wrapping
    const isSingleLine = safeH <= (t.lineHeightPx || t.fontSize * 1.4) * 1.45;
    if (isSingleLine) {
      textNode.textAutoResize = 'WIDTH_AND_HEIGHT';
    } else {
      textNode.textAutoResize = 'HEIGHT';
      textNode.resize(Math.max(4, safeW + 4), safeH);
    }

    textNode.opacity = node.opacity;
    return textNode;
  }

  // 3. Image or leaf Rectangle
  if (node.type === 'IMAGE' || node.type === 'RECTANGLE') {
    const rect = figma.createRectangle();
    rect.name = node.name;
    rect.x = node.x;
    rect.y = node.y;
    rect.resize(safeW, safeH);
    rect.opacity = node.opacity;
    rect.fills = convertFills(node.fills);
    applyStrokes(rect, node.strokes);
    applyCornerRadius(rect, node.cornerRadius);
    if (node.effects.length > 0) {
      rect.effects = convertEffects(node.effects);
    }
    return rect;
  }

  // 4. Frame Container
  const frame = figma.createFrame();
  frame.name = node.name;
  frame.x = node.x;
  frame.y = node.y;
  frame.resize(safeW, safeH);
  frame.opacity = node.opacity;
  frame.clipsContent = node.clipsContent;
  frame.fills = convertFills(node.fills);
  applyStrokes(frame, node.strokes);
  applyCornerRadius(frame, node.cornerRadius);
  if (node.effects.length > 0) {
    frame.effects = convertEffects(node.effects);
  }

  for (const child of node.children) {
    const built = await buildFigmaNode(child, applyAutoLayout, counter);
    if (built) {
      frame.appendChild(built);
    }
  }

  if (applyAutoLayout && node.autoLayout && frame.children.length > 0) {
    frame.layoutMode = node.autoLayout.direction;
    frame.itemSpacing = node.autoLayout.gap;
    frame.paddingTop = node.autoLayout.paddingTop;
    frame.paddingRight = node.autoLayout.paddingRight;
    frame.paddingBottom = node.autoLayout.paddingBottom;
    frame.paddingLeft = node.autoLayout.paddingLeft;
    frame.primaryAxisAlignItems = node.autoLayout.primaryAxisAlign;
    frame.counterAxisAlignItems = node.autoLayout.counterAxisAlign;
    frame.primaryAxisSizingMode = 'FIXED';
    frame.counterAxisSizingMode = 'FIXED';
  }

  return frame;
}

/**
 * Picks a soft editorial background tint from the app's most vibrant detected color
 * (blended 82% toward white so dark ink text always has crisp contrast).
 */
function pickSoftSurfaceTint(guide: StyleGuide): RGB {
  let best: RGBA | null = null;
  let bestSat = 0;
  for (const c of guide.colors) {
    const max = Math.max(c.rgba.r, c.rgba.g, c.rgba.b);
    const min = Math.min(c.rgba.r, c.rgba.g, c.rgba.b);
    const sat = max === 0 ? 0 : (max - min) / max;
    if (sat > bestSat && max > 0.25) {
      bestSat = sat;
      best = c.rgba;
    }
  }
  if (!best || bestSat < 0.2) {
    return { r: 0.96, g: 0.955, b: 0.945 };
  }
  return {
    r: 0.82 + best.r * 0.18,
    g: 0.82 + best.g * 0.18,
    b: 0.82 + best.b * 0.18,
  };
}

/**
 * Builds the 1132 × 711 editorial Brand & Style Guide card:
 * - Top-Left: Fonts (Main Font title, Aa-Zz in main font, 0-9 in secondary font)
 * - Bottom-Left: Logo on a 7×7 construction grid
 * - Top-Right: Colors (white rounded tray with 5 swatches + #HEX labels)
 * - Bottom-Right: Optional framed App Prototype preview
 */
async function buildStyleGuideCard(guide: StyleGuide): Promise<FrameNode> {
  const CARD_W = 1132;
  const CARD_H = 711;
  const INK: RGB = { r: 0.05, g: 0.05, b: 0.07 };

  const card = figma.createFrame();
  card.name = 'Style Guide';
  card.resize(CARD_W, CARD_H);
  card.clipsContent = true;
  card.fills = [{ type: 'SOLID', color: pickSoftSurfaceTint(guide) }];

  const primaryFamily = guide.fonts[0]?.family || 'Inter';
  const secondaryFamily = guide.fonts[1]?.family || primaryFamily;

  const mainBold = await resolveFont(primaryFamily, 700, 'normal');
  const mainRegular = await resolveFont(primaryFamily, 400, 'normal');
  const secondaryRegular = await resolveFont(secondaryFamily, 400, 'normal');
  const uiLabelFont = await resolveFont('Inter', 400, 'normal');

  // ── Top-Left: Fonts ──────────────────────────────────────────────────
  const fontsHeading = figma.createText();
  fontsHeading.name = 'Fonts Label';
  fontsHeading.fontName = uiLabelFont;
  fontsHeading.characters = 'Fonts';
  fontsHeading.fontSize = 22;
  fontsHeading.fills = [{ type: 'SOLID', color: INK }];
  fontsHeading.x = 60;
  fontsHeading.y = 56;
  card.appendChild(fontsHeading);

  const mainFontTitle = figma.createText();
  mainFontTitle.name = 'Main Font';
  mainFontTitle.fontName = mainBold;
  mainFontTitle.characters = primaryFamily;
  mainFontTitle.fontSize = 86;
  mainFontTitle.fills = [{ type: 'SOLID', color: INK }];
  mainFontTitle.x = 58;
  mainFontTitle.y = 96;
  card.appendChild(mainFontTitle);

  const alphaText = figma.createText();
  alphaText.name = 'Alphabet (Main Font)';
  alphaText.fontName = mainRegular;
  alphaText.characters =
    'Aa Bb Cc Dd Ee Ff Gg Hh Ii Jj Kk\nLl Mm Nn Oo Pp Qq Rr Ss Tt Uu\nVv Ww Xx Yy Zz';
  alphaText.fontSize = 24;
  alphaText.lineHeight = { unit: 'PIXELS', value: 33 };
  alphaText.fills = [{ type: 'SOLID', color: INK }];
  alphaText.x = 60;
  alphaText.y = 206;
  card.appendChild(alphaText);

  const digitsText = figma.createText();
  digitsText.name = `Numbers (${secondaryFamily})`;
  digitsText.fontName = secondaryRegular;
  digitsText.characters = '0 1 2 3 4 5 6 7 8 9';
  digitsText.fontSize = 24;
  digitsText.letterSpacing = { unit: 'PIXELS', value: 2 };
  digitsText.fills = [{ type: 'SOLID', color: INK }];
  digitsText.x = 60;
  digitsText.y = 324;
  card.appendChild(digitsText);

  // ── Bottom-Left: Logo + 7×7 Construction Grid ────────────────────────
  const logoHeading = figma.createText();
  logoHeading.name = 'Logo Label';
  logoHeading.fontName = uiLabelFont;
  logoHeading.characters = 'Logo';
  logoHeading.fontSize = 22;
  logoHeading.fills = [{ type: 'SOLID', color: INK }];
  logoHeading.x = 60;
  logoHeading.y = 388;
  card.appendChild(logoHeading);

  const GRID_SIZE = 240;
  const GRID_CELLS = 7;
  const logoBox = figma.createFrame();
  logoBox.name = 'Logo Grid';
  logoBox.resize(GRID_SIZE, GRID_SIZE);
  logoBox.x = 60;
  logoBox.y = 432;
  logoBox.fills = [];
  logoBox.clipsContent = false;

  const step = GRID_SIZE / GRID_CELLS;
  for (let i = 1; i < GRID_CELLS; i++) {
    const vLine = figma.createRectangle();
    vLine.name = `Grid V${i}`;
    vLine.resize(1, GRID_SIZE);
    vLine.x = Math.round(i * step);
    vLine.y = 0;
    vLine.fills = [{ type: 'SOLID', color: INK, opacity: 0.16 }];
    logoBox.appendChild(vLine);

    const hLine = figma.createRectangle();
    hLine.name = `Grid H${i}`;
    hLine.resize(GRID_SIZE, 1);
    hLine.x = 0;
    hLine.y = Math.round(i * step);
    hLine.fills = [{ type: 'SOLID', color: INK, opacity: 0.16 }];
    logoBox.appendChild(hLine);
  }

  // Place actual App Logo centered on the grid
  const LOGO_MAX = 132;
  let placedLogo: SceneNode | null = null;
  if (guide.logoSvg) {
    try {
      const svgNode = figma.createNodeFromSvg(guide.logoSvg);
      const scale = Math.min(LOGO_MAX / Math.max(1, svgNode.width), LOGO_MAX / Math.max(1, svgNode.height));
      svgNode.resize(Math.max(1, svgNode.width * scale), Math.max(1, svgNode.height * scale));
      svgNode.name = 'App Logo';
      placedLogo = svgNode;
    } catch {
      placedLogo = null;
    }
  }
  if (!placedLogo && guide.logoBase64) {
    try {
      const bytes = decodeBase64(guide.logoBase64);
      const img = figma.createImage(bytes);
      const rect = figma.createRectangle();
      rect.name = 'App Logo';
      rect.resize(LOGO_MAX, LOGO_MAX);
      rect.cornerRadius = 18;
      rect.fills = [{ type: 'IMAGE', imageHash: img.hash, scaleMode: 'FIT' }];
      placedLogo = rect;
    } catch {
      placedLogo = null;
    }
  }
  if (placedLogo) {
    placedLogo.x = Math.round((GRID_SIZE - placedLogo.width) / 2);
    placedLogo.y = Math.round((GRID_SIZE - placedLogo.height) / 2);
    logoBox.appendChild(placedLogo);
  }
  card.appendChild(logoBox);

  // ── Top-Right: Colors (White Pill Tray + 5 Swatches) ─────────────────
  const colorsHeading = figma.createText();
  colorsHeading.name = 'Colors Label';
  colorsHeading.fontName = uiLabelFont;
  colorsHeading.characters = 'Colors';
  colorsHeading.fontSize = 22;
  colorsHeading.fills = [{ type: 'SOLID', color: INK }];
  colorsHeading.x = 540;
  colorsHeading.y = 56;
  card.appendChild(colorsHeading);

  const tray = figma.createFrame();
  tray.name = 'Color Palette';
  tray.resize(532, 186);
  tray.cornerRadius = 24;
  tray.x = 540;
  tray.y = 102;
  tray.fills = [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }];

  const swatches = guide.colors.slice(0, 5);
  const SWATCH_SIZE = 82;
  const SWATCH_GAP = 18;
  const totalRowW = swatches.length * SWATCH_SIZE + Math.max(0, swatches.length - 1) * SWATCH_GAP;
  const startX = Math.round((tray.width - totalRowW) / 2);

  swatches.forEach((c, idx) => {
    const sx = startX + idx * (SWATCH_SIZE + SWATCH_GAP);

    const swatch = figma.createRectangle();
    swatch.name = c.hex;
    swatch.resize(SWATCH_SIZE, SWATCH_SIZE);
    swatch.cornerRadius = 18;
    swatch.x = sx;
    swatch.y = 32;
    swatch.fills = [{ type: 'SOLID', color: toRgb(c.rgba) }];
    swatch.strokes = [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 }, opacity: 0.08 }];
    swatch.strokeWeight = 1;
    tray.appendChild(swatch);

    const hexLabel = figma.createText();
    hexLabel.name = `${c.hex} label`;
    hexLabel.fontName = uiLabelFont;
    hexLabel.characters = c.hex;
    hexLabel.fontSize = 14;
    hexLabel.fills = [{ type: 'SOLID', color: INK }];
    hexLabel.textAlignHorizontal = 'CENTER';
    hexLabel.textAutoResize = 'HEIGHT';
    hexLabel.resize(SWATCH_SIZE + 8, 20);
    hexLabel.x = sx - 4;
    hexLabel.y = 132;
    tray.appendChild(hexLabel);
  });
  card.appendChild(tray);

  // ── Bottom-Right: Optional App Prototype Preview ─────────────────────
  if (guide.previewScreenshot) {
    try {
      const bytes = decodeBase64(guide.previewScreenshot);
      const previewImg = figma.createImage(bytes);

      const mockup = figma.createFrame();
      mockup.name = 'App Prototype Preview';
      mockup.resize(620, 390);
      mockup.cornerRadius = 24;
      mockup.x = 452;
      mockup.y = 348;
      mockup.clipsContent = true;
      mockup.fills = [{ type: 'SOLID', color: { r: 0.08, g: 0.08, b: 0.1 } }];
      mockup.strokes = [{ type: 'SOLID', color: { r: 0.16, g: 0.16, b: 0.2 } }];
      mockup.strokeWeight = 8;
      mockup.effects = [
        {
          type: 'DROP_SHADOW',
          color: { r: 0, g: 0, b: 0, a: 0.22 },
          offset: { x: 0, y: 18 },
          radius: 36,
          spread: 0,
          visible: true,
          blendMode: 'NORMAL',
        },
      ];

      const screen = figma.createRectangle();
      screen.name = 'Screen';
      screen.resize(620, 390);
      screen.fills = [{ type: 'IMAGE', imageHash: previewImg.hash, scaleMode: 'FILL' }];
      mockup.appendChild(screen);

      card.appendChild(mockup);
    } catch {
      // Optional preview skipped if decoding fails
    }
  }

  return card;
}

function findCleanOriginX(): number {
  let maxRight = 0;
  for (const existing of figma.currentPage.children) {
    const right = existing.x + existing.width;
    if (right > maxRight) maxRight = right;
  }
  return maxRight > 0 ? maxRight + 160 : 0;
}

async function importPagesIntoFrame(
  containerTitle: string,
  pages: DesignDocument[],
  styleGuide: StyleGuide | undefined,
  applyAutoLayout: boolean,
  includeStyleGuide: boolean
): Promise<{ created: number; container: FrameNode }> {
  const total = pages.reduce((sum, p) => sum + (p.stats?.totalNodes || 1), 0);
  const counter = { created: 0, total };

  // If single page without Style Guide, place the page frame directly without an extra wrapper
  if (pages.length === 1 && !includeStyleGuide) {
    const built = await buildFigmaNode(pages[0].root, applyAutoLayout, counter);
    if (!built || built.type !== 'FRAME') {
      throw new Error('Failed to generate root frame.');
    }
    built.name = containerTitle;
    built.x = findCleanOriginX();
    built.y = 0;
    figma.currentPage.appendChild(built);
    figma.currentPage.selection = [built];
    figma.viewport.scrollAndZoomIntoView([built]);
    return { created: counter.created, container: built };
  }

  const container = figma.createFrame();
  container.name = containerTitle;
  container.fills = [];
  container.clipsContent = false;

  const GAP_X = 120;
  const GAP_Y = 140;
  let cursorX = 0;
  let maxBottom = 0;

  if (includeStyleGuide && styleGuide) {
    const card = await buildStyleGuideCard(styleGuide);
    card.x = cursorX;
    card.y = 0;
    container.appendChild(card);
    cursorX += card.width + GAP_X;
    maxBottom = Math.max(maxBottom, card.y + card.height);
  }

  // Wrap into neat rows (4 columns for narrow mobile screens, 3 columns for desktop/tablet)
  const isMobile = (pages[0]?.viewport?.width ?? 1440) <= 500;
  const maxCols = isMobile ? 4 : 3;
  const startPagesX = cursorX;
  let col = 0;
  let rowY = 0;
  let rowMaxH = 0;
  let maxRight = cursorX;

  for (const pageDoc of pages) {
    const rootNode = await buildFigmaNode(pageDoc.root, applyAutoLayout, counter);
    if (!rootNode) continue;

    const pagePath = pageDoc.path && pageDoc.path !== '/' ? pageDoc.path : 'Landing';
    rootNode.name = `${pagePath} — ${pageDoc.title}`;

    rootNode.x = cursorX;
    rootNode.y = rowY;
    container.appendChild(rootNode);

    maxRight = Math.max(maxRight, rootNode.x + rootNode.width);
    rowMaxH = Math.max(rowMaxH, rootNode.height);
    maxBottom = Math.max(maxBottom, rootNode.y + rootNode.height);

    col++;
    if (col >= maxCols) {
      col = 0;
      cursorX = startPagesX;
      rowY += rowMaxH + GAP_Y;
      rowMaxH = 0;
    } else {
      cursorX += rootNode.width + GAP_X;
    }
  }

  container.resizeWithoutConstraints(Math.max(1, maxRight), Math.max(1, maxBottom));
  container.x = findCleanOriginX();
  container.y = 0;

  figma.currentPage.appendChild(container);
  figma.currentPage.selection = [container];
  figma.viewport.scrollAndZoomIntoView([container]);

  return { created: counter.created, container };
}

figma.ui.onmessage = async (msg: PluginMessage) => {
  try {
    if (msg.type === 'load-settings') {
      const saved = (await figma.clientStorage.getAsync(SETTINGS_KEY)) as PluginSettings | undefined;
      figma.ui.postMessage({ type: 'settings-loaded', settings: saved ?? {} });
      return;
    }

    if (msg.type === 'save-settings' && msg.settings) {
      await figma.clientStorage.setAsync(SETTINGS_KEY, msg.settings);
      return;
    }

    const applyAutoLayout = Boolean(msg.applyAutoLayout);
    const includeStyleGuide = msg.includeStyleGuide !== false;

    if (msg.type === 'import-site' && msg.site?.pages?.length) {
      const { created } = await importPagesIntoFrame(
        msg.site.siteName,
        msg.site.pages,
        msg.site.styleGuide,
        applyAutoLayout,
        includeStyleGuide
      );
      figma.ui.postMessage({
        type: 'done',
        created,
        title: `${msg.site.siteName} (${msg.site.pages.length} pages)`,
      });
      figma.notify(`Imported ${msg.site.pages.length} pages (${created} layers)`);
      return;
    }

    if (msg.type === 'import-design' && msg.doc?.root) {
      const { created } = await importPagesIntoFrame(
        msg.doc.title,
        [msg.doc],
        msg.doc.styleGuide,
        applyAutoLayout,
        includeStyleGuide
      );
      figma.ui.postMessage({
        type: 'done',
        created,
        title: msg.doc.title,
      });
      figma.notify(`Imported "${msg.doc.title}" (${created} layers)`);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to build Figma nodes.';
    figma.ui.postMessage({ type: 'error', message });
    figma.notify(`Import failed: ${message}`, { error: true });
  }
};
