import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Blend,
  Check,
  ChevronDown,
  Crop,
  Hand,
  Lasso,
  MousePointer2,
  Paintbrush,
  Scissors,
  Shapes,
  WandSparkles,
  type LucideIcon,
} from 'lucide-react';
import {
  buildToolDockSlots,
  toolRegistry,
  type ToolGroupId,
  type ToolPlugin,
} from '@core/registries/registry';
import { useEditorStore } from '@ui/store/useEditorStore';

export const TOOL_ICON_MAP: Record<string, LucideIcon> = {
  MousePointer2,
  Crop,
  Scissors,
  Lasso,
  Shapes,
  Paintbrush,
  Blend,
  WandSparkles,
  Hand,
};

const SUBTOOL_FLYOUT_HINTS: Record<string, string> = {
  'rip-line': 'Tear across pieces (Single or Multi-Rip)',
  'freehand-cut': 'Draw a freehand loop to punch or trim',
  'shape-cut': 'Punch circle, rect, heart, star, or triangle',
  'mask-brush': 'Paint or erase with 5 craft & studio tips',
  'mask-gradient': 'Live Linear, Radial & Horizon Band fades',
  'mask-object': 'Project cutouts, Magic Wand, Lasso & Shapes',
};

const LONG_PRESS_MS = 350;

/**
 * Figma UI3-inspired 4-slot floating bottom-center Studio Tool Dock
 * (`Select`, `Cut ▾`, `Mask ▾`, `Pan`) with last-used sub-tool memory & upward flyouts.
 */
