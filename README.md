<p align="center">
  <img src="docs/icon.png" alt="YoinkUI App Icon" width="96" height="96" />
</p>

<h1 align="center">YoinkUI</h1>

**Yoink any live website, Electron/Tauri desktop app, or Android APK straight into editable Figma designs — 100% locally, no cloud account or subscription required.**

YoinkUI converts live UIs into native editable Figma frames, text layers, typography, fills, linear & radial gradients, layer blurs, strokes, corner radii, shadows, embedded images (PNG, JPEG, WebP, AVIF, `blob:`, custom Tauri protocols), inline SVGs, YouTube/video frames, optional Flexbox Auto Layout, and an automatic **`1132 × 711` Style Guide card**.

---

## Showcase

### Auto-Generated Editorial Style Guide (`1132 × 711`)
Automatically extracts the **Main Font**, `Aa–Zz` & `0–9` specimens, a **5-swatch Color Palette**, the **App Logo** on a 7×7 construction grid, and a framed **App Prototype Preview**:

![YoinkUI Editorial Style Guide Card](docs/screenshots/style-guide.jpg)

### Full App & Multi-Platform Board (Web + Desktop + Mobile APK)
Capture an entire ecosystem — landing page, every desktop tab, details/reader/player screens, and mobile APK screens — into one organized Figma workspace:

![YoinkUI Full Multi-Platform Board](docs/screenshots/full-board.jpg)

### Website & Mobile APK Captures

| Full-Page Website Capture | Full-Page Mobile APK Capture (ADB) |
| :---: | :---: |
| ![Full-Page Website Capture](docs/screenshots/website-capture.png) | ![Full-Page Mobile APK Capture](docs/screenshots/mobile-capture.jpg) |

---

## Prerequisites

- **Node.js 20+** — https://nodejs.org
- **Figma Desktop App** (required for loading local development plugins; Figma in the browser cannot load `manifest.json`) — https://www.figma.com/downloads/
- *(Optional, for Mobile APK capture only)* **Android Platform Tools (`adb`)** — included with Android Studio, or downloadable standalone from Google.

---

## Step-by-Step Setup

### Step 1: Clone, Install & Build

```bash
git clone https://github.com/davenarchives/yoink-ui.git
cd yoink-ui
npm install
npx playwright install chromium
npm run build
```

### Step 2: Start the Local YoinkUI Server & Web Inspector

```bash
npm run dev
```

This starts two local services:
- **YoinkUI Capture Server**: `http://localhost:4000` (powers the Figma plugin)
- **YoinkUI Web Inspector**: `http://localhost:5173` (optional browser preview + layer tree + JSON exporter)

> Keep this terminal window open while using the Figma plugin.

### Step 3: Load the YoinkUI Plugin in Figma Desktop

1. Open any Design file in **Figma Desktop**.
2. Press **`Ctrl + /`** (macOS: **`⌘ + /`**), type **`Import plugin from manifest`**, and press **Enter**.
   *(Or click the **Figma icon** in the top-left → **Plugins** → **Development** → **Import plugin from manifest...**)*
3. Select:
   ```
   yoink-ui/packages/figma-plugin/manifest.json
   ```
4. Run the plugin anytime via **`Ctrl + /` → `YoinkUI`**.
5. Check the top-right pill in the plugin — it should show a green **`Server Online`** dot.

---

## How to Use

### 1. Capture Websites — Zero-Server Chrome Extension *(Recommended)*
Works on **any** open Chrome tab (including logged-in dashboards, `localhost:3000`, and Cloudflare-protected sites) with **no capture server running**:
1. Open `chrome://extensions` in Chrome / Edge / Brave / Opera.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** → select `yoink-ui/packages/chrome-extension`.
4. Open any webpage → click the **YoinkUI** extension icon → click **Yoink This Tab** (auto-copies to clipboard or click **Save `.yoinkui.json`**).
5. In Figma’s **YoinkUI** plugin → **`JSON`** tab → paste (`Ctrl + V`) or drag & drop the `.yoinkui.json` file → click **Yoink into Figma**!

### 2. Capture Websites via Local Server (`Website` tab)
1. Paste any URL (e.g. `https://stripe.com` or `http://localhost:3000`).
2. Choose **Capture Mode**:
   - **Full Site (Page-by-Page)**: Click **Discover Pages** to pick which internal navigation routes to include, or hit **Yoink into Figma** to auto-crawl them into one organized Frame.
   - **Single Page Only**: Captures just the entered URL.
