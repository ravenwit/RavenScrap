import React from 'react';
import {
  Hand,
  Lasso,
  MousePointer2,
  Paintbrush,
  Scissors,
  Shapes,
  type LucideIcon,
} from 'lucide-react';
import { toolRegistry } from '@core/registries/registry';
import { useEditorStore } from '@ui/store/useEditorStore';

const ICON_MAP: Record<string, LucideIcon> = {
  MousePointer2,
  Scissors,
  Lasso,
  Shapes,
  Paintbrush,
  Hand,
};

export const ToolRail: React.FC = () => {
  const activeToolId = useEditorStore((s) => s.activeToolId);
  const setActiveTool = useEditorStore((s) => s.setActiveTool);
  const tools = toolRegistry.list();

  return (
    <aside className="tool-rail" aria-label="Studio Tools">
      {tools.map((tool) => {
        const Icon = ICON_MAP[tool.iconName] ?? MousePointer2;
        const isActive = tool.id === activeToolId;
        return (
          <button
            key={tool.id}
            className={`tool-btn ${isActive ? 'active' : ''}`}
            title={`${tool.name} (${tool.shortcut}) — ${tool.description}`}
            onClick={() => setActiveTool(tool.id)}
          >
            <Icon size={19} strokeWidth={2} />
            <span className="tool-btn-label">{tool.shortLabel}</span>
          </button>
        );
      })}
    </aside>
  );
};
