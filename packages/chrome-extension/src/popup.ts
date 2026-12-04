import type { DesignDocument } from '@ui-figma/schema';

const yoinkBtn = document.getElementById('yoink-btn') as HTMLButtonElement;
const copyBtn = document.getElementById('copy-btn') as HTMLButtonElement;
const downloadBtn = document.getElementById('download-btn') as HTMLButtonElement;
const exportActions = document.getElementById('export-actions') as HTMLDivElement;
const statusEl = document.getElementById('status') as HTMLDivElement;
const fullPageCheck = document.getElementById('full-page-check') as HTMLInputElement;
const autoLayoutCheck = document.getElementById('auto-layout-check') as HTMLInputElement;

let lastDoc: DesignDocument | null = null;
let lastJson = '';

function setStatus(text: string, kind?: 'ok' | 'error') {
  statusEl.textContent = text;
  statusEl.className = 'status' + (kind ? ` ${kind}` : '');
}

yoinkBtn.addEventListener('click', async () => {
  yoinkBtn.disabled = true;
  exportActions.classList.add('hidden');
  setStatus('Extracting live DOM & styles from this tab...');

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error('No active browser tab found.');
    if (tab.url?.startsWith('chrome://') || tab.url?.startsWith('edge://')) {
      throw new Error('Browser internal pages (chrome://) cannot be captured.');
    }

    // 1. Inject our shared DOM extractor bundle into the active tab
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['dist/content-extractor.js'],
    });

    // 2. Run extraction inside the tab
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: async (fullPage: boolean, includeAutoLayout: boolean) => {
        const w = window as unknown as {
          __yoinkuiExtract?: (opts: {
            fullPage: boolean;
            includeAutoLayout: boolean;
          }) => Promise<DesignDocument>;
        };
        if (!w.__yoinkuiExtract) throw new Error('YoinkUI extractor failed to load.');
        return w.__yoinkuiExtract({ fullPage, includeAutoLayout });
      },
      args: [fullPageCheck.checked, autoLayoutCheck.checked],
    });

    const doc = results[0]?.result as DesignDocument | undefined;
    if (!doc?.root) throw new Error('Could not extract design layers from this tab.');

    // 3. Attach visible tab screenshot for the 1132x711 Style Guide prototype card
    try {
      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
        format: 'jpeg',
        quality: 75,
      });
      const idx = dataUrl.indexOf(',');
      if (idx !== -1 && doc.styleGuide) {
        doc.styleGuide.previewScreenshot = dataUrl.slice(idx + 1);
      }
    } catch {
      // Optional preview screenshot
    }

    lastDoc = doc;
    lastJson = JSON.stringify(doc);
    exportActions.classList.remove('hidden');

    // Auto-copy to clipboard so the user can immediately Ctrl+V into Figma!
    try {
      await navigator.clipboard.writeText(lastJson);
      setStatus(
        `Yoinked ${doc.stats.totalNodes} layers (${doc.stats.imageNodes} imgs, ${doc.stats.svgNodes} SVGs) and copied to clipboard! Paste into YoinkUI in Figma.`,
        'ok'
      );
    } catch {
      setStatus(
        `Yoinked ${doc.stats.totalNodes} layers! Click "Copy for Figma" or "Save .yoinkui.json".`,
        'ok'
      );
    }
  } catch (err) {
    setStatus(err instanceof Error ? err.message : 'Capture failed.', 'error');
  } finally {
    yoinkBtn.disabled = false;
  }
});

copyBtn.addEventListener('click', async () => {
  if (!lastJson) return;
  await navigator.clipboard.writeText(lastJson);
  setStatus('Copied! Open YoinkUI in Figma → JSON tab → Paste & click Yoink into Figma.', 'ok');
});

downloadBtn.addEventListener('click', () => {
  if (!lastJson || !lastDoc) return;
  const slug = (lastDoc.title || 'page')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 32);
  const blob = new Blob([lastJson], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${slug || 'capture'}.yoinkui.json`;
  a.click();
  URL.revokeObjectURL(url);
  setStatus('Saved! Drag & drop the .yoinkui.json file into YoinkUI’s JSON tab in Figma.', 'ok');
});
