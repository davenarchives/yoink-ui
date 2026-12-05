<p align="center">
  <img src="docs/icon.png" alt="YoinkUI App Icon" width="96" height="96" />
</p>

<h1 align="center">YoinkUI</h1>

<p align="center">
  <strong>Yoink any live website, Electron/Tauri desktop app, or Android APK straight into editable Figma designs — 100% free &amp; local.</strong>
</p>

<p align="center">
  <a href="https://github.com/davenarchives/yoink-ui/releases">Download Chrome Extension (.zip)</a> ·
  <a href="#quick-start-no-coding-required--websites">Quick Start (Zero Server)</a> ·
  <a href="#power-user-setup-desktop-apps--android-apks">Desktop &amp; Android APK Guide</a>
</p>

---

## Real Figma Outputs

### 1. Auto-Generated Editorial Style Guide (`1132 × 711`)
Automatically extracts the **Main Font**, `Aa–Zz` &amp; `0–9` specimens, a **5-swatch Color Palette**, the **App Logo** on a 7×7 construction grid, and a framed **App Prototype Preview**:

<p align="center">
  <img src="docs/screenshots/style-guide.jpg" alt="YoinkUI Editorial Style Guide Card" width="760" />
</p>

### 2. Full Multi-Platform Showcase Board (Web + Desktop + Mobile APK)
Capture an entire app ecosystem — landing pages, desktop sidebar tabs, details/reader/player screens, and mobile screens — into one organized Figma workspace:

<p align="center">
  <img src="docs/screenshots/full-board.jpg" alt="YoinkUI Full Multi-Platform Figma Board" width="760" />
</p>

### 3. Full-Page Website &amp; Mobile APK Captures
<table>
  <tr>
    <th align="center">Full-Page Website Capture</th>
    <th align="center">Full-Page Mobile APK Capture (ADB)</th>
  </tr>
  <tr>
    <td align="center" valign="top">
      <img src="docs/screenshots/website-capture.png" alt="Full-Page Website Capture" height="480" />
    </td>
    <td align="center" valign="top">
      <img src="docs/screenshots/mobile-capture.jpg" alt="Full-Page Mobile APK Capture" height="480" />
    </td>
  </tr>
</table>

---

## Quick Start (No Coding Required — Websites)

Works on **any** open browser tab (public websites, logged-in dashboards, `localhost:3000`, Cloudflare-protected sites) with **\$0 hosting and no terminal needed**.

<table>
  <tr>
    <th align="center">Step 1: Yoink Tab in Chrome</th>
    <th align="center">Step 2: Paste or Drop into Figma</th>
  </tr>
  <tr>
    <td align="center" valign="top">
      <img src="docs/screenshots/ext-popup.png" alt="YoinkUI Chrome Extension Popup" width="280" />
    </td>
    <td align="center" valign="top">
      <img src="docs/screenshots/plugin-json.png" alt="YoinkUI Figma Plugin JSON Tab" width="320" />
    </td>
  </tr>
</table>

