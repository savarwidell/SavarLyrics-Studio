/**
 * SRT, WebVTT, and ASS subtitle generation and validation.
 * Pure functions with no DOM access.
 */

import { MIN_EXPORT_DURATION_MS } from '../config.js';
import { analyzeLines, getTimedLinesInOrder } from '../lyrics/model.js';
import {
  formatAssTime,
  formatDurationMs,
  formatSrtTime,
  formatVttTime,
} from '../utils/time.js';

/** @typedef {'srt'|'vtt'|'ass'} SubtitleFormat */

/**
 * Normalizes line text for a cue.
 * @param {string} text
 * @returns {string}
 */
function normalizeCueText(text) {
  return String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n+/g, ' ')
    .trim();
}

/**
 * Builds cues in chronological order.
 * @param {Array<{text: string, start: number|null, end: number|null}>} lines
 * @returns {Array<{text: string, start: number, end: number, lineIndex: number}>}
 */
export function buildCues(lines) {
  return getTimedLinesInOrder(lines)
    .map((line) => ({
      lineIndex: line.index,
      text: normalizeCueText(line.text),
      start: line.start,
      end: line.end,
    }))
    .filter((cue) => cue.text.length > 0);
}

/**
 * Validates timings before export.
 * @param {Array<{text: string, start: number|null, end: number|null}>} lines
 * @returns {{
 *   canExport: boolean,
 *   cueCount: number,
 *   issues: Array<{severity: 'ok'|'warning'|'error', message: string}>
 * }}
 */
export function validateExport(lines) {
  const analysis = analyzeLines(lines);
  const issues = [];

  if (analysis.timedCount === 0) {
    issues.push({
      severity: 'error',
      message: 'There are no timed lines. Record at least one segment to export.',
    });
  } else {
    issues.push({
      severity: 'ok',
      message: `${analysis.timedCount} ${analysis.timedCount === 1 ? 'line' : 'lines'} ready to export in chronological order.`,
    });
  }

  if (analysis.pendingCount > 0) {
    issues.push({
      severity: 'warning',
      message: `${analysis.pendingCount} ${analysis.pendingCount === 1 ? 'line has' : 'lines have'} no timings and will not be included in the file.`,
    });
  }

  if (analysis.outOfOrder) {
    issues.push({
      severity: 'warning',
      message: 'The lyric order does not match the timing order. Cues will be exported by start time.',
    });
  }

  if (analysis.overlapCount > 0) {
    const refs = Array.from(analysis.overlapIndices)
      .sort((a, b) => a - b)
      .slice(0, 4)
      .map((index) => index + 1)
      .join(', ');
    issues.push({
      severity: 'warning',
      message: `${analysis.overlapCount} lines have overlapping segments (${refs}${analysis.overlapCount > 4 ? '…' : ''}). The file may look incorrect in the editor.`,
    });
  }

  if (analysis.shortCount > 0) {
    const durations = analysis.timed
      .filter(({ line }) => line.end - line.start < MIN_EXPORT_DURATION_MS)
      .slice(0, 3)
      .map(({ index, duration }) => `line ${index + 1}: ${formatDurationMs(duration)}`)
      .join(', ');
    issues.push({
      severity: 'warning',
      message: `${analysis.shortCount} ${analysis.shortCount === 1 ? 'segment lasts' : 'segments last'} less than 50 ms${durations ? ` (${durations})` : ''}.`,
    });
  }

  return {
    canExport: analysis.timedCount > 0,
    cueCount: analysis.timedCount,
    issues,
  };
}

/**
 * Generates an SRT file.
 * @param {Array<{text: string, start: number|null, end: number|null}>} lines
 * @param {{italic?: boolean, bold?: boolean}} [options]
 * @returns {string}
 */
export function generateSrt(lines, options = {}) {
  return buildCues(lines)
    .map((cue, index) => {
      let text = cue.text;
      if (options.italic || options.bold) {
        text = escapeTextPreservingStyleTags(text);
        if (options.italic) text = `<i>${text}</i>`;
        if (options.bold) text = `<b>${text}</b>`;
      }
      return `${index + 1}\n${formatSrtTime(cue.start)} --> ${formatSrtTime(cue.end)}\n${text}`;
    })
    .join('\n\n')
    .concat('\n');
}

function escapeTextPreservingStyleTags(text) {
  const tokenPattern = /<\/?[bi]>/gi;
  let result = '';
  let cursor = 0;
  for (const match of text.matchAll(tokenPattern)) {
    const index = match.index ?? 0;
    result += escapeHtml(text.slice(cursor, index)) + match[0].toLowerCase();
    cursor = index + match[0].length;
  }
  return result + escapeHtml(text.slice(cursor));
}

function escapeHtml(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Generates a WebVTT file.
 * @param {Array<{text: string, start: number|null, end: number|null}>} lines
 * @returns {string}
 */
export function generateVtt(lines) {
  const body = buildCues(lines)
    .map((cue, index) => {
      return `${index + 1}\n${formatVttTime(cue.start)} --> ${formatVttTime(cue.end)}\n${cue.text}`;
    })
    .join('\n\n');
  return `WEBVTT\n\n${body}${body ? '\n' : ''}`;
}

/**
 * Escapes special ASS characters while keeping the text readable.
 * @param {string} text
 * @returns {string}
 */
function escapeAssText(text) {
  return normalizeCueText(text)
    .replace(/\{/g, '(')
    .replace(/\}/g, ')')
    .replace(/\n/g, '\\N');
}

/**
 * Generates an ASS (Advanced SubStation Alpha) file.
 * @param {Array<{text: string, start: number|null, end: number|null}>} lines
 * @param {{title?: string, italic?: boolean, bold?: boolean}} [options]
 * @returns {string}
 */
export function generateAss(lines, options = {}) {
  const title = String(options.title || 'SavarLyrics Studio')
    .replace(/[\r\n]/g, ' ')
    .slice(0, 120);
  const cues = buildCues(lines);
  const header = [
    '[Script Info]',
    '; Generated by SavarLyrics Studio',
    `Title: ${title}`,
    'ScriptType: v4.00+',
    'WrapStyle: 0',
    'PlayResX: 1920',
    'PlayResY: 1080',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,2,1,2,10,10,20,1',
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  const events = cues.map((cue) => {
    return `Dialogue: 0,${formatAssTime(cue.start)},${formatAssTime(cue.end)},Default,,0,0,0,,${escapeAssText(cue.text)}`;
  });
  return `${header.concat(events).join('\n')}\n`;
}

/**
 * Generates subtitle content in the requested format.
 * @param {SubtitleFormat} format
 * @param {Array<{text: string, start: number|null, end: number|null}>} lines
 * @param {{title?: string}} [options]
 * @returns {string}
 */
export function generateSubtitle(format, lines, options = {}) {
  if (format === 'vtt') return generateVtt(lines);
  if (format === 'ass') return generateAss(lines, options);
  return generateSrt(lines, options);
}
