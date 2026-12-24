import { describe, expect, it } from 'vitest';
import {
  createEmptyDocument,
  createFullPhotoLayer,
  type ImageAssetMeta,
} from '@core/document/types';
import {
  applyCommandWithHistory,
  createHistoryState,
  redoCommand,
  undoCommand,
} from '@core/commands/history';
import {
  createAddPhotosCommand,
  createUpdateLayerCommand,
} from '@core/commands/commands';

const sampleAsset: ImageAssetMeta = {
  id: 'asset_h1',
  name: 'Leaf',
  mimeType: 'image/png',
  width: 640,
  height: 480,
  hash: 'deadbeef1234',
};

describe('Command History Undo/Redo & Gesture Coalescing', () => {
  it('executes, coalesces continuous drag updates into 1 undo step, and round-trips undo/redo', () => {
    let doc = createEmptyDocument('Test Collage');
    let history = createHistoryState(50);

    const layer = createFullPhotoLayer({
      id: 'layer_1',
      name: 'Leaf',
      asset: sampleAsset,
      canvasWidth: doc.canvas.width,
      canvasHeight: doc.canvas.height,
    });

    // Step 1: Add photo
    ({ doc, history } = applyCommandWithHistory(
      doc,
      history,
      createAddPhotosCommand(doc, [sampleAsset], [layer])
    ));
    expect(doc.layers.length).toBe(1);
    expect(history.past.length).toBe(1);

    const startX = doc.layers[0].transform.x;

    // Step 2: Simulate 10 rapid pointermove drag frames sharing coalesceKey
    for (let step = 1; step <= 10; step++) {
      const cmd = createUpdateLayerCommand(
        doc,
        'layer_1',
        (l) => ({
          ...l,
          transform: { ...l.transform, x: startX + step * 15 },
        }),
        'Move Piece',
        'drag:layer_1:session99'
      );
      ({ doc, history } = applyCommandWithHistory(doc, history, cmd));
    }

    expect(doc.layers[0].transform.x).toBe(startX + 150);
    // All 10 frames must have coalesced into a SINGLE history entry (total past = 2: Add + Move)
    expect(history.past.length).toBe(2);

    // Undo once -> jumps straight back to startX before the drag began!
    ({ doc, history } = undoCommand(doc, history));
    expect(doc.layers[0].transform.x).toBe(startX);

    // Redo once -> jumps straight back to final dragged position startX + 150!
    ({ doc, history } = redoCommand(doc, history));
    expect(doc.layers[0].transform.x).toBe(startX + 150);
  });
});
