/**
 * Central application state.
 * The single source of truth for lyrics, timings, selection, and settings.
 */

import { createDefaultSettings, HISTORY_LIMIT, MIN_SEGMENT_MS } from '../config.js';
import { History } from './history.js';
import { sanitizeAttribution } from '../lyrics/attribution.js';
import {
  analyzeLines,
  buildLinesFromTexts,
  findNextUntimedIndex,
  parseLyrics,
} from '../lyrics/model.js';

function splitTextByWeights(text, weights) {
  const source = String(text ?? '').trim();
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let cursor = 0;
  let elapsedWeight = 0;
  const parts = [];
  for (let index = 0; index < weights.length - 1; index += 1) {
    elapsedWeight += weights[index];
    const target = Math.round(source.length * elapsedWeight / total);
    let splitAt = Math.max(cursor + 1, Math.min(source.length - (weights.length - index - 1), target));
    const nextSpace = source.indexOf(' ', splitAt);
    const previousSpace = source.lastIndexOf(' ', splitAt - 1);
    if (nextSpace !== -1 && (previousSpace < cursor || nextSpace - splitAt < splitAt - previousSpace)) {
      splitAt = nextSpace;
    } else if (previousSpace > cursor) {
      splitAt = previousSpace;
    }
    parts.push(source.slice(cursor, splitAt).trim());
    cursor = splitAt;
    while (source[cursor] === ' ') cursor += 1;
  }
  parts.push(source.slice(cursor).trim());
  return parts;
}

function joinLineText(first, second) {
  return [String(first ?? '').trim(), String(second ?? '').trim()].filter(Boolean).join(' ');
}

export class AppState extends EventTarget {
  constructor() {
    super();
    /** @type {Array<{id: string, text: string, start: number|null, end: number|null}>} */
    this.lines = [];
    this.tracks = [
      { id: 'track-1', label: 'Lyrics 1', lyricsText: '', lines: this.lines },
      { id: 'track-2', label: 'Lyrics 2', lyricsText: '', lines: [], enabled: false },
    ];
    this.activeTrackIndex = 0;
    /** @type {number} */
    this.selectedIndex = -1;
    /** @type {Set<number>} */
    this.selectedIndices = new Set();
    /** @type {number} -1 when no line is being recorded. */
    this.recordingIndex = -1;
    /** @type {ReturnType<typeof createDefaultSettings>} */
    this.settings = createDefaultSettings();
    this.lyricsText = '';
    this.mediaName = '';
    this.mediaKind = 'audio';
    this.lyricsSourceTitle = '';
    /** @type {ReturnType<typeof sanitizeAttribution>} */
    this.lyricsAttribution = null;
    this._history = new History(HISTORY_LIMIT);
  }

  /**
   * Subscribes to state changes.
   * @param {(detail: {reason: string, [key: string]: any}) => void} listener
   * @returns {() => void} Unsubscribe function.
   */
  subscribe(listener) {
    const handler = (event) => listener(/** @type {CustomEvent} */ (event).detail);
    this.addEventListener('change', handler);
    return () => this.removeEventListener('change', handler);
  }

  /**
   * Emits a state change.
   * @param {string} reason
   * @param {Record<string, any>} [detail]
   */
  _emit(reason, detail = {}) {
    this.dispatchEvent(new CustomEvent('change', { detail: { reason, ...detail } }));
  }

  /** @returns {object|null} */
  getSelectedLine() {
    return this.lines[this.selectedIndex] ?? null;
  }

  /**
   * Saves textarea text without emitting changes or modifying the line list.
   * @param {string} text
   * @param {number} [trackIndex]
   */
  setLyricsText(text, trackIndex = this.activeTrackIndex) {
    const track = this.tracks[trackIndex];
    if (!track) return;
    track.lyricsText = String(text ?? '');
    if (trackIndex === 0) this.lyricsText = track.lyricsText;
  }

  /** @param {number} index */
  setActiveTrack(index) {
    if (index !== 0 && index !== 1) return;
    if (this.activeTrackIndex === index) return;
    this.activeTrackIndex = index;
    this._emit('active-track', { index });
  }

  /** Clears the optional translation track without changing shared timings. */
  clearTrack2() {
    const track = this.tracks[1];
    track.lyricsText = '';
    track.lines = [];
    track.enabled = false;
    this._emit('track-cleared', { index: 1 });
  }

  /**
   * Applies generated timings as a single undoable operation across both tracks.
   * @param {Array<{start: number, end: number}>} timings
   * @returns {boolean}
   */
  applyAutoSync(timings) {
    if (!Array.isArray(timings) || timings.length !== this.lines.length || this.recordingIndex !== -1) {
      return false;
    }
    const normalized = timings.map((timing) => ({
      start: Math.max(0, Math.round(timing.start)),
      end: Math.max(1, Math.round(timing.end)),
    }));
    if (normalized.some((timing) => !Number.isFinite(timing.start) || timing.end <= timing.start)) {
      return false;
    }
    const before = this._snapshotTimes();
    normalized.forEach((timing, index) => {
      this.lines[index].start = timing.start;
      this.lines[index].end = timing.end;
      this._syncSharedTimes(index);
    });
    this._history.push(before);
    this._emit('times', { index: -1, action: 'auto-sync' });
    return true;
  }

