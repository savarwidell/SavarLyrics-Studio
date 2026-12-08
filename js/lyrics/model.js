/**
 * Pure lyrics and segment model.
 * Does not access the DOM or playback; it only transforms and analyzes data.
 */

import { MIN_EXPORT_DURATION_MS } from '../config.js';

/**
 * Splits text into clean lines, ignoring empty lines.
 * @param {string} text
 * @returns {string[]}
 */
export function parseLyrics(text) {
  return String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/**
 * Creates a stable ID for a line within a generation.
 * @param {number} index
 * @returns {string}
 */
function createLineId(index) {
  return `line_${index + 1}`;
}

/**
 * Builds the line list, preserving timings for lines whose text matches exactly.
 * Matching follows the order of appearance,
 * so repeated choruses retain their respective timings.
 * @param {string[]} texts
 * @param {Array<{text: string, start: number|null, end: number|null}>} [previousLines=[]]
 * @returns {{lines: Array<{id: string, text: string, start: number|null, end: number|null}>, preservedCount: number}}
 */
export function buildLinesFromTexts(texts, previousLines = []) {
  /** @type {Map<string, Array<{start: number|null, end: number|null}>>} */
  const previousByText = new Map();
  for (const line of previousLines) {
    const key = String(line.text ?? '').trim();
    if (!previousByText.has(key)) previousByText.set(key, []);
    const hasTime =
      Number.isFinite(line.start) && Number.isFinite(line.end) && line.start >= 0 && line.end > line.start;
    previousByText.get(key).push({
      start: hasTime ? Number(line.start) : null,
      end: hasTime ? Number(line.end) : null,
    });
  }

  let preservedCount = 0;
  const lines = texts.map((text, index) => {
    const queue = previousByText.get(text);
    const match = queue && queue.length > 0 ? queue.shift() : null;
    if (match && match.start !== null) preservedCount += 1;
    return {
      id: createLineId(index),
      text,
      start: match ? match.start : null,
      end: match ? match.end : null,
    };
  });

  return { lines, preservedCount };
}

/**
 * Analyzes the timings of a line list.
 * @param {Array<{text: string, start: number|null, end: number|null}>} lines
 * @returns {{
 *   total: number,
 *   timedCount: number,
 *   pendingCount: number,
 *   overlapCount: number,
 *   shortCount: number,
 *   outOfOrder: boolean,
 *   timed: Array<{index: number, line: object, duration: number}>,
 *   noTimeIndices: Set<number>,
 *   overlapIndices: Set<number>,
 *   shortIndices: Set<number>
 * }}
 */
export function analyzeLines(lines) {
  const list = Array.isArray(lines) ? lines : [];
  const noTimeIndices = new Set();
  const overlapIndices = new Set();
  const shortIndices = new Set();
  const timed = [];

  list.forEach((line, index) => {
    const hasStart = Number.isFinite(line.start);
    const hasEnd = Number.isFinite(line.end);
    if (!hasStart || !hasEnd) {
      noTimeIndices.add(index);
      return;
    }
    const duration = line.end - line.start;
    if (duration < MIN_EXPORT_DURATION_MS) {
      shortIndices.add(index);
    }
    timed.push({ index, line, duration });
  });

  let outOfOrder = false;
  for (let i = 1; i < timed.length; i += 1) {
    if (timed[i].line.start < timed[i - 1].line.start) {
      outOfOrder = true;
      break;
    }
  }

  const chronological = timed.slice().sort(
    (a, b) => a.line.start - b.line.start || a.index - b.index,
  );
  let furthestEnd = -Infinity;
  let furthestIndex = -1;
  for (const entry of chronological) {
    if (entry.line.start < furthestEnd) {
      overlapIndices.add(entry.index);
      overlapIndices.add(furthestIndex);
    }
    if (entry.line.end > furthestEnd) {
      furthestEnd = entry.line.end;
      furthestIndex = entry.index;
    }
  }

  return {
    total: list.length,
    timedCount: timed.length,
    pendingCount: noTimeIndices.size,
    overlapCount: overlapIndices.size,
    shortCount: shortIndices.size,
    outOfOrder,
    timed,
    noTimeIndices,
    overlapIndices,
    shortIndices,
  };
}

/**
 * Finds the next untimed line after an index (without wrapping).
 * @param {Array<{start: number|null, end: number|null}>} lines
 * @param {number} fromIndex
 * @returns {number} Found index or -1.
 */
export function findNextUntimedIndex(lines, fromIndex) {
  for (let index = fromIndex + 1; index < lines.length; index += 1) {
    if (!Number.isFinite(lines[index].start) || !Number.isFinite(lines[index].end)) {
      return index;
    }
  }
  return -1;
}

/**
 * Index of the active line at a given moment.
 * If segments overlap, the one that started later takes precedence.
 * @param {Array<{start: number|null, end: number|null}>} lines
 * @param {number} seconds
 * @returns {number}
 */
export function findActiveLineIndex(lines, seconds) {
  const timeMs = seconds * 1000;
  let active = -1;
  let latestStart = -Infinity;
  lines.forEach((line, index) => {
    if (!Number.isFinite(line.start) || !Number.isFinite(line.end)) return;
    if (timeMs >= line.start && timeMs < line.end && line.start >= latestStart) {
      active = index;
      latestStart = line.start;
    }
  });
  return active;
}

/**
 * Index of the next timed line that starts after the given moment.
 * @param {Array<{start: number|null, end: number|null}>} lines
 * @param {number} seconds
 * @returns {number}
 */
export function findUpcomingLineIndex(lines, seconds) {
  const timeMs = seconds * 1000;
  let bestIndex = -1;
  let bestStart = Infinity;
  lines.forEach((line, index) => {
    if (!Number.isFinite(line.start)) return;
    if (line.start > timeMs && line.start < bestStart) {
      bestIndex = index;
      bestStart = line.start;
    }
  });
  return bestIndex;
}

/**
 * Returns timed lines in chronological order.
 * @param {Array<{text: string, start: number|null, end: number|null}>} lines
 * @returns {Array<{index: number, text: string, start: number, end: number}>}
 */
export function getTimedLinesInOrder(lines) {
  return (Array.isArray(lines) ? lines : [])
    .map((line, index) => ({ index, line }))
    .filter(({ line }) => Number.isFinite(line.start) && Number.isFinite(line.end))
    .sort((a, b) => a.line.start - b.line.start || a.index - b.index)
    .map(({ index, line }) => ({
      index,
      text: line.text,
      start: line.start,
      end: line.end,
    }));
}

/**
 * Indicates whether a line has a complete segment.
 * @param {{start: number|null, end: number|null}} line
 * @returns {boolean}
 */
export function hasTime(line) {
  return Boolean(line) && Number.isFinite(line.start) && Number.isFinite(line.end);
}
