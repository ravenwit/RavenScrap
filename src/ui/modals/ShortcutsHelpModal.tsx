import React, { useMemo, useState } from 'react';
import { Keyboard, Search, X } from 'lucide-react';
import { useEditorStore } from '@ui/store/useEditorStore';

type ShortcutCategory = 'timeline' | 'audio' | 'photo' | 'general';

interface ShortcutItem {
  keys: string[];
  action: string;
  detail?: string;
}

interface ShortcutSection {
  id: string;
  title: string;
  category: ShortcutCategory;
  items: ShortcutItem[];
}

const SHORTCUT_SECTIONS: readonly ShortcutSection[] = [
  {
    id: 'timeline-zoom',
    title: 'Timeline Zoom & Track Heights (Premiere Pro)',
    category: 'timeline',
    items: [
      { keys: ['='], action: 'Zoom In Timeline', detail: 'Anchored on playhead' },
      { keys: ['-'], action: 'Zoom Out Timeline', detail: 'Down to 4-hour overview' },
      { keys: ['\\'], action: 'Zoom to Fit Sequence', detail: 'Press again to restore zoom (or Shift+Z)' },
      { keys: ['Alt / Opt', 'Scroll'], action: 'Zoom Timeline at Cursor', detail: 'Also Cmd/Ctrl + Scroll' },
      { keys: ['Shift', '='], action: 'Expand All Tracks', detail: 'Taller video & audio lanes' },
      { keys: ['Shift', '-'], action: 'Shrink All Tracks' },
      { keys: ['Cmd / Ctrl', '='], action: 'Expand Video Tracks' },
      { keys: ['Cmd / Ctrl', '-'], action: 'Shrink Video Tracks' },
      { keys: ['Alt / Opt', '='], action: 'Expand Audio Tracks', detail: 'More room for volume curves' },
      { keys: ['Alt / Opt', '-'], action: 'Shrink Audio Tracks' },
      { keys: ['Shift', '0'], action: 'Reset Track Heights' },
      { keys: ['Alt / Opt', 'Scroll (Headers)'], action: 'Zoom Hovered Track Height', detail: 'Over left track headers' },
      { keys: ['Shift', 'Scroll'], action: 'Pan Timeline Horizontally' },
    ],
  },
  {
    id: 'timeline-playback',
    title: 'Playback & Sequence Editing',
    category: 'timeline',
    items: [
      { keys: ['Space'], action: 'Play / Pause Sequence' },
      { keys: ['←', '→'], action: 'Step 1 Frame Back / Forward' },
      { keys: ['Shift', '← / →'], action: 'Jump 10 Frames Back / Forward' },
      { keys: ['Home'], action: 'Jump to Sequence Start' },
      { keys: ['End'], action: 'Jump to Sequence End' },
      { keys: ['Cmd / Ctrl', 'K'], action: 'Razor Split at Playhead' },
      { keys: ['Backspace / Del'], action: 'Remove Selected Clip from Timeline', detail: 'Leaves gap; keeps layer in Craft Layers' },
      { keys: ['Shift', 'Backspace'], action: 'Ripple Delete Selected Clip', detail: 'Closes gap; keeps layer in Craft Layers' },
      { keys: ['Alt / Opt', 'Drag Clip'], action: 'Slip Media In-Point', detail: 'Keeps clip bounds fixed' },
      { keys: ['Drag Seq End'], action: 'Extend / Trim Sequence Length', detail: 'Auto-scrolls past right edge' },
    ],
  },
  {
    id: 'audio-keyframes',
    title: 'Audio Keyframes, Fades & Curves',
    category: 'audio',
    items: [
      { keys: ['Click Line'], action: 'Add Audio Volume Keyframe', detail: 'Click yellow rubberband on clip' },
      { keys: ['Drag Diamond'], action: 'Adjust Gain & Timestamp', detail: 'Drag vertically (dB) or horizontally' },
      { keys: ['Alt / Opt', 'Click Diamond'], action: 'Delete Keyframe' },
      { keys: ['Backspace / Del'], action: 'Delete Selected Keyframe' },
      { keys: ['Drag Top Corners'], action: 'Adjust Fade In / Fade Out Duration', detail: 'Choose curve shape in Inspector' },
    ],
  },
  {
    id: 'photo-tools',
    title: 'Photo Studio, Cropping, Cutting & Masking',
    category: 'photo',
    items: [
      { keys: ['V'], action: 'Select & Transform Tool' },
      { keys: ['K'], action: 'Crop & Straighten Tool', detail: 'Enter to Apply · Esc to Cancel · Arrows pan crop box' },
      { keys: ['←', '→', '↑', '↓'], action: 'Nudge Selected Piece or Group (1px)', detail: 'Shift + Arrows for 10px · Alt + Arrows in Video Mode' },
      { keys: ['C'], action: 'Cut Group (Rip / Freehand / Shape)', detail: 'Press again or Shift+C to cycle' },
      { keys: ['R', 'L', 'S'], action: 'Direct Cut Tools', detail: 'Rip Line / Freehand Lasso / Shape Cut' },
      { keys: ['M'], action: 'Mask Group (Brush / Gradient / Wand)', detail: 'Press again or Shift+M to cycle' },
      { keys: ['B', 'G', 'W'], action: 'Direct Mask Tools', detail: 'Brush / Gradient / Object Wand' },
      { keys: ['['], action: 'Decrease Brush Size' },
      { keys: [']'], action: 'Increase Brush Size' },
      { keys: ['X'], action: 'Flip Mask Paint / Erase' },
      { keys: ['O'], action: 'Toggle Red Mask Overlay', detail: 'Also \\ in Photo Studio' },
      { keys: ['H'], action: 'Hand Pan Tool', detail: 'Or hold Space in Photo Mode' },
    ],
  },
  {
    id: 'groups-and-develop',
    title: 'Layer Groups & Develop Copy / Paste',
    category: 'photo',
    items: [
      { keys: ['Cmd / Ctrl', 'G'], action: 'Group Selected Layers', detail: 'Combine into a collapsible folder for collective transform & visibility' },
      { keys: ['Cmd / Ctrl', 'Shift', 'G'], action: 'Ungroup Selected Group', detail: 'Dissolve folder while keeping all member layers intact' },
      { keys: ['Shift', 'Click'], action: 'Multi-Select Layers', detail: 'Toggle layers on canvas or select a range in the Layers list' },
      { keys: ['Double-Click'], action: 'Select Layer Inside Group', detail: 'Edit an individual piece on canvas without ungrouping (or Cmd/Ctrl + Click)' },
      { keys: ['Cmd / Ctrl', 'Shift', 'C'], action: 'Copy Develop Settings', detail: 'Copies Tone, Curves, HSL, Grading, Details & Grain from active layer or mask' },
      { keys: ['Cmd / Ctrl', 'Shift', 'V'], action: 'Paste Develop Settings', detail: 'Pastes onto any other layer, local adjustment mask, or entire group' },
    ],
  },
  {
    id: 'general',
    title: 'Workspace & History',
    category: 'general',
    items: [
      { keys: ['Cmd / Ctrl', 'Z'], action: 'Undo' },
      { keys: ['Cmd / Ctrl', 'Shift', 'Z'], action: 'Redo', detail: 'Also Cmd/Ctrl + Y' },
      { keys: ['Cmd / Ctrl', 'D'], action: 'Duplicate Selected Layer or Group' },
      {
        keys: ['Cmd / Ctrl', 'Shift', 'E'],
        action: 'Snap Artboard / Video Frame to Layer',
        detail: 'Photo: 1:1 Artboard Snap · Video: Fixed-Duration Freeze Clip',
      },
      {
        keys: ['Cmd / Ctrl', 'Alt / Opt', 'Shift', 'E'],
        action: 'Snap Visible Layers Only (Transparent PNG)',
        detail: 'Omits backdrop surface for instant transparent cutout layers',
      },
      { keys: ['Cmd / Ctrl', '\\'], action: 'Toggle Sidebars (Focus Mode)' },
      { keys: ['?'], action: 'Toggle This Shortcuts Guide', detail: 'Esc to close' },
    ],
  },
];