  /**
   * Shifts all complete segments by the requested change to the global offset.
   * The offset remains active for future captured and imported timings.
   * @param {number} offsetMs
   * @returns {boolean}
   */
  setGlobalOffset(offsetMs) {
    if (!Number.isFinite(offsetMs) || this.recordingIndex !== -1) return false;
    const nextOffset = Math.min(120000, Math.max(-120000, Math.round(offsetMs)));
    const delta = nextOffset - this.settings.globalOffsetMs;
    if (delta === 0) return true;

    const before = this._snapshotTimes();
    let changed = false;
    this.lines.forEach((line, index) => {
      if (!Number.isFinite(line.start) || !Number.isFinite(line.end)) return;
      const start = Math.max(0, Math.round(line.start + delta));
      const end = Math.max(start + 1, Math.round(line.end + delta));
      if (line.start !== start || line.end !== end) changed = true;
      line.start = start;
      line.end = end;
      this._syncSharedTimes(index);
    });
    this.tracks.slice(1).forEach((track) => {
      track.lines.forEach((line, index) => {
        if (index < this.lines.length || !Number.isFinite(line.start) || !Number.isFinite(line.end)) return;
        const start = Math.max(0, Math.round(line.start + delta));
        const end = Math.max(start + 1, Math.round(line.end + delta));
        if (line.start !== start || line.end !== end) changed = true;
        line.start = start;
        line.end = end;
      });
    });

    this.settings = { ...this.settings, globalOffsetMs: nextOffset };
    if (changed) this._history.push(before);
    this._emit('settings', { patch: { globalOffsetMs: nextOffset } });
    if (changed) this._emit('times', { index: -1, action: 'global-offset' });
    return true;
  }

  /** @private */
  _syncSharedTimes(index) {
    const primary = this.lines[index];
    if (!primary) return;
    for (const track of this.tracks.slice(1)) {
      const line = track.lines[index];
      if (!line) continue;
      line.start = primary.start;
      line.end = primary.end;
    }
  }

  /**
   * Builds the line list from text, preserving timings for lines whose text
   * matches exactly.
   * @param {string} text
   * @param {number} [trackIndex]
   * @returns {{count: number, preservedCount: number}}
   */
  generateLines(text, trackIndex = this.activeTrackIndex) {
    if (trackIndex !== 0 && trackIndex !== 1) return { count: 0, preservedCount: 0 };
    const track = this.tracks[trackIndex];
    const normalizedText = String(text ?? '');
    track.lyricsText = normalizedText;
    const texts = parseLyrics(normalizedText);
    const previousLines = trackIndex === 0 ? this.lines : track.lines;
    const { lines, preservedCount } = buildLinesFromTexts(texts, previousLines);
    track.lines = lines;
    track.enabled = trackIndex === 0 || lines.length > 0;

    if (trackIndex === 0) {
      this.lines = lines;
      this.tracks[0].lines = lines;
      this.lyricsText = normalizedText;
      this.tracks[1].lines.forEach((line, index) => this._syncSharedTimes(index));
      this.recordingIndex = -1;
      this.selectedIndex = lines.length > 0 ? 0 : -1;
    } else {
      lines.forEach((line, index) => {
        const primary = this.lines[index];
        line.start = primary?.start ?? null;
        line.end = primary?.end ?? null;
      });
    }
    if (trackIndex === 0) this._history.clear();
    this._emit('lyrics', { count: lines.length, preservedCount, trackIndex });
    return { count: lines.length, preservedCount };
  }

  /**
   * Updates one line's text without discarding its timings.
   * @param {number} trackIndex
   * @param {number} index
   * @param {string} text
   * @returns {boolean}
   */
  updateLineText(trackIndex, index, text) {
    const track = this.tracks[trackIndex];
    const line = track?.lines[index];
    if (!track || !line || this.recordingIndex !== -1) return false;
    const normalized = String(text ?? '').trim();
    if (line.text === normalized) return false;
    this._history.push(this._snapshotStructure());
    line.text = normalized;
    track.lyricsText = track.lines.map((item) => item.text).join('\n');
    if (trackIndex === 0) this.lyricsText = track.lyricsText;
    this._emit('lyrics', { action: 'format-line', trackIndex, index });
    return true;
  }

