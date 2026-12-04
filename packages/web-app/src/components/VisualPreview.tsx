import type { CSSProperties } from 'react';
import { rgbaToCss, type DesignDocument, type DesignNode } from '@ui-figma/schema';

interface VisualPreviewProps {
  doc: DesignDocument;
  viewMode: 'layers' | 'screenshot';
  zoom: number;
  selectedId: string | null;
  onSelect: (node: DesignNode) => void;
}

function buildBackground(node: DesignNode): string | undefined {
  const layers: string[] = [];
  for (const fill of [...node.fills].reverse()) {
    if (fill.type === 'IMAGE') {
      const src = fill.imageBase64
        ? `data:image/png;base64,${fill.imageBase64}`
        : fill.imageUrl;
      if (src) layers.push(`url("${src}") center / ${fill.scaleMode === 'FIT' ? 'contain' : 'cover'} no-repeat`);
    } else if (fill.type === 'GRADIENT_LINEAR') {
      const stops = fill.stops
        .map((s) => `${rgbaToCss(s.color)} ${Math.round(s.position * 100)}%`)
        .join(', ');
      layers.push(`linear-gradient(${fill.angleDeg}deg, ${stops})`);
    } else if (fill.type === 'SOLID') {
      layers.push(rgbaToCss(fill.color));
    }
  }
  return layers.length > 0 ? layers.join(', ') : undefined;
}

function RenderedNode({
  node,
  isRoot,
  selectedId,
  onSelect,
}: {
  node: DesignNode;
  isRoot?: boolean;
  selectedId: string | null;
  onSelect: (node: DesignNode) => void;
}) {
  const isSelected = selectedId === node.id;

  const boxShadow =
    node.effects.length > 0
      ? node.effects
          .map(
            (e) =>
              `${e.type === 'INNER_SHADOW' ? 'inset ' : ''}${e.offsetX}px ${e.offsetY}px ${e.radius}px ${e.spread}px ${rgbaToCss(e.color)}`
          )
          .join(', ')
      : undefined;

  const stroke = node.strokes[0];
  const border = stroke ? `${stroke.weight}px solid ${rgbaToCss(stroke.color)}` : undefined;

  const style: CSSProperties = {
    position: isRoot ? 'relative' : 'absolute',
    left: isRoot ? 0 : node.x,
    top: isRoot ? 0 : node.y,
    width: node.width,
    height: node.height,
    opacity: node.opacity,
    overflow: node.clipsContent ? 'hidden' : 'visible',
    borderRadius: `${node.cornerRadius[0]}px ${node.cornerRadius[1]}px ${node.cornerRadius[2]}px ${node.cornerRadius[3]}px`,
    background: buildBackground(node),
    border,
    boxShadow,
    outline: isSelected ? '2px solid #0d99ff' : undefined,
    outlineOffset: isSelected ? '-1px' : undefined,
    cursor: 'pointer',
  };

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    onSelect(node);
  };

  if (node.type === 'TEXT' && node.text) {
    return (
      <div
        onClick={handleClick}
        style={{
          ...style,
          fontFamily: node.text.fontFamily,
          fontSize: node.text.fontSize,
          fontWeight: node.text.fontWeight,
          fontStyle: node.text.fontStyle,
          lineHeight: node.text.lineHeightPx ? `${node.text.lineHeightPx}px` : 'normal',
          letterSpacing: node.text.letterSpacingPx ? `${node.text.letterSpacingPx}px` : undefined,
          color: rgbaToCss(node.text.color),
          textAlign: node.text.textAlign.toLowerCase() as CSSProperties['textAlign'],
          textDecoration:
            node.text.textDecoration === 'UNDERLINE'
              ? 'underline'
              : node.text.textDecoration === 'STRIKETHROUGH'
                ? 'line-through'
                : 'none',
          whiteSpace: 'pre-wrap',
          pointerEvents: 'auto',
        }}
      >
        {node.text.characters}
      </div>
    );
  }

  if (node.type === 'SVG' && node.svgMarkup) {
    return (
      <div
        onClick={handleClick}
        style={style}
        dangerouslySetInnerHTML={{ __html: node.svgMarkup }}
      />
    );
  }

  return (
    <div onClick={handleClick} style={style}>
      {node.children.map((child) => (
        <RenderedNode
          key={child.id}
          node={child}
          selectedId={selectedId}
          onSelect={onSelect}
        />
      ))}
    </div>
  );
}

export function VisualPreview({
  doc,
  viewMode,
  zoom,
  selectedId,
  onSelect,
}: VisualPreviewProps) {
  return (
    <div
      className="artboard-frame"
      style={{
        width: doc.root.width,
        height: doc.root.height,
        transform: `scale(${zoom})`,
        marginBottom: `${doc.root.height * (zoom - 1)}px`,
      }}
    >
      {viewMode === 'screenshot' && doc.previewScreenshot ? (
        <img
          src={doc.previewScreenshot}
          alt={doc.title}
          style={{ width: '100%', height: 'auto', display: 'block' }}
        />
      ) : (
        <RenderedNode
          node={doc.root}
          isRoot
          selectedId={selectedId}
          onSelect={onSelect}
        />
      )}
    </div>
  );
}
