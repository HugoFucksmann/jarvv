/** JARVIS Core — Diario de deshacer (doc de rediseño 07): almacén, planear / capturar / sondear y deshacer con chequeo de conflicto. */
export { JOURNAL_LIMITS, JournalStore, journalDirFromRefs } from "./store.ts";
export { captureUndo, planUndo, probePaths } from "./plan.ts";
export type { CaptureIO } from "./plan.ts";
export { conflictOf, previewUndo, undoEntries, undoable } from "./undo.ts";
export type { UndoIO, UndoPreviewItem, UndoResult } from "./undo.ts";
export type { CapturedUndo, Coverage, EntryState, InverseOp, JournalEntry, PathProbe, UndoPlan, UndoTarget } from "./types.ts";
