import {
  backgroundRegistry,
  edgeStyleRegistry,
  exporterRegistry,
  filterPresetRegistry,
  toolRegistry,
} from '@core/registries/registry';
import { cleanEdgeStyle } from './edge-styles/clean';
import { tornPaperEdgeStyle } from './edge-styles/tornPaper';
import { burntEdgeStyle } from './edge-styles/burnt';
import { pinkingShearsEdgeStyle } from './edge-styles/pinkingShears';
import { postageStampEdgeStyle } from './edge-styles/postageStamp';
import { wetTearEdgeStyle } from './edge-styles/wetTear';
import {
  freehandCutTool,
  maskBrushTool,
  maskGradientTool,
  maskObjectTool,
  panHandTool,
  photoCropTool,
  ripLineTool,
  selectTransformTool,
  shapeCutTool,
} from './tools/tools';
import { filterPresets } from './filters/colorFilters';
import {
  cardboardBackground,
  paperGrainBackground,
  solidBackground,
  transparentBackground,
} from './backgrounds/backgrounds';
import {
  jpgExporter,
  pngExporter,
  projectZipExporter,
  webpExporter,
} from './exporters/exporters';

let initialized = false;

export function registerDefaultPlugins(): void {
  if (initialized) return;
  initialized = true;

  // 1. Craft Edge Styles (order determines selector display order)
  edgeStyleRegistry.register(tornPaperEdgeStyle);
  edgeStyleRegistry.register(burntEdgeStyle);
  edgeStyleRegistry.register(pinkingShearsEdgeStyle);
  edgeStyleRegistry.register(postageStampEdgeStyle);
  edgeStyleRegistry.register(wetTearEdgeStyle);
  edgeStyleRegistry.register(cleanEdgeStyle);

  // 2. Interactive Studio Tools
  toolRegistry.register(selectTransformTool);
  toolRegistry.register(photoCropTool);
  toolRegistry.register(ripLineTool);
  toolRegistry.register(freehandCutTool);
  toolRegistry.register(shapeCutTool);
  toolRegistry.register(maskBrushTool);
  toolRegistry.register(maskGradientTool);
  toolRegistry.register(maskObjectTool);
  toolRegistry.register(panHandTool);

  // 3. Color Filter Presets
  for (const preset of filterPresets) {
    filterPresetRegistry.register(preset);
  }

  // 4. Canvas Backgrounds
  backgroundRegistry.register(paperGrainBackground);
  backgroundRegistry.register(cardboardBackground);
  backgroundRegistry.register(solidBackground);
  backgroundRegistry.register(transparentBackground);

  // 5. Exporters
  exporterRegistry.register(pngExporter);
  exporterRegistry.register(webpExporter);
  exporterRegistry.register(jpgExporter);
  exporterRegistry.register(projectZipExporter);
}
