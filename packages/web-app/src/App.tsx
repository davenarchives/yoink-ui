import { useState, type FormEvent } from 'react';
import type { DesignDocument, DesignNode, SiteDocument } from '@ui-figma/schema';
import {
  Camera,
  Eye,
  Figma,
  Globe,
  Layers,
  LayoutGrid,
  Loader2,
  Monitor,
  Smartphone,
  Sparkles,
  Tablet,
} from 'lucide-react';
import { LayerTree } from './components/LayerTree';
import { VisualPreview } from './components/VisualPreview';
import { NodeInspector } from './components/NodeInspector';

type ViewportPreset = 'desktop' | 'tablet' | 'mobile';

const API_BASE = ((import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_BASE_URL || '').replace(/\/$/, '');

const SAMPLES = [
  'https://example.com',
  'https://linear.app',
  'https://stripe.com',
  'https://news.ycombinator.com',
];

export function App() {
  const [sourceMode, setSourceMode] = useState<'web' | 'desktop'>('web');
  const [url, setUrl] = useState('https://example.com');
  const [cdpPort, setCdpPort] = useState('9222');
  const [exePath, setExePath] = useState('');
  const [viewport, setViewport] = useState<ViewportPreset>('desktop');
  const [crawlSite, setCrawlSite] = useState(true);
  const [fullPage, setFullPage] = useState(true);
  const [includeAutoLayout, setIncludeAutoLayout] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [site, setSite] = useState<SiteDocument | null>(null);
  const [activePageIdx, setActivePageIdx] = useState(0);
  const [doc, setDoc] = useState<DesignDocument | null>(null);
  const [selectedNode, setSelectedNode] = useState<DesignNode | null>(null);
  const [viewMode, setViewMode] = useState<'layers' | 'screenshot'>('layers');
  const [zoom, setZoom] = useState(0.75);

  const runCapture = async (targetUrl: string) => {
    if (!targetUrl.trim()) return;
    setLoading(true);
    setError(null);

    try {
      const endpoint = `${API_BASE}${crawlSite ? '/api/capture-site' : '/api/capture'}`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: targetUrl.trim(),
          viewport,
          fullPage,
          includeAutoLayout,
          ...(crawlSite ? { maxPages: 6 } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Capture failed (${res.status})`);
      }

      if (crawlSite && data.pages?.length) {
        const capturedSite = data as SiteDocument;
        setSite(capturedSite);
        setActivePageIdx(0);
        setDoc(capturedSite.pages[0]);
        setSelectedNode(capturedSite.pages[0].root);
      } else {
        const capturedDoc = data as DesignDocument;
        setSite(null);
        setActivePageIdx(0);
        setDoc(capturedDoc);
        setSelectedNode(capturedDoc.root);
      }
      setViewMode('layers');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to capture website');
    } finally {
      setLoading(false);
    }
  };

  const runDesktopCapture = async () => {
    setLoading(true);
    setError(null);
    try {
      const port = Number(cdpPort) || 9222;
      if (exePath.trim()) {
        const launchRes = await fetch(`${API_BASE}/api/desktop/launch`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ exePath: exePath.trim(), port }),
        });
        const launchData = await launchRes.json();
        if (!launchRes.ok) throw new Error(launchData.error || 'Failed to launch app');
      }

      const res = await fetch(`${API_BASE}/api/desktop/capture`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ port, fullPage: false, includeAutoLayout }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Desktop capture failed');

      const capturedDoc = data as DesignDocument;
      setSite(null);
      setActivePageIdx(0);
      setDoc(capturedDoc);
      setSelectedNode(capturedDoc.root);
      setViewMode('layers');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to capture desktop app');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (sourceMode === 'desktop') {
      runDesktopCapture();
    } else {
      runCapture(url);
    }
  };

  return (
    <div className="app-shell">
      {/* Top Toolbar */}
      <header className="topbar">
        <div className="brand">
          <img
            src="/icon.png"
            alt="YoinkUI"
            width={26}
            height={26}
            style={{ borderRadius: 6, display: 'block' }}
          />
          <span>YoinkUI</span>
        </div>

        <div className="segmented" title="Capture source">
          <button
            type="button"
            className={sourceMode === 'web' ? 'active' : ''}
            onClick={() => setSourceMode('web')}
          >
            <Globe size={13} />
            Website
          </button>
          <button
            type="button"
            className={sourceMode === 'desktop' ? 'active' : ''}
            onClick={() => setSourceMode('desktop')}
          >
            <Monitor size={13} />
            Desktop App
          </button>
        </div>

        <form className="capture-form" onSubmit={handleSubmit}>
          {sourceMode === 'web' ? (
            <>
              <div className="url-input-wrap">
                <Globe size={14} />
                <input
                  className="url-input"
                  type="text"
                  placeholder="Enter any website URL (e.g. https://stripe.com)"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                />
              </div>

              <div className="segmented" title="Viewport preset">
                <button
                  type="button"
                  className={viewport === 'desktop' ? 'active' : ''}
                  onClick={() => setViewport('desktop')}
                >
                  <Monitor size={13} />
                  Desktop
                </button>
                <button
                  type="button"
                  className={viewport === 'tablet' ? 'active' : ''}
                  onClick={() => setViewport('tablet')}
                >
                  <Tablet size={13} />
                  Tablet
                </button>
                <button
                  type="button"
                  className={viewport === 'mobile' ? 'active' : ''}
                  onClick={() => setViewport('mobile')}
                >
                  <Smartphone size={13} />
                  Mobile
                </button>
              </div>

              <button
                type="button"
                className={`toggle-chip ${crawlSite ? 'active' : ''}`}
                onClick={() => setCrawlSite((v) => !v)}
                title="Auto-crawl navigation links to capture multiple pages into one Figma Section"
              >
                Full Site
              </button>

              <button
                type="button"
                className={`toggle-chip ${fullPage ? 'active' : ''}`}
                onClick={() => setFullPage((v) => !v)}
                title="Capture entire scrollable page height"
              >
                Full Page
              </button>
            </>
          ) : (
            <>
              <div className="url-input-wrap">
                <Monitor size={14} />
                <input
                  className="url-input"
                  type="text"
                  placeholder="Optional .exe path to launch (leave empty if app already running on CDP port)"
                  value={exePath}
                  onChange={(e) => setExePath(e.target.value)}
                />
              </div>
              <input
                className="url-input"
                style={{ width: 96, paddingLeft: 10 }}
                type="text"
                placeholder="9222"
                title="Chrome DevTools Protocol (CDP) port"
                value={cdpPort}
                onChange={(e) => setCdpPort(e.target.value)}
              />
            </>
          )}

          <button
            type="button"
            className={`toggle-chip ${includeAutoLayout ? 'active' : ''}`}
            onClick={() => setIncludeAutoLayout((v) => !v)}
            title="Convert CSS Flexbox containers to Figma Auto Layout"
          >
            <LayoutGrid size={13} />
            Auto Layout
          </button>

          <button className="btn btn-primary" type="submit" disabled={loading}>
            {loading ? <Loader2 size={14} className="spinner" /> : <Sparkles size={14} />}
            {loading ? 'Capturing...' : 'Convert'}
          </button>
        </form>
      </header>

      {error && (
        <div className="error-banner">
          <span>{error}</span>
          <button
            className="btn btn-secondary"
            style={{ height: 24, padding: '0 8px', fontSize: 11 }}
            onClick={() => setError(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Main 3-Pane Workspace */}
      <main className="workspace">
        {/* Left: Layer Tree */}
        <aside className="panel panel-left">
          <div className="panel-header">
            <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <Layers size={13} /> Layers
            </span>
            {doc && <span>{doc.stats.totalNodes}</span>}
          </div>
          {doc ? (
            <LayerTree
              root={doc.root}
              selectedId={selectedNode?.id ?? null}
              onSelect={setSelectedNode}
            />
          ) : (
            <div style={{ padding: 16, color: 'var(--text-muted)', fontSize: 12 }}>
              Capture a website to inspect its extracted Figma layer hierarchy.
            </div>
          )}
        </aside>

        {/* Center: Interactive Canvas */}
        <section className="canvas-area">
          <div className="canvas-toolbar">
            <div className="segmented">
              <button
                type="button"
                className={viewMode === 'layers' ? 'active' : ''}
                onClick={() => setViewMode('layers')}
              >
                <Eye size={13} />
                Extracted Layers
              </button>
              <button
                type="button"
                className={viewMode === 'screenshot' ? 'active' : ''}
                onClick={() => setViewMode('screenshot')}
                disabled={!doc?.previewScreenshot}
              >
                <Camera size={13} />
                Original Screenshot
              </button>
            </div>

            {doc && (
              <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                {doc.title} · {doc.viewport.width}×{Math.round(doc.root.height)} ·{' '}
                {doc.stats.durationMs}ms
              </div>
            )}

            <div className="segmented">
              {[0.5, 0.75, 1].map((z) => (
                <button
                  key={z}
                  type="button"
                  className={zoom === z ? 'active' : ''}
                  onClick={() => setZoom(z)}
                >
                  {Math.round(z * 100)}%
                </button>
              ))}
            </div>
          </div>

          {site && site.pages.length > 1 && (
            <div
              className="canvas-toolbar"
              style={{ gap: 6, justifyContent: 'flex-start', overflowX: 'auto' }}
            >
              <span style={{ fontSize: 11, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                Pages ({site.pages.length}):
              </span>
              {site.pages.map((p, idx) => (
                <button
                  key={p.id}
                  type="button"
                  className={`toggle-chip ${idx === activePageIdx ? 'active' : ''}`}
                  style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                  onClick={() => {
                    setActivePageIdx(idx);
                    setDoc(p);
                    setSelectedNode(p.root);
                  }}
                >
                  {p.path && p.path !== '/' ? p.path : 'Landing'}
                </button>
              ))}
            </div>
          )}

          <div className="canvas-viewport">
            {doc ? (
              <VisualPreview
                doc={doc}
                viewMode={viewMode}
                zoom={zoom}
                selectedId={selectedNode?.id ?? null}
                onSelect={setSelectedNode}
              />
            ) : (
              <div className="empty-state">
                <div
                  className="brand-badge"
                  style={{ width: 44, height: 44, borderRadius: 12, margin: '0 auto' }}
                >
                  <Figma size={22} />
                </div>
                <h2>Yoink any website or app into editable Figma layers</h2>
                <p>
                  Enter a URL or attach to a live Electron/Tauri desktop app to extract its layout,
                  typography, images, SVGs, and Style Guide — then import straight into Figma.
                </p>
                <div className="sample-links">
                  {SAMPLES.map((sample) => (
                    <button
                      key={sample}
                      type="button"
                      className="btn btn-secondary"
                      style={{ height: 28, fontSize: 11.5 }}
                      onClick={() => {
                        setUrl(sample);
                        runCapture(sample);
                      }}
                    >
                      {sample.replace('https://', '')}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Right: Node Inspector & Figma Export */}
        <aside className="panel panel-right">
          <div className="panel-header">
            <span>Design Inspector</span>
          </div>
          {doc && selectedNode ? (
            <NodeInspector doc={doc} site={site} node={selectedNode} />
          ) : (
            <div style={{ padding: 16, color: 'var(--text-muted)', fontSize: 12 }}>
              Select any layer to inspect its layout, typography, fills, and export options.
            </div>
          )}
        </aside>
      </main>
    </div>
  );
}
