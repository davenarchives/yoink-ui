export interface RGBA {
  /** 0..1 */
  r: number;
  /** 0..1 */
  g: number;
  /** 0..1 */
  b: number;
  /** 0..1 */
  a: number;
}

export interface GradientStop {
  position: number; // 0..1
  color: RGBA;
}

export type Fill =
  | {
      type: 'SOLID';
      color: RGBA;
    }
  | {
      type: 'GRADIENT_LINEAR';
      angleDeg: number;
      stops: GradientStop[];
    }
  | {
      type: 'GRADIENT_RADIAL';
      stops: GradientStop[];
    }
  | {
      type: 'IMAGE';
      imageUrl?: string;
      imageBase64?: string;
      scaleMode?: 'FILL' | 'FIT' | 'CROP' | 'TILE';
    };

export interface Stroke {
  color: RGBA;
  weight: number;
  top?: number;
  right?: number;
  bottom?: number;
  left?: number;
}

export interface ShadowEffect {
  type: 'DROP_SHADOW' | 'INNER_SHADOW' | 'LAYER_BLUR';
  color: RGBA;
  offsetX: number;
  offsetY: number;
  radius: number;
  spread: number;
}

export interface AutoLayoutConfig {
  direction: 'HORIZONTAL' | 'VERTICAL';
  gap: number;
  paddingTop: number;
  paddingRight: number;
  paddingBottom: number;
  paddingLeft: number;
  primaryAxisAlign: 'MIN' | 'CENTER' | 'MAX' | 'SPACE_BETWEEN';
  counterAxisAlign: 'MIN' | 'CENTER' | 'MAX';
  wrap?: boolean;
}

export interface TextStyle {
  characters: string;
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  fontStyle: 'normal' | 'italic';
  lineHeightPx?: number;
  letterSpacingPx?: number;
  textAlign: 'LEFT' | 'CENTER' | 'RIGHT' | 'JUSTIFIED';
  color: RGBA;
  textDecoration?: 'NONE' | 'UNDERLINE' | 'STRIKETHROUGH';
}

export type DesignNodeType = 'FRAME' | 'TEXT' | 'IMAGE' | 'SVG' | 'RECTANGLE';

export interface DesignNode {
  id: string;
  name: string;
  tag: string;
  type: DesignNodeType;
  /** Position relative to parent frame */
  x: number;
  y: number;
  /** Absolute page coordinates (helpful for previewing and layout) */
  absX: number;
  absY: number;
  width: number;
  height: number;
  opacity: number;
  clipsContent: boolean;
  zIndex?: number;
  fills: Fill[];
  strokes: Stroke[];
  /** [topLeft, topRight, bottomRight, bottomLeft] */
  cornerRadius: [number, number, number, number];
  effects: ShadowEffect[];
  autoLayout?: AutoLayoutConfig;
  text?: TextStyle;
  svgMarkup?: string;
  children: DesignNode[];
}

export interface CaptureViewport {
  width: number;
  height: number;
  preset?: 'desktop' | 'tablet' | 'mobile' | 'custom';
}

export interface CaptureStats {
  totalNodes: number;
  frameNodes: number;
  textNodes: number;
  imageNodes: number;
  svgNodes: number;
  durationMs: number;
}

export interface StyleGuide {
  siteName: string;
  url: string;
  colors: Array<{ hex: string; rgba: RGBA; count: number }>;
  fonts: Array<{ family: string; weights: number[]; count: number }>;
  logoSvg?: string;
  logoBase64?: string;
  previewScreenshot?: string;
}

export interface DesignDocument {
  id: string;
  url: string;
  path?: string;
  title: string;
  capturedAt: string;
  viewport: CaptureViewport;
  root: DesignNode;
  stats: CaptureStats;
  styleGuide?: StyleGuide;
  /** Base64 data URL screenshot of the original page for side-by-side comparison */
  previewScreenshot?: string;
}

export interface DiscoveredRoute {
  url: string;
  path: string;
  label: string;
}

export interface SiteDocument {
  id: string;
  siteName: string;
  baseUrl: string;
  capturedAt: string;
  viewport: CaptureViewport;
  styleGuide: StyleGuide;
  pages: DesignDocument[];
  totalNodes: number;
  durationMs: number;
}

export interface CaptureRequest {
  url: string;
  viewport?: 'desktop' | 'tablet' | 'mobile' | { width: number; height: number };
  fullPage?: boolean;
  includeAutoLayout?: boolean;
  maxNodes?: number;
}

export interface CaptureSiteRequest {
  url: string;
  viewport?: 'desktop' | 'tablet' | 'mobile' | { width: number; height: number };
  fullPage?: boolean;
  includeAutoLayout?: boolean;
  /** Optional explicit list of URLs to capture; if omitted, auto-discovers internal nav links */
  urls?: string[];
  maxPages?: number;
}

export interface DesktopTarget {
  id: string;
  title: string;
  url: string;
  type: string;
}

export interface DesktopCaptureRequest {
  port?: number;
  targetUrl?: string;
  fullPage?: boolean;
  includeAutoLayout?: boolean;
  maxNodes?: number;
}

export interface AndroidDevice {
  serial: string;
  state: string;
  model: string;
  webviewSockets: string[];
}

export interface AndroidCaptureRequest {
  serial?: string;
  mode?: 'auto' | 'webview' | 'native';
  webviewSocket?: string;
  screenName?: string;
  targetWidth?: number;
  fullScroll?: boolean;
  maxScrolls?: number;
}

export const VIEWPORT_PRESETS: Record<'desktop' | 'tablet' | 'mobile', CaptureViewport> = {
  desktop: { width: 1440, height: 900, preset: 'desktop' },
  tablet: { width: 768, height: 1024, preset: 'tablet' },
  mobile: { width: 390, height: 844, preset: 'mobile' },
};

export function rgbaToCss(c: RGBA): string {
  const r = Math.round(c.r * 255);
  const g = Math.round(c.g * 255);
  const b = Math.round(c.b * 255);
  return `rgba(${r}, ${g}, ${b}, ${Number(c.a.toFixed(3))})`;
}

export function rgbaToHex(c: RGBA): string {
  const toHex = (v: number) =>
    Math.round(Math.max(0, Math.min(1, v)) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${toHex(c.r)}${toHex(c.g)}${toHex(c.b)}`.toUpperCase();
}
