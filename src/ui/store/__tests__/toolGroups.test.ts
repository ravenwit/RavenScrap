import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildToolDockSlots,
  getToolsInGroup,
  toolRegistry,
  type ToolPlugin,
} from '@core/registries/registry';
import { registerDefaultPlugins } from '@plugins/index';
import {
  isCuttingToolId,
  isMaskingToolId,
  useEditorStore,
} from '@ui/store/useEditorStore';

describe('Smart Merged Tool Dock Registry & Store Group State', () => {
  beforeEach(() => {
    registerDefaultPlugins();
    useEditorStore.setState({
      activeToolId: 'select-transform',
      lastToolByGroup: {
        cut: 'rip-line',
        mask: 'mask-brush',
      },
      inspectorTab: 'craft',
    });
  });

  it('registers 9 separate ToolPlugins that collapse into 5 primary dock slots', () => {
    const allTools = toolRegistry.list();
    expect(allTools).toHaveLength(9);

    const slots = buildToolDockSlots(allTools);
    expect(slots).toHaveLength(5);

    expect(slots[0]).toMatchObject({
      kind: 'standalone',
      tool: { id: 'select-transform', shortcut: 'V' },
    });

    expect(slots[1]).toMatchObject({
      kind: 'standalone',
      tool: { id: 'photo-crop', shortcut: 'K' },
    });

    expect(slots[2]).toMatchObject({
      kind: 'group',
      group: 'cut',
      groupLabel: 'Cut',
      groupShortcut: 'C',
    });
    if (slots[2].kind === 'group') {
      expect(slots[2].tools.map((t) => t.id)).toEqual([
        'rip-line',
        'freehand-cut',
        'shape-cut',
      ]);
    }

    expect(slots[3]).toMatchObject({
      kind: 'group',
      group: 'mask',
      groupLabel: 'Mask',
      groupShortcut: 'M',
    });
    if (slots[3].kind === 'group') {
      expect(slots[3].tools.map((t) => t.id)).toEqual([
        'mask-brush',
        'mask-gradient',
        'mask-object',
      ]);
    }

    expect(slots[4]).toMatchObject({
      kind: 'standalone',
      tool: { id: 'pan-hand', shortcut: 'H' },
    });
  });

  it('sorts grouped ToolPlugins strictly by groupOrder regardless of registration order', () => {
    const reversedCustom: ToolPlugin[] = [
      {
        id: 'cut-last',
        name: 'Cut Last',
        shortLabel: 'Last',
        description: '',
        iconName: 'Shapes',
        shortcut: 'S',
        cursor: 'crosshair',
        group: 'cut',
        groupOrder: 2,
        paramsSchema: [],
      },
      {
        id: 'cut-first',
        name: 'Cut First',
        shortLabel: 'First',
        description: '',
        iconName: 'Scissors',
        shortcut: 'R',
        cursor: 'crosshair',
        group: 'cut',
        groupOrder: 0,
        paramsSchema: [],
      },
      {
        id: 'cut-mid',
        name: 'Cut Mid',
        shortLabel: 'Mid',
        description: '',
        iconName: 'Lasso',
        shortcut: 'L',
        cursor: 'crosshair',
        group: 'cut',
        groupOrder: 1,
        paramsSchema: [],
      },
    ];

    expect(getToolsInGroup('cut', reversedCustom).map((t) => t.id)).toEqual([
      'cut-first',
      'cut-mid',
      'cut-last',
    ]);
  });

  it('partitions cutting, masking, and standalone tool IDs cleanly', () => {
    expect(isCuttingToolId('rip-line')).toBe(true);
    expect(isCuttingToolId('freehand-cut')).toBe(true);
    expect(isCuttingToolId('shape-cut')).toBe(true);
    expect(isCuttingToolId('mask-brush')).toBe(false);
    expect(isCuttingToolId('select-transform')).toBe(false);

    expect(isMaskingToolId('mask-brush')).toBe(true);
    expect(isMaskingToolId('mask-gradient')).toBe(true);
    expect(isMaskingToolId('mask-object')).toBe(true);
    expect(isMaskingToolId('rip-line')).toBe(false);
    expect(isMaskingToolId('pan-hand')).toBe(false);
  });

  it('remembers lastToolByGroup across direct tool selections and recalls via activateToolGroup', () => {
    const store = useEditorStore.getState();
    expect(store.lastToolByGroup).toEqual({
      cut: 'rip-line',
      mask: 'mask-brush',
    });

    // Direct selection of Freehand (L) and Object Mask (W) updates group memory
    store.setActiveTool('freehand-cut');
    expect(useEditorStore.getState().lastToolByGroup.cut).toBe('freehand-cut');

    store.setActiveTool('mask-object');
    expect(useEditorStore.getState().lastToolByGroup.mask).toBe('mask-object');

    // Switching to Pan (H) or Select (V) preserves both remembered group tools
    store.setActiveTool('pan-hand');
    expect(useEditorStore.getState().activeToolId).toBe('pan-hand');
    expect(useEditorStore.getState().lastToolByGroup).toEqual({
      cut: 'freehand-cut',
      mask: 'mask-object',
    });

    // Activating Cut or Mask group recalls the last-used sub-tool in each group
    store.activateToolGroup('cut');
    expect(useEditorStore.getState().activeToolId).toBe('freehand-cut');

    store.activateToolGroup('mask');
    expect(useEditorStore.getState().activeToolId).toBe('mask-object');
  });

  it('cycles sub-tools in groupOrder with exact period 3 and syncs Inspector tabs sensibly', () => {
    const store = useEditorStore.getState();
    store.setInspectorTab('develop');

    // Activate Cut group -> recalls rip-line without forcefully leaving 'develop'
    store.activateToolGroup('cut');
    expect(useEditorStore.getState().activeToolId).toBe('rip-line');
    expect(useEditorStore.getState().inspectorTab).toBe('develop');

    // Cycle Cut group: rip-line (0) -> freehand-cut (1) -> shape-cut (2) -> rip-line (0)
    store.cycleToolInGroup('cut');
    expect(useEditorStore.getState().activeToolId).toBe('freehand-cut');
    expect(useEditorStore.getState().lastToolByGroup.cut).toBe('freehand-cut');

    store.cycleToolInGroup('cut');
    expect(useEditorStore.getState().activeToolId).toBe('shape-cut');
    expect(useEditorStore.getState().lastToolByGroup.cut).toBe('shape-cut');

    store.cycleToolInGroup('cut');
    expect(useEditorStore.getState().activeToolId).toBe('rip-line');
    expect(useEditorStore.getState().lastToolByGroup.cut).toBe('rip-line');

    // Activate Mask group -> switches Inspector to 'masks' and cycles period 3
    store.activateToolGroup('mask');
    expect(useEditorStore.getState().activeToolId).toBe('mask-brush');
    expect(useEditorStore.getState().inspectorTab).toBe('masks');

    store.cycleToolInGroup('mask');
    expect(useEditorStore.getState().activeToolId).toBe('mask-gradient');

    store.cycleToolInGroup('mask');
    expect(useEditorStore.getState().activeToolId).toBe('mask-object');

    store.cycleToolInGroup('mask');
    expect(useEditorStore.getState().activeToolId).toBe('mask-brush');
  });
});
