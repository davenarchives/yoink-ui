# YonkUI

**Yoink any live website, Electron/Tauri desktop app, or Android APK straight into editable Figma designs.**

YonkUI extracts real editable frames, typography, fills, linear & radial gradients, layer blurs, strokes, corner radii, shadows, embedded images (PNG/JPEG/WebP/AVIF/`blob:`/custom protocols), SVGs, YouTube/video frames, Flexbox Auto Layout, and generates an editorial **1132 × 711 Brand & Style Guide card** (Main Font, `Aa–Zz`, `0–9`, 5-swatch Color Palette, Logo on a 7×7 grid, and App Prototype preview).

---

## Features

- **Website Capture**: Single page or **Full Site (Page-by-Page)** auto-crawler with route discovery and Desktop / Tablet / Mobile viewport presets.
- **Desktop App Capture (Electron / Tauri / WebView2)**: Attaches via Chrome DevTools Protocol (CDP) to capture live desktop windows, **auto-click all sidebar/navbar tabs**, or snap custom screens (`Details`, `Watch`, `Readers`) in **Multi-Screen Batch** mode.
- **Mobile APK Capture (Android ADB)**:
  - **WebView CDP over ADB** (`adb forward`) for 100% pixel-perfect editable Capacitor / Tauri Mobile / Cordova apps.
  - **Native Android UIAutomator + Screenshot Enricher** for any native Android APK.
- **Editorial Style Guide Card (`1132 × 711`)**: Automatically extracts typography, 5 distinct brand colors, app logo, and prototype preview.
- **Offline JSON & Capture ID Import**: Inspect layers in the Web App (`:5173`) and import into Figma via Capture ID or offline JSON.

---

## Monorepo Architecture

| Package | Role |
| --- | --- |
| `packages/schema` | Shared Design Intermediate Representation (`DesignDocument`, `SiteDocument`, `DesignNode`, `StyleGuide`) |
| `packages/capture-server` | Node.js + Express + Playwright + ADB capture engine (`:4000`) |
| `packages/web-app` | React + Vite dark-mode design inspector (`:5173`) |
| `packages/figma-plugin` | **YonkUI** Figma Plugin (`manifest.json`, `code.ts`, `ui.html`) with persistent `clientStorage` settings |

---

## Quick Start

### 1. Install dependencies & Playwright Chromium

```bash
npm install
npx playwright install chromium
npm run build
```

### 2. Start the YonkUI Capture Server & Web App

```bash
npm run dev
```

- **Web App Inspector**: http://localhost:5173
- **Capture Server API**: http://localhost:4000

### 3. Load YonkUI in Figma Desktop

1. Open **Figma Desktop** → **Plugins** → **Development** → **Import plugin from manifest...**
2. Select `packages/figma-plugin/manifest.json`.
3. Run **YonkUI** from your Development plugins menu.
4. Pick a tab:
   - **Website**: Enter any URL and click **Discover Pages** or **Yoink into Figma**.
   - **Desktop**: Launch your Electron/Tauri app with CDP port `9222` (or run `$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9222"; & "path\to\app.exe"`), click **Scan Open App Windows**, and capture **All Sidebar / Navbar Tabs** or **Multi-Screen Batch**.
   - **Mobile APK**: Plug in an Android phone (USB Debugging) or start an Emulator, click **Scan ADB**, and snap screens with **`+ Snap Phone`**.

---

## Deploying to Production

YonkUI uses a **Cloud + Local Bridge** model:

1. **Capture Server (Railway / Fly.io / Render via Docker)**
   - Connect this GitHub repo to **Railway** (uses [railway.json](railway.json) and [Dockerfile](Dockerfile) automatically).
   - `YONKUI_CLOUD_MODE=true` is enabled by default in Docker: activates **SSRF protection** (blocks private/loopback IPs), **per-IP rate limiting**, **Playwright concurrency queuing**, and **30-minute TTL cache eviction**.
2. **Web App (Vercel)**
   - Import this GitHub repo into **Vercel** (uses [vercel.json](vercel.json)).
   - Set environment variable `VITE_API_BASE_URL=https://your-capture-server.up.railway.app`.
3. **Figma Community Plugin**
   - Add your HTTPS capture server domain to `packages/figma-plugin/manifest.json` → `networkAccess.allowedDomains`, rebuild (`npm run build`), and publish from Figma Desktop.
   - Users capturing **Desktop Apps** or **Mobile APKs** simply run `npm run dev:server` locally and point the plugin to `http://localhost:4000`.

