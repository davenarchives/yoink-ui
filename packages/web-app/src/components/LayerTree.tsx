import { useState } from 'react';
import type { DesignNode } from '@ui-figma/schema';
import {
  ChevronDown,
  ChevronRight,
  Frame,
  Image as ImageIcon,
  Shapes,
  Square,
  Type,
} from 'lucide-react';

interface LayerTreeProps {
  root: DesignNode;
  selectedId: string | null;
  onSelect: (node: DesignNode) => void;
}

function NodeIcon({ type }: { type: DesignNode['type'] }) {
  switch (type) {
    case 'TEXT':
      return <Type size={13} color="#60a5fa" />;
    case 'IMAGE':
      return <ImageIcon size={13} color="#34d399" />;
    case 'SVG':
      return <Shapes size={13} color="#f472b6" />;
    case 'RECTANGLE':
      return <Square size={12} color="#fbbf24" />;
    default:
      return <Frame size={13} color="#a78bfa" />;
  }
}

function matchesFilter(node: DesignNode, query: string): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  if (
    node.name.toLowerCase().includes(q) ||
    node.type.toLowerCase().includes(q) ||
    node.text?.characters.toLowerCase().includes(q)
  ) {
    return true;
  }
  return node.children.some((c) => matchesFilter(c, q));
}

function TreeItem({
  node,
  depth,
  selectedId,
  onSelect,
  filter,
}: {
  node: DesignNode;
  depth: number;
  selectedId: string | null;
  onSelect: (node: DesignNode) => void;
  filter: string;
}) {
  const [expanded, setExpanded] = useState(depth < 2);
  if (!matchesFilter(node, filter)) return null;

  const hasChildren = node.children.length > 0;
  const isOpen = filter ? true : expanded;

  return (
    <div>
      <div
        className={`tree-row ${selectedId === node.id ? 'selected' : ''}`}
        style={{ paddingLeft: `${depth * 14 + 4}px` }}
        onClick={() => onSelect(node)}
      >
        <span
          className="tree-chevron"
          onClick={(e) => {
            if (!hasChildren) return;
            e.stopPropagation();
            setExpanded((prev) => !prev);
          }}
        >
          {hasChildren ? (
            isOpen ? (
              <ChevronDown size={12} />
            ) : (
              <ChevronRight size={12} />
            )
          ) : null}
        </span>
        <NodeIcon type={node.type} />
        <span className="tree-label" title={node.name}>
          {node.name}
        </span>
        {node.autoLayout && (
          <span className="al-badge" title="Flex Auto Layout">
            AL
          </span>
        )}
      </div>
      {hasChildren && isOpen && (
        <div>
          {node.children.map((child) => (
            <TreeItem
              key={child.id}
              node={child}
              depth={depth + 1}
              selectedId={selectedId}
              onSelect={onSelect}
              filter={filter}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function LayerTree({ root, selectedId, onSelect }: LayerTreeProps) {
  const [filter, setFilter] = useState('');

  return (
    <>
      <div className="search-box">
        <input
          type="text"
          placeholder="Filter layers..."
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      </div>
      <div className="panel-body">
        <TreeItem
          node={root}
          depth={0}
          selectedId={selectedId}
          onSelect={onSelect}
          filter={filter}
        />
      </div>
    </>
  );
}