  /**
   * Splits the selected primary lyric and matching translation within its existing time bounds.
   * @param {number} index
   * @param {string} markedText
   * @returns {{ok: boolean, error?: string}}
   */
  splitLine(index, markedText) {
    const line = this.lines[index];
    if (!line || this.recordingIndex !== -1) return { ok: false, error: 'Select a line before splitting.' };
    const parts = String(markedText ?? '').split('|').map((part) => part.trim());
    if (parts.length < 2 || parts.some((part) => !part)) {
      return { ok: false, error: 'Add a | marker between non-empty parts.' };
    }
    if (Number.isFinite(line.start) !== Number.isFinite(line.end)) {
      return { ok: false, error: 'The selected line has incomplete timing.' };
    }
    const weights = parts.map((part) => Math.max(1, part.replace(/<\/?[bi]>/gi, '').length));
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    const boundaries = [];
    if (Number.isFinite(line.start) && Number.isFinite(line.end)) {
      const duration = line.end - line.start;
      if (duration < parts.length) return { ok: false, error: 'The segment is too short to split into that many parts.' };
      let elapsedWeight = 0;
      for (let partIndex = 0; partIndex < parts.length - 1; partIndex += 1) {
        elapsedWeight += weights[partIndex];
        const proportional = Math.round(duration * elapsedWeight / totalWeight);
        const minimum = partIndex + 1;
        const maximum = duration - (parts.length - partIndex - 1);
        boundaries.push(line.start + Math.min(maximum, Math.max(minimum, proportional)));
      }
    }

    this._history.push(this._snapshotStructure());
    for (const track of this.tracks.slice(1)) {
      while (track.lines.length <= index) {
        const primary = this.lines[track.lines.length];
        track.lines.push({
          id: primary?.id || `line_${track.lines.length + 1}`,
          text: '',
          start: primary?.start ?? null,
          end: primary?.end ?? null,
        });
      }
    }
    const splitId = `${line.id}_split_${Date.now()}`;
    const primaryParts = parts.map((text, partIndex) => ({
      id: `${splitId}_${partIndex}`,
      text,
      start: partIndex === 0 ? line.start : boundaries[partIndex - 1] ?? null,
      end: partIndex === parts.length - 1 ? line.end : boundaries[partIndex] ?? null,
    }));
    this.lines.splice(index, 1, ...primaryParts);
    this.tracks[0].lines = this.lines;
    for (const track of this.tracks.slice(1)) {
      const translated = track.lines[index];
      const translatedParts = splitTextByWeights(translated.text, weights);
      track.lines.splice(index, 1, ...translatedParts.map((text, partIndex) => ({
        id: primaryParts[partIndex].id,
        text,
        start: primaryParts[partIndex].start,
        end: primaryParts[partIndex].end,
      })));
    }
    this._syncTrackLyricsText();
    this.selectedIndex = index;
    this.selectedIndices = new Set([index]);
    this._emit('lyrics', { action: 'split', index, count: parts.length });
    return { ok: true };
  }

  /**
   * Merges the selected line with the following line across both tracks.
   * @param {number} index
   * @returns {{ok: boolean, error?: string}}
   */
  mergeLineWithNext(index) {
    const first = this.lines[index];
    const second = this.lines[index + 1];
    if (!first || !second || this.recordingIndex !== -1) {
      return { ok: false, error: 'Select a line that has a following line to merge.' };
    }
    if (Number.isFinite(first.start) && Number.isFinite(second.end) && second.end < first.start) {
      return { ok: false, error: 'The selected lines have incompatible timing.' };
    }
    this._history.push(this._snapshotStructure());
    first.text = joinLineText(first.text, second.text);
    first.end = second.end;
    this.lines.splice(index + 1, 1);
    this.tracks[0].lines = this.lines;
    for (const track of this.tracks.slice(1)) {
      while (track.lines.length <= index) {
        const primary = this.lines[track.lines.length];
        track.lines.push({
          id: primary?.id || `line_${track.lines.length + 1}`,
          text: '',
          start: primary?.start ?? null,
          end: primary?.end ?? null,
        });
      }
      const translatedFirst = track.lines[index];
      const translatedSecond = track.lines[index + 1];
      if (translatedFirst) {
        translatedFirst.text = joinLineText(translatedFirst.text, translatedSecond?.text);
        translatedFirst.start = first.start;
        translatedFirst.end = first.end;
        if (translatedSecond) track.lines.splice(index + 1, 1);
      }
    }
    this._syncTrackLyricsText();
    this.selectedIndex = index;
    this.selectedIndices = new Set([index]);
    this._emit('lyrics', { action: 'merge', index });
    return { ok: true };
  }

  /** @private */
  _syncTrackLyricsText() {
    for (const track of this.tracks) track.lyricsText = track.lines.map((line) => line.text).join('\n');
    this.lyricsText = this.tracks[0].lyricsText;
  }