### Step 1: Install the Chrome Extension (30 seconds)
1. Go to **[Releases](https://github.com/davenarchives/yoink-ui/releases)** and download **`yoinkui-chrome-extension-v1.0.0.zip`**.
2. Unzip the downloaded folder anywhere on your computer.
3. Open **`chrome://extensions`** in Chrome *(also works in Edge, Brave, and Opera)*.
4. Toggle **Developer mode** ON (top-right corner).
5. Click **Load unpacked** and select the unzipped folder.

### Step 2: Open YoinkUI in Figma
- **Figma Community:** Search for **YoinkUI** in Figma Plugins and click **Run**.
- *(Or if running from this repo in **Figma Desktop**: press `Ctrl + /` → type `Import plugin from manifest` → select `packages/figma-plugin/manifest.json`.)*

### Step 3: Yoink Any Website into Figma
1. Open any webpage in your browser and click the **YoinkUI** extension icon.
2. Click **Yoink This Tab** — it automatically copies the editable design to your clipboard *(or click **Save `.yonkui.json`**)*.
3. In Figma’s **YoinkUI** plugin, open the **`JSON`** tab, press **`Ctrl + V`** *(or drag &amp; drop the `.yonkui.json` file)*, and click **Yoink into Figma**.
4. Press **`Shift + 2`** in Figma to zoom straight to your imported layers!

---

## Power-User Setup (Desktop Apps &amp; Android APKs)

To capture **Electron / Tauri Desktop Apps**, **multi-page websites**, or **Android APKs**, run the local YoinkUI capture server on your PC.

### Prerequisites
- **Node.js 20+** — https://nodejs.org
- **Figma Desktop App** — https://www.figma.com/downloads/
- *(Optional, for Mobile APK)* **Android Platform Tools (`adb`)** — included with Android Studio

### 1. Clone, Install &amp; Start Local Server
```bash
git clone https://github.com/davenarchives/yoink-ui.git
cd yoink-ui
npm install
npx playwright install chromium
npm run build
npm run dev
```

This starts:
- **YoinkUI Capture Server**: `http://localhost:4000` (green **`Server Online`** pill in Figma)
- **YoinkUI Web Inspector**: `http://localhost:5173` (interactive layer tree + screenshot compare)

### 2. Capture Desktop Apps (`Desktop` tab — Electron / Tauri / WebView2)

<p align="center">
  <img src="docs/screenshots/plugin-desktop.png" alt="YoinkUI Desktop App Tab" width="340" />
</p>

Launch your desktop app with Chrome DevTools Protocol (CDP) enabled on port `9222`:

- **Tauri / WebView2 apps on Windows (PowerShell):**
  ```powershell
  $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9222"; & "C:\Path\To\YourApp.exe"
  ```
- **Electron apps (VS Code, Discord, custom Electron apps):**
  ```powershell
  & "C:\Path\To\YourApp.exe" --remote-debugging-port=9222
  ```
  *(Close any already-running instance of the app first so single-instance locks don't ignore port `9222`.)*

Then in Figma’s **YoinkUI** plugin (**Desktop** tab):
1. Click **Scan Open App Windows** and select your app window.
2. Choose **All Sidebar / Navbar Tabs** (auto-clicks every nav icon) or **Multi-Screen Batch** (manually open `Details`, `Watch`, `Readers`, clicking **`+ Snap Screen`** on each) → click **Yoink into Figma**.

### 3. Capture Android APKs (`Mobile APK` tab — USB Phone or Emulator)
1. Plug in your Android phone with **USB Debugging** enabled *(or start an Android Emulator)* and open any app.
2. In Figma’s **YoinkUI** plugin (**Mobile APK** tab), click **Scan ADB**:
   - **`WebView CDP Ready`** *(debuggable Capacitor / Tauri Mobile / WebView APKs)* → extracts **100% editable** DOM, CSS, fonts, images, and SVGs.
   - **`Auto-Scroll Stitch`** *(any React Native, Flutter, Kotlin, or release APK — no debug APK needed!)* → automatically crops the Android status bar &amp; bottom navigation bar, detects sticky tab bars, swipes down via ADB, and stitches a clean full-length `390px` mobile frame.
3. Tap through your app screens clicking **`+ Snap Phone`** on each, then click **Yoink into Figma** to lay them all out in a tidy 4-column Figma board.

---

## Troubleshooting

| Issue | Fix |
| --- | --- |
| Plugin shows **`Server Offline`** | Only needed for Desktop/Mobile/Full-Site modes — **`JSON` tab works 100% offline** with the Chrome Extension. To use local modes, run `npm run dev`. |
| Can’t find **Import plugin from manifest...** | Local development plugins require the **Figma Desktop app**, not figma.com in a browser. |
| Desktop app won’t connect on port `9222` | Close all background instances of the app in Task Manager first, then launch it with the PowerShell CDP command above. |
| Imported design looks tiny / off-screen | Press **`Shift + 2`** in Figma to **Zoom to Selection**. |

---

## Monorepo Structure

| Package | Description |
| --- | --- |
| `packages/schema` | Shared Design Intermediate Representation (`DesignDocument`, `SiteDocument`, `DesignNode`, `StyleGuide`) |
| `packages/capture-server` | Node.js + Express + Playwright + ADB capture engine (`:4000`) |
| `packages/web-app` | React + Vite dark-mode design inspector (`:5173`) |
| `packages/figma-plugin` | **YoinkUI** Figma Plugin (`manifest.json`, `code.ts`, `ui.html`) with persistent settings &amp; drag-and-drop JSON |
| `packages/chrome-extension` | **YoinkUI** Chrome Extension (Manifest V3) — zero-server tab capture |

### Build &amp; Package a New Release Zip
```bash
npm run release:zip
```
Outputs `release/yoinkui-chrome-extension-v1.0.0.zip`, ready to upload to GitHub Releases or Microsoft Edge Add-ons (\$0).

---

## License

MIT