3. Choose **Viewport**: `Desktop (1440×900)`, `Tablet (768×1024)`, or `Mobile (390×844)`.
4. Click **Yoink into Figma**, then press **`Shift + 2`** in Figma to zoom straight to your imported design.

---

### 2. Capture Desktop Apps (`Desktop` tab — Electron / Tauri / WebView2)

To let YoinkUI read live DOM & CSS layers from a desktop app, open the app with **Chrome DevTools Protocol (CDP)** enabled on port `9222`:

- **For Tauri / WebView2 apps on Windows (PowerShell):**
  ```powershell
  $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9222"; & "C:\Path\To\YourApp.exe"
  ```
- **For Electron apps (VS Code, Discord, custom Electron apps):**
  ```powershell
  & "C:\Path\To\YourApp.exe" --remote-debugging-port=9222
  ```
  *(Tip: Close any already-running instance of the app first — single-instance apps ignore new flags if already open.)*

Then inside Figma’s **YoinkUI** plugin (**Desktop** tab):
1. Click **Scan Open App Windows** and pick your app window in **Target Window**.
2. Choose **Desktop Capture Mode**:
   - **All Sidebar / Navbar Tabs**: Automatically clicks through every sidebar/navbar icon and imports all tabs side-by-side.
   - **Multi-Screen Batch**: Navigate to deeper screens manually (e.g. `Details`, `Watch`, `Reader`, `Settings`), type a name, click **`+ Snap Screen`** for each one, then click **Yoink into Figma** to import the whole batch together.
   - **Current Screen Only**: Imports the currently visible screen.
3. Maximize your desktop app window before capturing if you want the widest responsive layout.

---

### 3. Capture Android APKs (`Mobile APK` tab — USB Phone or Emulator)

1. Connect your Android phone via USB with **USB Debugging** enabled (or start an **Android Studio Emulator**) and open the app.
2. In Figma’s **YoinkUI** plugin (**Mobile APK** tab), click **Scan ADB**:
   - **`WebView CDP Ready`** *(best quality)*: Shown for debuggable WebView / Capacitor / Tauri Mobile APKs — extracts 100% pixel-perfect editable DOM, CSS, fonts, and SVGs via `adb forward`.
   - **`Native UIAutomator`**: Fallback for release APKs or native Kotlin/Java apps — dumps the live Android UI hierarchy and enriches it with colors & cropped images from `adb screencap`.
3. Use **Multi-Screen Batch (`+ Snap Phone`)** to tap through Onboarding, Home, Details, and Profile on your phone, snapping each screen, then click **Yoink into Figma** to lay them out in a clean 4-column Figma grid.

---

### 4. Offline JSON & Capture ID (`ID` / `JSON` tabs)
- Open the Web Inspector at `http://localhost:5173` to browse layers, compare extracted layers vs. original screenshot, and copy a **Capture ID** (`cap_...` / `site_...`) or download/copy the **Design JSON** to import offline anytime.

---

## Troubleshooting

| Issue | Fix |
| --- | --- |
| Plugin shows **`Server Offline`** | Make sure `npm run dev` is running in your terminal and **YoinkUI Capture Server** is set to `http://localhost:4000`. |
| Can’t find **Import plugin from manifest...** | You must use the **Figma Desktop app**, not figma.com in a web browser. |
| Desktop app won’t connect on port `9222` | Close all background instances of the app in Task Manager first, then start it with the PowerShell CDP command above. |
| Android APK shows **Native UIAutomator** instead of **WebView CDP Ready** | Release APKs disable WebView DevTools. For your own Capacitor/Tauri/WebView apps, install the **debug APK** (`adb install -r app-debug.apk`) to unlock full WebView CDP layers. |
| Imported design looks tiny / off-screen | Press **`Shift + 2`** in Figma to **Zoom to Selection**. |

---

## Monorepo Structure

| Package | Description |
| --- | --- |
| `packages/schema` | Shared Design Intermediate Representation (`DesignDocument`, `SiteDocument`, `DesignNode`, `StyleGuide`) |
| `packages/capture-server` | Node.js + Express + Playwright + ADB capture engine (`:4000`) |
| `packages/web-app` | React + Vite dark-mode design inspector (`:5173`) |
| `packages/figma-plugin` | **YoinkUI** Figma Plugin (`manifest.json`, `code.ts`, `ui.html`) with persistent `clientStorage` settings & drag-and-drop JSON |
| `packages/chrome-extension` | **YoinkUI** Chrome Extension (Manifest V3) — zero-server tab capture for public, logged-in, and `localhost` web apps |

---

## License

MIT
