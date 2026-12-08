/**
 * Manual subtitle parsing for LRC and SRT text.
 * LRC reuses the parser used by the LRCLIB integration.
 */

import { parseLrcLyrics } from './lrclib.js';

const MAX_SUBTITLE_CHARS = 4_000_000;
const MAX_CUES = 20_000;
const SRT_TIMESTAMP_PATTERN = /\d{1,3}:[0-5]\d:[0-5]\d[,.]\d{1,3}\s*-->\s*\d{1,3}:[0-5]\d:[0-5]\d[,.]\d{1,3}/;
const LRC_TIMESTAMP_PATTERN = /\[\d{1,3}:[0-5]\d(?:[.:]\d{1,3})?\]/;

/**
 * Identifies the subtitle format used by the supplied text.
 * @param {string} text
 * @returns {'lrc'|'srt'|'unknown'}
 */
export function detectSubtitleFormat(text) {
  const value = String(text ?? '');
  if (SRT_TIMESTAMP_PATTERN.test(value)) return 'srt';
  if (LRC_TIMESTAMP_PATTERN.test(value)) return 'lrc';
  return 'unknown';
}

/**
 * Converts an SRT timestamp (HH:MM:SS,mmm) into milliseconds.
 * @param {string} value
 * @returns {number}
 */
function parseSrtTimestamp(value) {
  const text = String(value ?? '');
  const longMatch = text.match(/(\d{1,3}):([0-5]\d):([0-5]\d)[,.](\d{1,3})/);
  if (longMatch) {
    const hours = Number(longMatch[1]);
    const minutes = Number(longMatch[2]);
    const seconds = Number(longMatch[3]);
    const fraction = longMatch[4].padEnd(3, '0');
    return (hours * 3600 + minutes * 60 + seconds) * 1000 + Number(fraction);
  }
  const shortMatch = text.match(/(\d{1,3}):([0-5]\d)[,.](\d{1,3})/);
  if (shortMatch) {
    const minutes = Number(shortMatch[1]);
    const seconds = Number(shortMatch[2]);
    const fraction = shortMatch[3].padEnd(3, '0');
    return (minutes * 60 + seconds) * 1000 + Number(fraction);
  }
  return NaN;
}

/**
 * Removes SRT control tags while keeping the supported <b> and <i> formatting.
 * @param {string} value
 * @returns {string}
 */
function cleanCueText(value) {
  return String(value ?? '')
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/<[^>]+>/g, (tag) => (/^<\/?[ib]>$/i.test(tag.trim()) ? tag.trim() : ''))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parses SRT subtitles into lyric lines and millisecond segments.
 * @param {string} srt
 * @param {number} [durationSeconds]
 * @returns {Promise<{lyricsText: string, timings: Array<{start: number, end: number}>}>}
 */
export async function parseSrtLyrics(srt, durationSeconds = 0) {
  const normalized = String(srt ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n');
  if (normalized.length > MAX_SUBTITLE_CHARS) {
    throw new Error('The subtitle file is too large to process safely.');
  }

  const blocks = normalized.split(/\n{2,}/);
  const cues = [];
  for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
    if (blockIndex > 0 && blockIndex % 250 === 0) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    const lines = blocks[blockIndex]
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;

    let timingIndex = lines.findIndex((line) => line.includes('-->'));
    if (timingIndex === -1) continue;
    if (timingIndex > 1) timingIndex = 1;
    const timingLine = lines[timingIndex];
    const [startPart, endPart = ''] = timingLine.split('-->');
    const start = parseSrtTimestamp(startPart);
    if (!Number.isFinite(start)) continue;
    const end = parseSrtTimestamp(endPart);

    const text = cleanCueText(lines.slice(timingIndex + 1).join(' '));
    if (!text) continue;
    cues.push({ start: Math.round(start), end: Number.isFinite(end) ? Math.round(end) : null, text });
    if (cues.length > MAX_CUES) {
      throw new Error('The subtitle file contains too many cues to process safely.');
    }
  }

  if (cues.length === 0) {
    throw new Error('The SRT subtitles did not contain any usable cues.');
  }
  cues.sort((first, second) => first.start - second.start);
  const durationMs = Number.isFinite(durationSeconds) && durationSeconds > 0
    ? Math.round(durationSeconds * 1000)
    : 0;
  const timings = cues.map((cue, index) => {
    const nextStart = cues[index + 1]?.start;
    const candidateEnd = Number.isFinite(cue.end) && cue.end > cue.start
      ? cue.end
      : Number.isFinite(nextStart) && nextStart > cue.start
        ? nextStart
        : index === cues.length - 1 && durationMs > cue.start + 50
          ? durationMs
          : cue.start + 3500;
    return {
      start: cue.start,
      end: Math.max(cue.start + 1, Math.round(candidateEnd)),
    };
  });

  return { lyricsText: cues.map((cue) => cue.text).join('\n'), timings };
}

/**
 * Detects and parses LRC or SRT subtitle text.
 * @param {string} text
 * @param {number} [durationSeconds]
 * @returns {Promise<{lyricsText: string, timings: Array<{start: number, end: number}>, format: 'lrc'|'srt'}>}
 */
export async function parseSubtitleText(text, durationSeconds = 0) {
  const format = detectSubtitleFormat(text);
  if (format === 'lrc') {
    const parsed = await parseLrcLyrics(text, durationSeconds);
    return { ...parsed, format };
  }
  if (format === 'srt') {
    const parsed = await parseSrtLyrics(text, durationSeconds);
    return { ...parsed, format };
  }
  throw new Error('No LRC or SRT timestamps were detected in the subtitle text.');
}
