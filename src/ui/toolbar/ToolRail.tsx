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

/**
 * Figma UI3-inspired floating bottom-center Studio Tool Dock.
 */
export const ToolRail: React.FC = () => {
  const activeToolId = useEditorStore((s) => s.activeToolId);
  const setActiveTool = useEditorStore((s) => s.setActiveTool);
  const tools = toolRegistry.list();

  return (
    <nav className="figma-floating-dock" aria-label="Studio Tools">
      {tools.map((tool) => {
        const Icon = ICON_MAP[tool.iconName] ?? MousePointer2;
        const isActive = tool.id === activeToolId;
        return (
          <button
            key={tool.id}
            type="button"
            className={`dock-tool-btn ${isActive ? 'active' : ''}`}
            title={`${tool.name} (${tool.shortcut}) — ${tool.description}`}
            onClick={() => setActiveTool(tool.id)}
          >
            <Icon size={17} strokeWidth={2.1} />
            <span className="dock-tool-label">{tool.shortLabel}</span>
            <kbd className="dock-tool-kbd">{tool.shortcut}</kbd>
          </button>
        );
      })}
    </nav>
  );
};
