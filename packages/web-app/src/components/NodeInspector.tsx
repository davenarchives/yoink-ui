import { useState } from 'react';
import {
  rgbaToCss,
  rgbaToHex,
  type DesignDocument,
  type DesignNode,
  type SiteDocument,
} from '@ui-figma/schema';
import { Check, Copy, Download, Figma } from 'lucide-react';

interface NodeInspectorProps {
  doc: DesignDocument;
  site?: SiteDocument | null;
  node: DesignNode;
}

export function NodeInspector({ doc, site, node }: NodeInspectorProps) {
  const [copied, setCopied] = useState<'id' | 'json' | null>(null);
  const exportId = site?.id ?? doc.id;

  const copyText = async (text: string, kind: 'id' | 'json') => {
    await navigator.clipboard.writeText(text);
    setCopied(kind);
    setTimeout(() => setCopied(null), 1800);
  };

  const getExportPayload = () => {
    if (site) {
      return {
        ...site,
        pages: site.pages.map(({ previewScreenshot: _omit, ...p }) => p),
      };
    }
    const { previewScreenshot: _omit, ...exportDoc } = doc;
    return exportDoc;
  };

  const downloadJson = () => {
    const blob = new Blob([JSON.stringify(getExportPayload(), null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `yoinkui-${exportId}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="panel-body" style={{ padding: 0 }}>
      {/* Export to Figma */}
      <div className="inspector-section">
        <div className="export-card">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
            <Figma size={15} color="#0d99ff" />
            <span>Import into Figma</span>
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
            Paste this Capture ID into the <strong>YoinkUI</strong> Figma plugin, or copy the JSON directly.
          </div>
          <div className="capture-id-pill">
            <span>{exportId}</span>
            <button
              className="btn btn-secondary"
              style={{ height: 24, padding: '0 8px', fontSize: 11 }}
              onClick={() => copyText(exportId, 'id')}
            >
              {copied === 'id' ? <Check size={12} color="#22c55e" /> : <Copy size={12} />}
              {copied === 'id' ? 'Copied' : 'Copy ID'}
            </button>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              className="btn btn-primary"
              style={{ flex: 1, height: 30, fontSize: 12 }}
              onClick={() => copyText(JSON.stringify(getExportPayload()), 'json')}
            >
              {copied === 'json' ? <Check size={13} /> : <Copy size={13} />}
              {copied === 'json' ? 'JSON Copied' : 'Copy JSON'}
            </button>
            <button
              className="btn btn-secondary"
              style={{ height: 30, padding: '0 10px' }}
              onClick={downloadJson}
              title="Download Design JSON"
            >
              <Download size={13} />
            </button>
          </div>
        </div>
      </div>

      {/* Selected Layer Header */}
      <div className="inspector-section">
        <div className="inspector-title">
          <span>Selected Layer</span>
          <span style={{ color: 'var(--accent)' }}>{node.type}</span>
        </div>
        <div style={{ fontWeight: 600, marginBottom: 8, wordBreak: 'break-word' }}>
          {node.name}
        </div>
        <div className="prop-grid">
          <div className="prop-cell">
            <span>X</span>
            <span>{Math.round(node.x)}</span>
          </div>
          <div className="prop-cell">
            <span>Y</span>
            <span>{Math.round(node.y)}</span>
          </div>
          <div className="prop-cell">
            <span>W</span>
            <span>{Math.round(node.width)}</span>
          </div>
          <div className="prop-cell">
            <span>H</span>
            <span>{Math.round(node.height)}</span>
          </div>
          <div className="prop-cell">
            <span>Opacity</span>
            <span>{Math.round(node.opacity * 100)}%</span>
          </div>
          <div className="prop-cell">
            <span>Radius</span>
            <span>{Math.round(node.cornerRadius[0])}px</span>
          </div>
        </div>
      </div>

      {/* Auto Layout */}
      {node.autoLayout && (
        <div className="inspector-section">
          <div className="inspector-title">
            <span>Auto Layout</span>
            <span className="al-badge">{node.autoLayout.direction}</span>
          </div>
          <div className="prop-grid">
            <div className="prop-cell">
              <span>Gap</span>
              <span>{node.autoLayout.gap}px</span>
            </div>
            <div className="prop-cell">
              <span>Align</span>
              <span>{node.autoLayout.counterAxisAlign}</span>
            </div>
            <div className="prop-cell">
              <span>Pad X</span>
              <span>
                {node.autoLayout.paddingLeft}/{node.autoLayout.paddingRight}
              </span>
            </div>
            <div className="prop-cell">
              <span>Pad Y</span>
              <span>
                {node.autoLayout.paddingTop}/{node.autoLayout.paddingBottom}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Typography */}
      {node.text && (
        <div className="inspector-section">
          <div className="inspector-title">Typography</div>
          <div className="prop-grid" style={{ marginBottom: 6 }}>
            <div className="prop-cell" style={{ gridColumn: '1 / -1' }}>
              <span>Font</span>
              <span>{node.text.fontFamily}</span>
            </div>
            <div className="prop-cell">
              <span>Size</span>
              <span>{node.text.fontSize}px</span>
            </div>
            <div className="prop-cell">
              <span>Weight</span>
              <span>{node.text.fontWeight}</span>
            </div>
          </div>
          <div className="swatch-row">
            <span className="swatch" style={{ background: rgbaToCss(node.text.color) }} />
            <span>{rgbaToHex(node.text.color)}</span>
          </div>
        </div>
      )}

      {/* Fills */}
      {node.fills.length > 0 && (
        <div className="inspector-section">
          <div className="inspector-title">Fills ({node.fills.length})</div>
          {node.fills.map((fill, i) => (
            <div className="swatch-row" key={i}>
              {fill.type === 'SOLID' && (
                <>
                  <span className="swatch" style={{ background: rgbaToCss(fill.color) }} />
                  <span>{rgbaToHex(fill.color)}</span>
                  <span style={{ marginLeft: 'auto', color: 'var(--text-muted)' }}>
                    {Math.round(fill.color.a * 100)}%
                  </span>
                </>
              )}
              {fill.type === 'GRADIENT_LINEAR' && (
                <>
                  <span
                    className="swatch"
                    style={{
                      background: `linear-gradient(${fill.angleDeg}deg, ${fill.stops
                        .map((s) => rgbaToCss(s.color))
                        .join(', ')})`,
                    }}
                  />
                  <span>Linear Gradient ({fill.angleDeg}°)</span>
                </>
              )}
              {fill.type === 'IMAGE' && (
                <>
                  <span className="swatch" style={{ background: '#34d399' }} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    Image ({fill.imageBase64 ? 'Embedded' : 'URL'})
                  </span>
                </>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Strokes */}
      {node.strokes.length > 0 && (
        <div className="inspector-section">
          <div className="inspector-title">Strokes</div>
          {node.strokes.map((stroke, i) => (
            <div className="swatch-row" key={i}>
              <span className="swatch" style={{ background: rgbaToCss(stroke.color) }} />
              <span>{rgbaToHex(stroke.color)}</span>
              <span style={{ marginLeft: 'auto', color: 'var(--text-muted)' }}>
                {stroke.weight}px
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Capture Stats */}
      <div className="inspector-section">
        <div className="inspector-title">Document Stats</div>
        <div className="prop-grid">
          <div className="prop-cell">
            <span>Nodes</span>
            <span>{doc.stats.totalNodes}</span>
          </div>
          <div className="prop-cell">
            <span>Text</span>
            <span>{doc.stats.textNodes}</span>
          </div>
          <div className="prop-cell">
            <span>Images</span>
            <span>{doc.stats.imageNodes}</span>
          </div>
          <div className="prop-cell">
            <span>SVGs</span>
            <span>{doc.stats.svgNodes}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