export const ToolRail: React.FC = () => {
  const activeToolId = useEditorStore((s) => s.activeToolId);
  const lastToolByGroup = useEditorStore((s) => s.lastToolByGroup);
  const setActiveTool = useEditorStore((s) => s.setActiveTool);
  const activateToolGroup = useEditorStore((s) => s.activateToolGroup);

  const [openFlyoutGroup, setOpenFlyoutGroup] = useState<ToolGroupId | null>(null);
  const dockRef = useRef<HTMLElement>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressNextClickRef = useRef(false);

  const tools = toolRegistry.list();
  const dockSlots = useMemo(() => buildToolDockSlots(tools), [tools]);

  const clearLongPressTimer = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  // Close flyout automatically when active tool changes via keyboard shortcut or HUD
  useEffect(() => {
    setOpenFlyoutGroup(null);
  }, [activeToolId]);

  // Dismiss flyout on outside pointerdown or Escape key (capture phase so layers aren't deselected)
  useEffect(() => {
    if (!openFlyoutGroup) return;

    const onPointerDown = (e: PointerEvent) => {
      if (dockRef.current && !dockRef.current.contains(e.target as Node)) {
        setOpenFlyoutGroup(null);
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpenFlyoutGroup(null);
      }
    };

    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [openFlyoutGroup]);

  useEffect(() => () => clearLongPressTimer(), []);

  const handleGroupPointerDown = (
    e: React.PointerEvent,
    group: ToolGroupId
  ) => {
    clearLongPressTimer();
    suppressNextClickRef.current = false;
    if (e.pointerType === 'mouse') return;

    longPressTimerRef.current = setTimeout(() => {
      suppressNextClickRef.current = true;
      setOpenFlyoutGroup(group);
    }, LONG_PRESS_MS);
  };

  const resolveDisplayedGroupTool = (
    group: ToolGroupId,
    groupTools: ToolPlugin[]
  ): ToolPlugin => {
    const activeMatch = groupTools.find((t) => t.id === activeToolId);
    if (activeMatch) return activeMatch;
    const rememberedId = lastToolByGroup[group];
    return (
      groupTools.find((t) => t.id === rememberedId) ?? groupTools[0]
    );
  };

  return (
    <nav
      ref={dockRef}
      className="figma-floating-dock"
      aria-label="Studio Tools"
    >
      {dockSlots.map((slot) => {
        if (slot.kind === 'standalone') {
          const { tool } = slot;
          const Icon = TOOL_ICON_MAP[tool.iconName] ?? MousePointer2;
          const isActive = tool.id === activeToolId;
          return (
            <button
              key={tool.id}
              type="button"
              className={`dock-tool-btn ${isActive ? 'active' : ''}`}
              aria-pressed={isActive}
              title={`${tool.name} (${tool.shortcut}) — ${tool.description}`}
              onClick={() => {
                setOpenFlyoutGroup(null);
                setActiveTool(tool.id);
              }}
            >
              <Icon size={17} strokeWidth={2.1} aria-hidden="true" />
              <span className="dock-tool-label">{tool.shortLabel}</span>
              <kbd className="dock-tool-kbd">{tool.shortcut}</kbd>
            </button>
          );
        }

        const isGroupActive = slot.tools.some((t) => t.id === activeToolId);
        const isFlyoutOpen = openFlyoutGroup === slot.group;
        const currentTool = resolveDisplayedGroupTool(slot.group, slot.tools);
        const CurrentIcon = TOOL_ICON_MAP[currentTool.iconName] ?? Scissors;
        const displayLabel = isGroupActive
          ? currentTool.shortLabel
          : slot.groupLabel;
        const displayKbd = isGroupActive
          ? currentTool.shortcut
          : slot.groupShortcut;

        return (
          <div
            key={`group-${slot.group}`}
            className={`dock-group-slot group-${slot.group} ${
              isGroupActive ? 'active' : ''
            } ${isFlyoutOpen ? 'flyout-open' : ''}`}
          >
            <div className="dock-split-pill">
              <button
                type="button"
                className="dock-group-main-btn"
                aria-pressed={isGroupActive}
                title={
                  isGroupActive
                    ? `${currentTool.name} (${currentTool.shortcut}) — Click to switch ${slot.groupLabel} tool (${slot.groupShortcut} / Shift+${slot.groupShortcut})`
                    : `${slot.groupLabel}: ${currentTool.name} (${slot.groupShortcut} or ${currentTool.shortcut})`
                }
                onPointerDown={(e) => handleGroupPointerDown(e, slot.group)}
                onPointerUp={clearLongPressTimer}
                onPointerCancel={clearLongPressTimer}
                onPointerLeave={clearLongPressTimer}
                onClick={() => {
                  if (suppressNextClickRef.current) {
                    suppressNextClickRef.current = false;
                    return;
                  }
                  if (isGroupActive) {
                    setOpenFlyoutGroup((prev) =>
                      prev === slot.group ? null : slot.group
                    );
                  } else {
                    setOpenFlyoutGroup(null);
                    activateToolGroup(slot.group);
                  }
                }}
              >
                <span className={`dock-group-dot dot-${slot.group}`} aria-hidden="true" />
                <CurrentIcon size={17} strokeWidth={2.1} aria-hidden="true" />
                <span className="dock-tool-label">{displayLabel}</span>
                <kbd className="dock-tool-kbd">{displayKbd}</kbd>
              </button>

              <button
                type="button"
                className="dock-group-chevron-btn"
                aria-label={`Choose ${slot.groupLabel} sub-tool`}
                aria-expanded={isFlyoutOpen}
                aria-haspopup="menu"
                title={`All ${slot.groupLabel} tools (${slot.groupShortcut} / Shift+${slot.groupShortcut})`}
                onClick={(e) => {
                  e.stopPropagation();
                  setOpenFlyoutGroup((prev) =>
                    prev === slot.group ? null : slot.group
                  );
                }}
              >
                <ChevronDown
                  size={13}
                  strokeWidth={2.4}
                  className={`dock-chevron-icon ${isFlyoutOpen ? 'open' : ''}`}
                />
              </button>
            </div>

            {isFlyoutOpen && (
              <div
                className={`dock-flyout-menu flyout-${slot.group}`}
                role="menu"
                aria-label={`${slot.groupLabel} tools`}
              >
                <div className="dock-flyout-header">
                  <span>{slot.groupLabel} Tools</span>
                  <span className="dock-flyout-cycle-hint">
                    {slot.groupShortcut} · Shift+{slot.groupShortcut}
                  </span>
                </div>
                {slot.tools.map((subTool) => {
                  const SubIcon =
                    TOOL_ICON_MAP[subTool.iconName] ?? MousePointer2;
                  const isSubActive = subTool.id === activeToolId;
                  const isRemembered =
                    !isGroupActive && currentTool.id === subTool.id;
                  const hint =
                    SUBTOOL_FLYOUT_HINTS[subTool.id] ?? subTool.description;

                  return (
                    <button
                      key={subTool.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={isSubActive}
                      className={`dock-flyout-item ${
                        isSubActive ? 'active' : ''
                      } ${isRemembered ? 'remembered' : ''}`}
                      onClick={() => {
                        setActiveTool(subTool.id);
                        setOpenFlyoutGroup(null);
                      }}
                    >
                      <div className="dock-flyout-icon">
                        <SubIcon size={16} strokeWidth={2.1} />
                      </div>
                      <div className="dock-flyout-text">
                        <div className="dock-flyout-title-row">
                          <span className="dock-flyout-name">
                            {subTool.name}
                          </span>
                          {isSubActive && (
                            <Check size={12} className="dock-flyout-check" />
                          )}
                        </div>
                        <span className="dock-flyout-hint">{hint}</span>
                      </div>
                      <kbd className="dock-flyout-kbd">{subTool.shortcut}</kbd>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </nav>
  );
};
