/**
 * Segment recording state machine.
 * Timings are captured exclusively from keyboard events through
 * `engine.getCurrentTimeMs()` (Math.round(currentTime * 1000)).
 */

import { MIN_SEGMENT_MS } from '../config.js';

export class Recorder {
  /**
   * @param {{
   *   state: import('../core/state.js').AppState,
   *   engine: import('./engine.js').MediaEngine,
   *   toast: {warning: Function, info: Function, error: Function}
   * }} options
   */
  constructor({ state, engine, toast }) {
    this.state = state;
    this.engine = engine;
    this.toast = toast;
    this.active = false;
    /** @type {'hold'|'toggle'|null} */
    this.mode = null;
    this.lineIndex = -1;
    this.startMs = 0;
  }

  /**
   * Starts recording for the active line.
   * @param {'hold'|'toggle'} mode
   * @returns {boolean}
   */
  start(mode) {
    if (this.active) return false;
    if (!this.engine.hasMedia) {
      this.toast.warning('Open an audio or video file before recording.');
      return false;
    }
    const index = this.state.selectedIndex;
    const line = this.state.lines[index];
    if (!line) {
      this.toast.warning('Generate the lyrics and select a line before recording.');
      return false;
    }

    // Capture the exact time at keydown.
    this.startMs = Math.max(0, this.engine.getCurrentTimeMs() + this.state.settings.globalOffsetMs);
    this.lineIndex = index;
    this.mode = mode;
    this.active = true;
    this.state.setRecordingIndex(index);
    return true;
  }

  /**
   * Finishes the active recording.
   * @returns {boolean}
   */
  finish() {
    if (!this.active) return false;

    // Capture the exact time at keyup or the second keydown.
    const rawEndMs = Math.max(0, this.engine.getCurrentTimeMs() + this.state.settings.globalOffsetMs);
    const startMs = this.startMs;
    const lineIndex = this.lineIndex;
    let endMs = rawEndMs;
    let corrected = false;

    if (endMs - startMs < MIN_SEGMENT_MS) {
      endMs = startMs + MIN_SEGMENT_MS;
      corrected = true;
    }

    this.active = false;
    this.mode = null;
    this.lineIndex = -1;
    this.startMs = 0;

    this.state.setRecordingIndex(-1);
    this.state.recordSegment(lineIndex, startMs, endMs);

    if (corrected) {
      this.toast.warning('The segment was too short and was adjusted to 100 ms.');
    }

    if (this.state.settings.autoAdvance) {
      this.state.selectNextUntimedAfter(lineIndex);
    }
    return true;
  }

  /**
   * Toggles between start and end (Toggle mode).
   * @param {'toggle'} mode
   * @returns {boolean}
   */
  toggle(mode) {
    if (this.active) return this.finish();
    return this.start(mode);
  }

  /**
   * Cancels recording without saving timings.
   * @param {boolean} [notify=false]
   */
  cancel(notify = false) {
    if (!this.active) return;
    this.active = false;
    this.mode = null;
    this.lineIndex = -1;
    this.startMs = 0;
    this.state.setRecordingIndex(-1);
    if (notify) this.toast.info('Recording cancelled.');
  }

  /**
   * Elapsed time of the active recording, for the visual indicator.
   * @returns {number}
   */
  getElapsedMs() {
    if (!this.active) return 0;
    return Math.max(0, this.engine.getCurrentTimeMs() - this.startMs);
  }
}
