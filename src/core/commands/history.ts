import type { ProjectDocument } from '@core/document/types';

export interface DocumentCommand {
  readonly id: string;
  readonly label: string;
  /**
   * Optional coalescing key (e.g., "transform:layer_1" during a continuous drag/slider scrub).
   * Consecutive commands with matching coalesceKey within `coalesceWindowMs` merge into one undo step.
   */
  readonly coalesceKey?: string;
  readonly timestamp: number;
  execute(doc: ProjectDocument): ProjectDocument;
  undo(doc: ProjectDocument): ProjectDocument;
  merge?(next: DocumentCommand): DocumentCommand | null;
}

export interface HistoryState {
  past: DocumentCommand[];
  future: DocumentCommand[];
  maxSteps: number;
}

export function createHistoryState(maxSteps = 60): HistoryState {
  return {
    past: [],
    future: [],
    maxSteps,
  };
}

export function applyCommandWithHistory(
  doc: ProjectDocument,
  history: HistoryState,
  command: DocumentCommand,
  coalesceWindowMs = 900
): { doc: ProjectDocument; history: HistoryState } {
  const nextDoc = {
    ...command.execute(doc),
    updatedAt: Date.now(),
  };

  const prevCmd = history.past[history.past.length - 1];
  if (
    prevCmd &&
    command.coalesceKey &&
    prevCmd.coalesceKey === command.coalesceKey &&
    command.timestamp - prevCmd.timestamp <= coalesceWindowMs &&
    prevCmd.merge
  ) {
    const merged = prevCmd.merge(command);
    if (merged) {
      const updatedPast = [...history.past.slice(0, -1), merged];
      return {
        doc: nextDoc,
        history: {
          ...history,
          past: updatedPast,
          future: [],
        },
      };
    }
  }

  const nextPast = [...history.past, command];
  if (nextPast.length > history.maxSteps) {
    nextPast.splice(0, nextPast.length - history.maxSteps);
  }

  return {
    doc: nextDoc,
    history: {
      ...history,
      past: nextPast,
      future: [],
    },
  };
}

export function undoCommand(
  doc: ProjectDocument,
  history: HistoryState
): { doc: ProjectDocument; history: HistoryState; undone?: DocumentCommand } {
  if (history.past.length === 0) {
    return { doc, history };
  }
  const cmd = history.past[history.past.length - 1];
  const prevDoc = {
    ...cmd.undo(doc),
    updatedAt: Date.now(),
  };
  return {
    doc: prevDoc,
    history: {
      ...history,
      past: history.past.slice(0, -1),
      future: [cmd, ...history.future],
    },
    undone: cmd,
  };
}

export function redoCommand(
  doc: ProjectDocument,
  history: HistoryState
): { doc: ProjectDocument; history: HistoryState; redone?: DocumentCommand } {
  if (history.future.length === 0) {
    return { doc, history };
  }
  const cmd = history.future[0];
  const nextDoc = {
    ...cmd.execute(doc),
    updatedAt: Date.now(),
  };
  return {
    doc: nextDoc,
    history: {
      ...history,
      past: [...history.past, cmd],
      future: history.future.slice(1),
    },
    redone: cmd,
  };
}