  /**
   * Selects a line. Selection is locked while recording.
   * @param {number} index
   * @returns {boolean}
   */
  select(index, options = {}) {
    if (this.recordingIndex !== -1) return false;
    if (!Number.isInteger(index) || index < 0 || index >= this.lines.length) return false;
    const changed = index !== this.selectedIndex
      || this.selectedIndices.size !== 1
      || !this.selectedIndices.has(index);
    this.selectedIndex = index;
    this.selectedIndices = new Set([index]);
    if (changed || options.forceScroll) this._emit('selection', { index, indices: [index], forceScroll: options.forceScroll === true });
    return changed;
  }

  /**
   * Sets the timeline block selection.
   * @param {number[]} indices
   * @param {number} [anchorIndex]
   */
  setTimelineSelection(indices, anchorIndex = this.selectedIndex) {
    const valid = [...new Set(indices)]
      .filter((index) => Number.isInteger(index) && index >= 0 && index < this.lines.length)
      .sort((a, b) => a - b);
    this.selectedIndices = new Set(valid);
    if (Number.isInteger(anchorIndex) && valid.includes(anchorIndex)) this.selectedIndex = anchorIndex;
    else if (valid.length) this.selectedIndex = valid[0];
    this._emit('selection', {
      index: this.selectedIndex,
      indices: valid,
      timeline: true,
    });
  }

  /** Clears only the timeline selection. */
  clearTimelineSelection() {
    if (this.selectedIndices.size === 0) return;
    this.selectedIndices.clear();
    this._emit('selection', { index: this.selectedIndex, indices: [], timeline: true });
  }

  /** Selects the next line. */
  selectNext() {
    if (this.recordingIndex !== -1) return false;
    if (this.lines.length === 0) return false;
    const next = Math.min(this.lines.length - 1, this.selectedIndex + 1);
    return this.select(next);
  }

  /** Selects the previous line. */
  selectPrevious() {
    if (this.recordingIndex !== -1) return false;
    if (this.lines.length === 0) return false;
    const previous = Math.max(0, this.selectedIndex - 1);
    return this.select(previous);
  }

  /**
   * Marks or clears the line being recorded.
   * @param {number} index Line index or -1.
   */
  setRecordingIndex(index) {
    const normalized = Number.isInteger(index) && index >= 0 && index < this.lines.length ? index : -1;
    if (this.recordingIndex === normalized) return;
    this.recordingIndex = normalized;
    this._emit('recording', { index: normalized });
  }

  /**
   * Captures timing state for undo/redo.
   * @returns {{
   *   times: Array<{start: number|null, end: number|null}>,
   *   trackTimes: Array<Array<{start: number|null, end: number|null}>>,
   *   globalOffsetMs: number
   * }}
   */
  _snapshotTimes() {
    return {
      times: this.lines.map((line) => ({ start: line.start, end: line.end })),
      trackTimes: this.tracks.map((track) => track.lines.map((line) => ({
        start: line.start,
        end: line.end,
      }))),
      globalOffsetMs: this.settings.globalOffsetMs,
      selectedIndices: [...this.selectedIndices],
      selectedIndex: this.selectedIndex,
    };
  }

