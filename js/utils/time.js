/**
 * Time utilities and timestamp formatting.
 * All internal operations use integer milliseconds.
 */

/**
 * Clamps a number to a range.
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
export function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

/**
 * Converts seconds to integer milliseconds, as required for timing capture.
 * @param {number} seconds
 * @returns {number}
 */
export function secondsToMs(seconds) {
  return Math.round(Number(seconds) * 1000);
}

/**
 * Converts milliseconds to seconds.
 * @param {number} ms
 * @returns {number}
 */
export function msToSeconds(ms) {
  return Number(ms) / 1000;
}

/**
 * Formats milliseconds as `mm:ss.mmm` for the interface.
 * @param {number|null|undefined} ms
 * @param {string} [fallback='—']
 * @returns {string}
 */
export function formatTimestamp(ms, fallback = '—') {
  if (!Number.isFinite(ms) || ms < 0) return fallback;
  const totalMs = Math.round(ms);
  const minutes = Math.floor(totalMs / 60000);
  const seconds = Math.floor((totalMs % 60000) / 1000);
  const millis = totalMs % 1000;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

/**
 * Formats a duration in seconds using the interface's time style.
 * @param {number|null|undefined} seconds
 * @param {string} [fallback='00:00.000']
 * @returns {string}
 */
export function formatSeconds(seconds, fallback = '00:00.000') {
  if (!Number.isFinite(seconds) || seconds < 0) return fallback;
  return formatTimestamp(secondsToMs(seconds));
}

/**
 * Formats a segment as `start → end`.
 * @param {number|null} start
 * @param {number|null} end
 * @returns {string}
 */
export function formatSegment(start, end) {
  if (start === null || end === null) return 'untimed';
  return `${formatTimestamp(start)} → ${formatTimestamp(end)}`;
}

/**
 * Formats milliseconds for SRT: `HH:MM:SS,mmm`.
 * @param {number} ms
 * @returns {string}
 */
export function formatSrtTime(ms) {
  const total = Math.max(0, Math.round(ms));
  const hours = Math.floor(total / 3600000);
  const minutes = Math.floor((total % 3600000) / 60000);
  const seconds = Math.floor((total % 60000) / 1000);
  const millis = total % 1000;
  return [
    String(hours).padStart(2, '0'),
    String(minutes).padStart(2, '0'),
    `${String(seconds).padStart(2, '0')},${String(millis).padStart(3, '0')}`,
  ].join(':');
}

/**
 * Formats milliseconds for WebVTT: `HH:MM:SS.mmm`.
 * @param {number} ms
 * @returns {string}
 */
export function formatVttTime(ms) {
  return formatSrtTime(ms).replace(',', '.');
}

/**
 * Formats milliseconds for ASS: `H:MM:SS.cc` (centiseconds).
 * @param {number} ms
 * @returns {string}
 */
export function formatAssTime(ms) {
  const total = Math.max(0, Math.round(ms));
  const hours = Math.floor(total / 3600000);
  const minutes = Math.floor((total % 3600000) / 60000);
  const seconds = Math.floor((total % 60000) / 1000);
  const centis = Math.floor((total % 1000) / 10);
  return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(centis).padStart(2, '0')}`;
}

/**
 * Formats a short duration in seconds with one decimal place.
 * @param {number} ms
 * @returns {string}
 */
export function formatDurationMs(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '0.0 s';
  return `${(ms / 1000).toFixed(1)} s`;
}

/**
 * Returns a line's duration in milliseconds.
 * @param {{start: number|null, end: number|null}} line
 * @returns {number|null}
 */
export function getLineDuration(line) {
  if (!line || !Number.isFinite(line.start) || !Number.isFinite(line.end)) return null;
  return line.end - line.start;
}