const FILTER_TABS: ReadonlyArray<{ id: 'all' | ShortcutCategory; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'timeline', label: 'Timeline' },
  { id: 'audio', label: 'Audio' },
  { id: 'photo', label: 'Photo & Masks' },
  { id: 'general', label: 'Workspace' },
];

export const ShortcutsHelpModal: React.FC = () => {
  const isOpen = useEditorStore((s) => s.isShortcutsHelpOpen);
  const workspaceMode = useEditorStore((s) => s.workspaceMode);
  const setShortcutsHelpOpen = useEditorStore((s) => s.setShortcutsHelpOpen);

  const [activeFilter, setActiveFilter] = useState<'all' | ShortcutCategory>('all');
  const [query, setQuery] = useState('');

  const filteredSections = useMemo(() => {
    const q = query.trim().toLowerCase();
    return SHORTCUT_SECTIONS.filter(
      (sec) => activeFilter === 'all' || sec.category === activeFilter
    )
      .map((sec) => ({
        ...sec,
        items: q
          ? sec.items.filter(
              (item) =>
                item.action.toLowerCase().includes(q) ||
                (item.detail?.toLowerCase().includes(q) ?? false) ||
                item.keys.some((k) => k.toLowerCase().includes(q))
            )
          : sec.items,
      }))
      .filter((sec) => sec.items.length > 0);
  }, [activeFilter, query]);

  if (!isOpen) return null;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Keyboard Shortcuts Guide"
      onClick={() => setShortcutsHelpOpen(false)}
    >
      <div
        className="modal-card shortcuts-modal-card"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shortcuts-modal-header">
          <div className="shortcuts-modal-title-wrap">
            <span className="shortcuts-modal-icon">
              <Keyboard size={15} />
            </span>
            <div>
              <h2 className="shortcuts-modal-title">Keyboard Shortcuts & Controls</h2>
              <p className="shortcuts-modal-sub">
                Active Mode: {workspaceMode === 'video' ? 'Video Motion Studio' : 'Photo Studio'} ·
                Press <kbd className="shortcut-kbd">?</kbd> anytime to open or <kbd className="shortcut-kbd">Esc</kbd> to close
              </p>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-icon"
            title="Close Shortcuts Guide (Esc)"
            onClick={() => setShortcutsHelpOpen(false)}
          >
            <X size={15} />
          </button>
        </div>

        <div className="shortcuts-toolbar">
          <div className="shortcuts-filter-tabs">
            {FILTER_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={`mini-chip ${activeFilter === tab.id ? 'active' : ''}`}
                onClick={() => setActiveFilter(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <label className="shortcuts-search-box">
            <Search size={12} />
            <input
              type="text"
              placeholder="Filter shortcuts…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
        </div>

        <div className="shortcuts-scroll-body">
          {filteredSections.length === 0 ? (
            <div className="shortcuts-empty">No matching shortcuts for “{query}”.</div>
          ) : (
            filteredSections.map((section) => (
              <div key={section.id} className="shortcuts-section">
                <div className="shortcuts-section-title">{section.title}</div>
                <div className="shortcuts-list">
                  {section.items.map((item) => (
                    <div key={`${section.id}_${item.action}`} className="shortcut-row">
                      <div className="shortcut-desc">
                        <span className="shortcut-action">{item.action}</span>
                        {item.detail && (
                          <span className="shortcut-detail">{item.detail}</span>
                        )}
                      </div>
                      <div className="shortcut-keys">
                        {item.keys.map((k, idx) => (
                          <React.Fragment key={`${k}_${idx}`}>
                            {idx > 0 && <span className="shortcut-plus">+</span>}
                            <kbd className="shortcut-kbd">{k}</kbd>
                          </React.Fragment>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