  /**
   * Applies a timing snapshot.
   * @param {{
   *   times: Array<{start: number|null, end: number|null}>,
   *   trackTimes?: Array<Array<{start: number|null, end: number|null}>>,
   *   globalOffsetMs?: number
   * }} snapshot
   */
  _applySnapshot(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.times) || snapshot.times.length !== this.lines.length) {
      return false;
    }
    snapshot.times.forEach((time, index) => {
      this.lines[index].start = Number.isFinite(time.start) ? time.start : null;
      this.lines[index].end = Number.isFinite(time.end) ? time.end : null;
      this._syncSharedTimes(index);
    });
    snapshot.trackTimes?.slice(1).forEach((times, trackIndex) => {
      const track = this.tracks[trackIndex + 1];
      if (!track || !Array.isArray(times)) return;
      times.slice(this.lines.length).forEach((time, index) => {
        const line = track.lines[this.lines.length + index];
        if (!line) return;
        line.start = Number.isFinite(time.start) ? time.start : null;
        line.end = Number.isFinite(time.end) ? time.end : null;
      });
    });
    if (Number.isFinite(snapshot.globalOffsetMs)) {
      this.settings = { ...this.settings, globalOffsetMs: snapshot.globalOffsetMs };
    }
    if (Array.isArray(snapshot.selectedIndices)) {
      this.selectedIndices = new Set(snapshot.selectedIndices.filter((index) => Number.isInteger(index) && index >= 0 && index < this.lines.length));
    }
    if (Number.isInteger(snapshot.selectedIndex)) this.selectedIndex = snapshot.selectedIndex;
    return true;
  }

  /**
   * Records a complete segment for a line, overwriting its timings.
   * @param {number} index
   * @param {number} startMs
   * @param {number} endMs
   * @returns {boolean}
   */
  recordSegment(index, startMs, endMs) {
    const line = this.lines[index];
    if (!line) return false;
    const start = Math.max(0, Math.round(startMs));
    const end = Math.max(start + 1, Math.round(endMs));
    if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
    if (line.start === start && line.end === end) return false;

    const before = this._snapshotTimes();
    line.start = start;
    line.end = end;
    this._syncSharedTimes(index);
    this._history.push(before);
    this._emit('times', { index, action: 'record' });
    return true;
  }

  /**
   * Replaces a segment range as a single history operation.
   * @param {number} index
   * @param {number} startMs
   * @param {number} endMs
   * @returns {boolean}
   */
  setSegmentTimes(index, startMs, endMs) {
    const line = this.lines[index];
    if (!line || this.recordingIndex !== -1) return false;
    const start = Math.max(0, Math.round(startMs));
    const end = Math.max(start + 100, Math.round(endMs));
    if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
    if (line.start === start && line.end === end) return false;

    const before = this._snapshotTimes();
    line.start = start;
    line.end = end;
    this._syncSharedTimes(index);
    this._history.push(before);
    this._emit('times', { index, action: 'edit-segment' });
    return true;
  }

  /**
   * Cuts the active timed block at the given moment and leaves a gap.
   * The portion from the cut point to the original end is intentionally empty.
   * @param {number} timeMs
   * @returns {{
   *   ok: boolean,
   *   reason?: string,
   *   index?: number,
   *   cutAt?: number,
   *   start?: number,
   *   originalEnd?: number,
   *   adjustedCount?: number,
   *   text?: string
   * }}
   */
  cutSegmentAt(timeMs) {
    if (this.recordingIndex !== -1) return { ok: false, reason: 'recording' };
    const cutAt = Math.round(Number(timeMs));
    if (!Number.isFinite(cutAt) || cutAt < 0) return { ok: false, reason: 'invalid-time' };

    let index = -1;
    let latestStart = -Infinity;
    this.lines.forEach((line, lineIndex) => {
      if (!Number.isFinite(line.start) || !Number.isFinite(line.end)) return;
      if (cutAt > line.start && cutAt < line.end && line.start >= latestStart) {
        index = lineIndex;
        latestStart = line.start;
      }
    });
    if (index === -1) return { ok: false, reason: 'no-active-block' };

    const line = this.lines[index];
    if (cutAt - line.start < MIN_SEGMENT_MS) return { ok: false, reason: 'too-close-to-start' };
    if (line.end - cutAt < MIN_SEGMENT_MS) return { ok: false, reason: 'too-close-to-end' };

    const before = this._snapshotTimes();
    const originalEnd = line.end;
    line.end = cutAt;
    this._syncSharedTimes(index);

    // The cut leaves the remainder as an intentional gap. Only overlapping
    // following blocks need to move so the gap stays clear.
    let adjustedCount = 0;
    for (let nextIndex = index + 1; nextIndex < this.lines.length; nextIndex += 1) {
      const next = this.lines[nextIndex];
      if (!Number.isFinite(next.start) || !Number.isFinite(next.end)) continue;
      if (next.start >= cutAt) continue;
      next.start = cutAt;
      next.end = Math.max(next.end, cutAt + MIN_SEGMENT_MS);
      this._syncSharedTimes(nextIndex);
      adjustedCount += 1;
    }

    this._history.push(before);
    this._emit('times', { index, action: 'cut', adjustedCount });
    return {
      ok: true,
      index,
      cutAt,
      start: line.start,
      originalEnd,
      adjustedCount,
      text: line.text,
    };
  }

  /**
   * Deletes a line's timings.
   * @param {number} index
   * @returns {boolean}
   */
  deleteTimes(index) {
    const line = this.lines[index];
    if (!line || (!Number.isFinite(line.start) && !Number.isFinite(line.end))) return false;
    const before = this._snapshotTimes();
    line.start = null;
    line.end = null;
    this._syncSharedTimes(index);
    this._history.push(before);
    this._emit('times', { index, action: 'delete' });
    return true;
  }

  /**
   * Deletes all project timings as a single history operation.
   * @returns {number} Number of affected lines.
   */
  clearAllTimes() {
    const affected = this.lines.filter(
      (line) => Number.isFinite(line.start) || Number.isFinite(line.end),
    ).length;
    if (affected === 0) return 0;
    const before = this._snapshotTimes();
    this.lines.forEach((line) => {
      line.start = null;
      line.end = null;
    });
    this.lines.forEach((line, index) => this._syncSharedTimes(index));
    this._history.push(before);
    this._emit('times', { index: -1, action: 'clear-all' });
    return affected;
  }

  /**
   * Adjusts the start, end, or both values in milliseconds.
   * @param {number} index
   * @param {'start'|'end'|'both'} field
   * @param {number} deltaMs
   * @returns {boolean}
   */
  nudgeTime(index, field, deltaMs) {
    const line = this.lines[index];
    if (!line || !Number.isFinite(line.start) || !Number.isFinite(line.end)) return false;
    const before = this._snapshotTimes();
    const delta = Math.round(deltaMs);

    if (field === 'start') {
      line.start = Math.max(0, Math.min(line.start + delta, line.end - 1));
    } else if (field === 'end') {
      line.end = Math.max(line.start + 1, line.end + delta);
    } else {
      const newStart = Math.max(0, line.start + delta);
      const newEnd = Math.max(newStart + 1, line.end + delta);
      line.start = newStart;
      line.end = newEnd;
    }

    const changed = line.start !== before.times[index].start || line.end !== before.times[index].end;
    if (!changed) return false;
    this._syncSharedTimes(index);
    this._history.push(before);
    this._emit('times', { index, action: 'nudge', field, deltaMs: delta });
    return true;
  }

  /**
   * Applies one undoable move or edge resize to several segments.
   * @param {Array<{index: number, start: number, end: number}>} updates
   * @returns {boolean}
   */
  setSegmentsTimes(updates) {
    if (this.recordingIndex !== -1 || !Array.isArray(updates) || updates.length === 0) return false;
    const normalized = updates.map(({ index, start, end }) => ({
      index,
      start: Math.max(0, Math.round(start)),
      end: Math.round(end),
    }));
    if (normalized.some(({ index, start, end }) =>
      !Number.isInteger(index) || !this.lines[index] || !Number.isFinite(start) || !Number.isFinite(end) || end - start < 100
    )) return false;
    const before = this._snapshotTimes();
    let changed = false;
    normalized.forEach(({ index, start, end }) => {
      const line = this.lines[index];
      if (line.start === start && line.end === end) return;
      line.start = start;
      line.end = end;
      this._syncSharedTimes(index);
      changed = true;
    });
    if (!changed) return false;
    this._history.push(before);
    this._emit('times', { index: normalized[0].index, indices: normalized.map(({ index }) => index), action: 'edit-segments' });
    return true;
  }

  /**
   * Nudges all selected timed segments by one delta as a single history operation.
   * @param {number} deltaMs
   * @returns {boolean}
   */
  nudgeSelectedSegments(deltaMs) {
    if (this.recordingIndex !== -1 || !Number.isFinite(deltaMs)) return false;
    const indices = [...this.selectedIndices].filter((index) => {
      const line = this.lines[index];
      return line && Number.isFinite(line.start) && Number.isFinite(line.end);
    });
    if (indices.length === 0) return false;
    const delta = Math.round(deltaMs);
    const before = this._snapshotTimes();
    indices.forEach((index) => {
      const line = this.lines[index];
      const length = line.end - line.start;
      line.start = Math.max(0, line.start + delta);
      line.end = line.start + length;
      this._syncSharedTimes(index);
    });
    this._history.push(before);
    this._emit('times', { indices, action: 'nudge-selected', deltaMs: delta });
    return true;
  }

  /** Clears timings for selected segments as one undoable operation. */
  deleteSelectedTimes() {
    if (this.recordingIndex !== -1) return 0;
    const indices = [...this.selectedIndices].filter((index) => {
      const line = this.lines[index];
      return line && (Number.isFinite(line.start) || Number.isFinite(line.end));
    });
    if (indices.length === 0) return 0;
    const before = this._snapshotTimes();
    indices.forEach((index) => {
      this.lines[index].start = null;
      this.lines[index].end = null;
      this._syncSharedTimes(index);
    });
    this._history.push(before);
    this._emit('times', { indices, action: 'delete-selected' });
    return indices.length;
  }

  /**
   * Duplicates selected lines and places each copy directly after its source segment.
   * @returns {number}
   */
  duplicateSelectedSegments() {
    if (this.recordingIndex !== -1) return 0;
    const indices = [...this.selectedIndices]
      .filter((index) => this.lines[index] && Number.isFinite(this.lines[index].start) && Number.isFinite(this.lines[index].end))
      .sort((a, b) => a - b);
    if (indices.length === 0) return 0;
    const snapshot = this._snapshotStructure();
    this._history.push(snapshot);

    const copyIndices = [];
    let offset = 0;
    indices.forEach((index) => {
      // `offset` accounts for copies already inserted before this source, so the
      // copy always lands directly after its source and the list stays in order.
      const position = index + offset;
      const source = this.lines[position];
      if (!source) return;
      const duration = source.end - source.start;
      const id = `line_${Date.now()}_${index}_${Math.random().toString(36).slice(2, 8)}`;
      const start = source.end;
      const end = source.end + duration;
      this.tracks.forEach((track) => {
        const sourceLine = track.lines[position];
        if (!sourceLine) return;
        track.lines.splice(position + 1, 0, {
          id,
          text: sourceLine.text,
          start,
          end,
        });
        track.lyricsText = track.lines.map((line) => line.text).join('\n');
      });
      offset += 1;
      copyIndices.push(position + 1);
    });

    this.lines = this.tracks[0].lines;
    this.lyricsText = this.tracks[0].lyricsText;
    this.selectedIndices = new Set(copyIndices);
    this.selectedIndex = copyIndices[0] ?? this.selectedIndex;
    this._emit('lyrics', { action: 'duplicate-segments', indices: copyIndices });
    return copyIndices.length;
  }

  /** @returns {boolean} */
  undo() {
    if (!this._history.canUndo()) return false;
    const previousState = this._history.peekUndo();
    const current = previousState?.kind === 'structure' ? this._snapshotStructure() : this._snapshotTimes();
    const previous = this._history.undo(current);
    if (!previous) return false;
    const applied = previous.kind === 'structure'
      ? this._applyStructureSnapshot(previous)
      : this._applySnapshot(previous);
    if (!applied) return false;
    this._emit('history', { action: 'undo', structure: previous.kind === 'structure' });
    return true;
  }

  /** @returns {boolean} */
  redo() {
    if (!this._history.canRedo()) return false;
    const nextState = this._history.peekRedo();
    const current = nextState?.kind === 'structure' ? this._snapshotStructure() : this._snapshotTimes();
    const next = this._history.redo(current);
    if (!next) return false;
    const applied = next.kind === 'structure'
      ? this._applyStructureSnapshot(next)
      : this._applySnapshot(next);
    if (!applied) return false;
    this._emit('history', { action: 'redo', structure: next.kind === 'structure' });
    return true;
  }

  /** @returns {boolean} */
  canUndo() {
    return this._history.canUndo();
  }

  /** @returns {boolean} */
  canRedo() {
    return this._history.canRedo();
  }

  /** @private */
  _snapshotStructure() {
    return {
      kind: 'structure',
      selectedIndex: this.selectedIndex,
      selectedIndices: [...this.selectedIndices],
      tracks: this.tracks.map((track) => ({
        lyricsText: track.lyricsText,
        enabled: track.enabled,
        lines: track.lines.map((line) => ({ ...line })),
      })),
    };
  }

  /** @private */
  _applyStructureSnapshot(snapshot) {
    if (!snapshot || snapshot.kind !== 'structure' || !Array.isArray(snapshot.tracks)) return false;
    this.lines = snapshot.tracks[0].lines.map((line) => ({ ...line }));
    this.tracks = snapshot.tracks.map((track, index) => ({
      id: `track-${index + 1}`,
      label: `Lyrics ${index + 1}`,
      lyricsText: track.lyricsText,
      lines: index === 0 ? this.lines : track.lines.map((line) => ({ ...line })),
      enabled: track.enabled,
    }));
    this.lyricsText = this.tracks[0]?.lyricsText || '';
    this.selectedIndex = this.lines.length
      ? Math.min(Math.max(snapshot.selectedIndex, 0), this.lines.length - 1)
      : -1;
    this.selectedIndices = new Set(
      (Array.isArray(snapshot.selectedIndices) ? snapshot.selectedIndices : [])
        .filter((index) => Number.isInteger(index) && index >= 0 && index < this.lines.length),
    );
    return true;
  }

  /**
   * Updates user settings.
   * @param {Partial<ReturnType<typeof createDefaultSettings>>} patch
   */
  updateSettings(patch) {
    if (!patch || typeof patch !== 'object') return;
    const next = { ...this.settings, ...patch };
    if (patch.recordKeys) {
      next.recordKeys = { ...this.settings.recordKeys, ...patch.recordKeys };
    }

    this.settings = next;
    this._emit('settings', { patch });
  }

  /**
   * Reassigns the key for a specific mode.
   * @param {'hold'|'toggle'} mode
   * @param {string} code
   * @returns {{ok: boolean, error?: string}}
   */
  setRecordKey(mode, code) {
    if (mode !== 'hold' && mode !== 'toggle') {
      return { ok: false, error: 'Invalid recording mode.' };
    }
    if (!code) return { ok: false, error: 'Invalid key.' };
    const otherMode = mode === 'hold' ? 'toggle' : 'hold';
    if (this.settings.recordKeys[otherMode] === code) {
      return { ok: false, error: 'That key is already assigned to the other mode.' };
    }
    this.settings = {
      ...this.settings,
      recordKeys: { ...this.settings.recordKeys, [mode]: code },
    };
    this._emit('settings', { patch: { recordKeys: this.settings.recordKeys } });
    return { ok: true };
  }

  /**
   * Changes the active recording mode.
   * @param {'hold'|'toggle'} mode
   */
  setMode(mode) {
    if (mode !== 'hold' && mode !== 'toggle') return;
    if (this.recordingIndex !== -1) return;
    if (this.settings.mode === mode) return;
    this.settings = { ...this.settings, mode };
    this._emit('settings', { patch: { mode } });
  }

  /**
   * Sets information about the loaded media.
   * @param {{name: string, kind: 'audio'|'video'}} media
   */
  setMedia(media) {
    this.mediaName = media?.name || '';
    this.mediaKind = media?.kind === 'video' ? 'video' : 'audio';
    this._emit('media', { ...media });
  }

  /** @param {string} title */
  setLyricsSourceTitle(title) {
    const normalized = String(title ?? '').trim().slice(0, 240);
    if (this.lyricsSourceTitle === normalized) return;
    this.lyricsSourceTitle = normalized;
    this._emit('source-title', { title: normalized });
  }

  /**
   * Stores provider attribution for the currently imported lyrics.
   * @param {unknown} attribution
   */
  setLyricsAttribution(attribution) {
    const normalized = sanitizeAttribution(attribution);
    const previous = this.lyricsAttribution;
    const unchanged = previous === normalized
      || (previous && normalized && Object.keys(normalized).every((key) => previous[key] === normalized[key]));
    if (unchanged) return;
    this.lyricsAttribution = normalized;
    this._emit('source-title', { title: this.lyricsSourceTitle, attribution: normalized });
  }

  /**
   * Selects the next untimed line after the given line.
   * @param {number} fromIndex
   * @returns {number} Selected index or -1.
   */
  selectNextUntimedAfter(fromIndex) {
    if (this.recordingIndex !== -1) return -1;
    const next = findNextUntimedIndex(this.lines, fromIndex);
    if (next === -1) return -1;
    this.select(next);
    return next;
  }

  /**
   * Restores a complete project (import or initial load).
   * @param {{
   *   lyricsText?: string,
   *   tracks?: Array<{id?: string, label?: string, lyricsText?: string, lines?: Array<{id?: string, text: string, start: number|null, end: number|null}>}>,
   *   lines?: Array<{id?: string, text: string, start: number|null, end: number|null}>,
   *   settings?: object,
   *   selectedIndex?: number,
   *   lyricsAttribution?: object|null
   * }} data
   */
  restoreProject(data) {
    const defaults = createDefaultSettings();
    const incomingSettings = data?.settings && typeof data.settings === 'object' ? data.settings : {};
    this.settings = {
      ...defaults,
      ...incomingSettings,
      recordKeys: { ...defaults.recordKeys, ...(incomingSettings.recordKeys || {}) },
      globalOffsetMs: Number.isFinite(incomingSettings.globalOffsetMs)
        ? Math.min(120000, Math.max(-120000, Math.round(incomingSettings.globalOffsetMs)))
        : defaults.globalOffsetMs,
    };

    this.lines = Array.isArray(data?.lines)
      ? data.lines
          .filter((line) => line && typeof line.text === 'string')
          .map((line, index) => ({
            id: typeof line.id === 'string' ? line.id : `line_${index + 1}`,
            text: line.text,
            start: Number.isFinite(line.start) ? Number(line.start) : null,
            end: Number.isFinite(line.end) ? Number(line.end) : null,
          }))
      : [];

    this.tracks = [
      {
        id: 'track-1',
        label: 'Lyrics 1',
        lyricsText: typeof data?.lyricsText === 'string' ? data.lyricsText : '',
        lines: this.lines,
        enabled: true,
      },
      { id: 'track-2', label: 'Lyrics 2', lyricsText: '', lines: [], enabled: false },
    ];
    if (Array.isArray(data?.tracks) && data.tracks[1]) {
      const secondary = data.tracks[1];
      this.tracks[1] = {
        id: 'track-2',
        label: 'Lyrics 2',
        lyricsText: typeof secondary.lyricsText === 'string' ? secondary.lyricsText : '',
        lines: Array.isArray(secondary.lines)
          ? secondary.lines
              .filter((line) => line && typeof line.text === 'string')
              .map((line, index) => ({
                id: typeof line.id === 'string' ? line.id : `line_${index + 1}`,
                text: line.text,
                start: this.lines[index]?.start ?? null,
                end: this.lines[index]?.end ?? null,
              }))
          : [],
        enabled: true,
      };
    }
    this.lyricsText = this.tracks[0].lyricsText;
    this.activeTrackIndex = 0;
    this.mediaName = typeof data?.mediaName === 'string' ? data.mediaName : '';
    this.mediaKind = data?.mediaKind === 'video' ? 'video' : 'audio';
    this.lyricsSourceTitle = typeof data?.lyricsSourceTitle === 'string' ? data.lyricsSourceTitle : '';
    this.lyricsAttribution = sanitizeAttribution(data?.lyricsAttribution);
    const selected = Number.isInteger(data?.selectedIndex) ? data.selectedIndex : 0;
    this.selectedIndex = this.lines.length
      ? Math.min(Math.max(selected, 0), this.lines.length - 1)
      : -1;
    this.selectedIndices = new Set();
    this.recordingIndex = -1;
    this._history.clear();
    this._emit('restore');
  }

  /**
   * Returns the current timing analysis.
   * @returns {ReturnType<typeof analyzeLines>}
   */
  analyze() {
    return analyzeLines(this.lines);
  }
}
