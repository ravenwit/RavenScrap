import {
  cloneColorAdjustments,
  normalizeColorAdjustments,
  type ColorAdjustments,
} from '@core/document/types';
import { isNeutralCurves } from './curves';
import { isNeutralColorGrading, isNeutralHslMixer } from './developKernel';

export type DevelopModuleKey =
  | 'tone'
  | 'curves'
  | 'hsl'
  | 'grading'
  | 'details'
  | 'grain';

export const ALL_DEVELOP_MODULES: readonly DevelopModuleKey[] = [
  'tone',
  'curves',
  'hsl',
  'grading',
  'details',
  'grain',
];

export interface DevelopModuleMeta {
  key: DevelopModuleKey;
  label: string;
  shortLabel: string;
}

export const DEVELOP_MODULE_LIST: readonly DevelopModuleMeta[] = [
  { key: 'tone', label: 'Basic Tone & WB', shortLabel: 'Tone & WB' },
  { key: 'curves', label: 'Tone Curves', shortLabel: 'Curves' },
  { key: 'hsl', label: 'HSL Color Mixer', shortLabel: 'HSL' },
  { key: 'grading', label: 'Color Grading', shortLabel: 'Grading' },
  { key: 'details', label: 'Texture, Details & Dehaze', shortLabel: 'Details' },
  { key: 'grain', label: 'Film Grain', shortLabel: 'Grain' },
];

export interface DevelopClipboard {
  /** Deep-cloned complete Develop settings snapshot. */
  settings: ColorAdjustments;
  /** Origin description, e.g., "Photo 1" or "Photo 1 · Sky Mask". */
  sourceLabel: string;
  /** Modules selected for copying (all 6 for full Copy, or 1 for per-section Copy). */
  includedModules: DevelopModuleKey[];
  copiedAt: number;
}

export function isDevelopModuleModified(
  settings: ColorAdjustments,
  module: DevelopModuleKey
): boolean {
  const dev = normalizeColorAdjustments(settings);
  switch (module) {
    case 'tone':
      return (
        dev.preset !== 'none' ||
        Math.abs(dev.temperature) >= 0.5 ||
        Math.abs(dev.tint) >= 0.5 ||
        Math.abs(dev.exposure) >= 0.01 ||
        Math.abs(dev.brightness) >= 0.5 ||
        Math.abs(dev.contrast) >= 0.5 ||
        Math.abs(dev.highlights) >= 0.5 ||
        Math.abs(dev.shadows) >= 0.5 ||
        Math.abs(dev.whites) >= 0.5 ||
        Math.abs(dev.blacks) >= 0.5 ||
        Math.abs(dev.vibrance) >= 0.5 ||
        Math.abs(dev.saturation) >= 0.5
      );
    case 'curves':
      return !isNeutralCurves(dev.curves);
    case 'hsl':
      return !isNeutralHslMixer(dev.hsl);
    case 'grading':
      return !isNeutralColorGrading(dev.grading);
    case 'details':
      return (
        Math.abs(dev.details.texture) >= 0.5 ||
        Math.abs(dev.details.clarity) >= 0.5 ||
        dev.details.sharpening >= 0.5 ||
        Math.abs(dev.details.dehaze) >= 0.5
      );
    case 'grain':
      return dev.details.grain.amount >= 0.5;
  }
}

export function getModifiedDevelopModules(
  settings: ColorAdjustments
): DevelopModuleKey[] {
  return ALL_DEVELOP_MODULES.filter((m) => isDevelopModuleModified(settings, m));
}

export function createDevelopClipboard(params: {
  settings: ColorAdjustments;
  sourceLabel: string;
  modules?: readonly DevelopModuleKey[];
  copiedAt?: number;
}): DevelopClipboard {
  const { settings, sourceLabel, modules, copiedAt = Date.now() } = params;
  const deduped =
    modules && modules.length > 0
      ? ALL_DEVELOP_MODULES.filter((m) => modules.includes(m))
      : [...ALL_DEVELOP_MODULES];

  return {
    settings: cloneColorAdjustments(settings),
    sourceLabel,
    includedModules: deduped.length > 0 ? deduped : [...ALL_DEVELOP_MODULES],
    copiedAt,
  };
}

/**
 * Merges the selected `modules` from `source` into `target`, returning a freshly deep-cloned
 * `ColorAdjustments` object with zero shared nested references.
 * Exhaustively covers every field of `ColorAdjustments`.
 */
export function mergeDevelopSettings(
  target: ColorAdjustments,
  source: ColorAdjustments,
  modules: readonly DevelopModuleKey[] = ALL_DEVELOP_MODULES
): ColorAdjustments {
  const base = cloneColorAdjustments(target);
  const src = cloneColorAdjustments(source);
  const set = new Set<DevelopModuleKey>(modules);

  if (set.size === 0) return base;

  const next: ColorAdjustments = {
    preset: set.has('tone') ? src.preset : base.preset,
    temperature: set.has('tone') ? src.temperature : base.temperature,
    tint: set.has('tone') ? src.tint : base.tint,
    exposure: set.has('tone') ? src.exposure : base.exposure,
    brightness: set.has('tone') ? src.brightness : base.brightness,
    contrast: set.has('tone') ? src.contrast : base.contrast,
    highlights: set.has('tone') ? src.highlights : base.highlights,
    shadows: set.has('tone') ? src.shadows : base.shadows,
    whites: set.has('tone') ? src.whites : base.whites,
    blacks: set.has('tone') ? src.blacks : base.blacks,
    vibrance: set.has('tone') ? src.vibrance : base.vibrance,
    saturation: set.has('tone') ? src.saturation : base.saturation,
    curves: set.has('curves') ? src.curves : base.curves,
    hsl: set.has('hsl') ? src.hsl : base.hsl,
    grading: set.has('grading') ? src.grading : base.grading,
    details: {
      texture: set.has('details') ? src.details.texture : base.details.texture,
      clarity: set.has('details') ? src.details.clarity : base.details.clarity,
      sharpening: set.has('details') ? src.details.sharpening : base.details.sharpening,
      dehaze: set.has('details') ? src.details.dehaze : base.details.dehaze,
      grain: set.has('grain') ? src.details.grain : base.details.grain,
    },
  };

  return cloneColorAdjustments(next);
}

const SESSION_STORAGE_KEY = 'ravenscrap_develop_clipboard_v1';

export function saveDevelopClipboardToSession(clip: DevelopClipboard | null): void {
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    if (!clip) {
      window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(clip));
    }
  } catch {
    // Ignore private-browsing / storage quota failures
  }
}

export function loadDevelopClipboardFromSession(): DevelopClipboard | null {
  if (typeof window === 'undefined' || !window.sessionStorage) return null;
  try {
    const raw = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DevelopClipboard>;
    if (!parsed || !parsed.settings) return null;
    return createDevelopClipboard({
      settings: normalizeColorAdjustments(parsed.settings),
      sourceLabel: typeof parsed.sourceLabel === 'string' ? parsed.sourceLabel : 'Copied Develop',
      modules: Array.isArray(parsed.includedModules)
        ? parsed.includedModules.filter((m): m is DevelopModuleKey =>
            ALL_DEVELOP_MODULES.includes(m as DevelopModuleKey)
          )
        : undefined,
      copiedAt: typeof parsed.copiedAt === 'number' ? parsed.copiedAt : Date.now(),
    });
  } catch {
    return null;
  }
}
