import dns from 'node:dns/promises';
import net from 'node:net';
import type { NextFunction, Request, Response } from 'express';

export const IS_CLOUD_MODE = process.env.YOINKUI_CLOUD_MODE === 'true';

/**
 * Checks whether an IPv4 or IPv6 address belongs to a private, loopback, or link-local range.
 * Used to prevent SSRF attacks when YoinkUI Capture Server is deployed publicly in Cloud Mode.
 */
function isPrivateIp(ip: string): boolean {
  const normalized = ip.toLowerCase().replace(/^::ffff:/, '');

  if (net.isIPv4(normalized)) {
    const parts = normalized.split('.').map(Number);
    const [a, b] = parts;
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    return false;
  }

  if (net.isIPv6(normalized)) {
    if (normalized === '::1' || normalized === '::') return true;
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // fc00::/7 ULA
    if (normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) {
      return true; // fe80::/10 link-local
    }
    return false;
  }

  return true;
}

/**
 * Validates that a target URL is safe to fetch in Cloud Mode (blocks localhost, private IPs, and cloud metadata).
 */
export async function assertSafeTargetUrl(rawUrl: string): Promise<URL> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are supported.');
  }

  if (!IS_CLOUD_MODE) {
    return parsed;
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error('Private or localhost URLs are blocked in Cloud Mode. Use Local Bridge for local apps.');
  }

  if (net.isIP(host)) {
    if (isPrivateIp(host)) {
      throw new Error('Private or loopback IP addresses are blocked in Cloud Mode.');
    }
    return parsed;
  }

  const records = await dns.lookup(host, { all: true });
  if (records.length === 0) {
    throw new Error(`Could not resolve hostname "${host}".`);
  }
  for (const rec of records) {
    if (isPrivateIp(rec.address)) {
      throw new Error('Target hostname resolves to a private network address, which is blocked in Cloud Mode.');
    }
  }

  return parsed;
}

/**
 * Simple in-memory sliding-window rate limiter per client IP.
 */
export function createRateLimiter(options?: { windowMs?: number; maxRequests?: number }) {
  const windowMs = options?.windowMs ?? 15 * 60 * 1000;
  const maxRequests = options?.maxRequests ?? (IS_CLOUD_MODE ? 25 : 200);
  const hits = new Map<string, number[]>();

  return (req: Request, res: Response, next: NextFunction) => {
    const forwarded = req.headers['x-forwarded-for'];
    const ip =
      (typeof forwarded === 'string' ? forwarded.split(',')[0].trim() : undefined) ||
      req.ip ||
      'unknown';

    const now = Date.now();
    const cutoff = now - windowMs;
    const recent = (hits.get(ip) ?? []).filter((t) => t > cutoff);

    if (recent.length >= maxRequests) {
      const retryAfterSec = Math.ceil((recent[0] + windowMs - now) / 1000);
      res.setHeader('Retry-After', String(Math.max(1, retryAfterSec)));
      res.status(429).json({
        error: `Rate limit exceeded (${maxRequests} captures per ${Math.round(windowMs / 60000)}m). Please retry in ${retryAfterSec}s.`,
      });
      return;
    }

    recent.push(now);
    hits.set(ip, recent);
    res.setHeader('X-RateLimit-Remaining', String(maxRequests - recent.length));
    next();
  };
}

/**
 * Concurrency queue to bound simultaneous Playwright browser contexts and prevent OOM under load.
 */
export class ConcurrencyQueue {
  private active = 0;
  private queue: Array<() => void> = [];

  constructor(
    private readonly maxConcurrent: number,
    private readonly maxQueued: number
  ) {}

  get stats() {
    return { active: this.active, queued: this.queue.length, maxConcurrent: this.maxConcurrent };
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrent) {
      if (this.queue.length >= this.maxQueued) {
        throw new Error('Capture server is busy. Please try again in a few seconds.');
      }
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }

    this.active++;
    try {
      return await task();
    } finally {
      this.active--;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

/**
 * Express middleware that blocks local-machine-only endpoints (Desktop CDP & Android ADB) in Cloud Mode.
 */
export function requireLocalMode(_req: Request, res: Response, next: NextFunction) {
  if (IS_CLOUD_MODE) {
    res.status(403).json({
      error:
        'Desktop App and Mobile APK capture require the local YoinkUI Capture Server running on your computer (http://localhost:4000).',
    });
    return;
  }
  next();
}
