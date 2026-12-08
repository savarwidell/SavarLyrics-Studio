/**
 * Snapshot-based undo/redo stack.
 * Used for timing and structural lyric edits.
 */
export class History {
  /**
   * @param {number} [limit=120] Maximum number of saved states.
   */
  constructor(limit = 120) {
    this.limit = limit;
    this.undoStack = [];
    this.redoStack = [];
  }

  /**
   * Saves the state before a modification.
   * @param {unknown} snapshot
   */
  push(snapshot) {
    this.undoStack.push(snapshot);
    if (this.undoStack.length > this.limit) {
      this.undoStack.shift();
    }
    this.redoStack.length = 0;
  }

  /**
   * Undoes the latest change.
   * @param {unknown} currentSnapshot Current state to save for redo.
   * @returns {unknown|null}
   */
  undo(currentSnapshot) {
    if (this.undoStack.length === 0) return null;
    const previous = this.undoStack.pop();
    this.redoStack.push(currentSnapshot);
    if (this.redoStack.length > this.limit) this.redoStack.shift();
    return previous;
  }

  /**
   * Redoes the latest undone change.
   * @param {unknown} currentSnapshot Current state to save for undo.
   * @returns {unknown|null}
   */
  redo(currentSnapshot) {
    if (this.redoStack.length === 0) return null;
    const next = this.redoStack.pop();
    this.undoStack.push(currentSnapshot);
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    return next;
  }

  /** Clears both stacks. */
  clear() {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }

  /** @returns {boolean} */
  canUndo() {
    return this.undoStack.length > 0;
  }

  /** @returns {unknown|null} */
  peekUndo() {
    return this.undoStack.at(-1) ?? null;
  }

  /** @returns {boolean} */
  canRedo() {
    return this.redoStack.length > 0;
  }

  /** @returns {unknown|null} */
  peekRedo() {
    return this.redoStack.at(-1) ?? null;
  }
}
