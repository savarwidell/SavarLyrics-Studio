/**
 * Unison (Better Lyrics) API integration.
 * Search returns metadata only; the full lyric body is fetched per result.
 */

import { parseLrcLyrics } from './lrclib.js';

const UNISON_API_BASE = 'https://unison.betterlyrics.org';
const UNISON_USER_AGENT = 'SavarLyrics Studio/1.0';
const UNISON_TIMEOUT_MS = 15000;
const UNISON_MAX_RESPONSE_CHARS = 2_500_000;
const UNISON_MAX_TTML_CHARS = 4_000_000;
const TTML_MAX_CUES = 20_000;

/**
 * @typedef {Object} UnisonSearchResult
 * @property {'unison'} provider
 * @property {string} videoId
 * @property {string} trackName
 * @property {string} artistName
 * @property {string} albumName
 * @property {number|null} duration
 * @property {string} format
 * @property {string} syncType
 * @property {number|null} matchScore Normalized score from 0 to 1.
 * @property {boolean} hasSyncedLyrics
 * @property {boolean} hasPlainLyrics
 * @property {{displayName: string, keyId: string}} submitter
 */

/**
 * Unison expects a browser-sent User-Agent, which scripts cannot override.
 * Identify the client through an explicit header when running outside a
 * browser, and fall back to a query parameter in browser contexts.
 * @returns {Record<string, string>}
 */
function buildRequestHeaders() {
  const headers = { Accept: 'application/json' };
  if (typeof window === 'undefined') {
    headers['User-Agent'] = UNISON_USER_AGENT;
  }
  return headers;
}

/**
 * Builds a request controller that honors the caller's abort signal and a timeout.
 * @param {AbortSignal} [signal]
 * @returns {{controller: AbortController, didTimeOut: () => boolean, cleanup: () => void}}
 */
function createRequestController(signal) {
  const controller = new AbortController();
  let timedOut = false;
  const abortFromCaller = () => controller.abort(signal?.reason);
  if (signal?.aborted) abortFromCaller();
  else signal?.addEventListener('abort', abortFromCaller, { once: true });
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, UNISON_TIMEOUT_MS);
  return {
    controller,
    didTimeOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abortFromCaller);
    },
  };
}

/**
 * Reads and validates a JSON response without unbounded parsing.
 * @param {Response} response
 * @returns {Promise<any>}
 */
async function readJsonResponse(response) {
  if (!response.ok) {
    throw new Error(`Unison request failed with status ${response.status}.`);
  }
  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > UNISON_MAX_RESPONSE_CHARS) {
    throw new Error('Unison returned a response that was too large to process safely.');
  }
  const text = await response.text();
  if (text.length > UNISON_MAX_RESPONSE_CHARS) {
    throw new Error('Unison returned a response that was too large to process safely.');
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('Unison returned invalid JSON.');
  }
}

/**
 * Searches Unison for candidate records (metadata only).
 * @param {{trackName: string, artistName?: string}} query
 * @param {{signal?: AbortSignal}} [options]
 * @returns {Promise<UnisonSearchResult[]>}
 */
export async function searchUnison({ trackName, artistName = '' }, { signal } = {}) {
  const combined = [trackName.trim(), artistName.trim()].filter(Boolean).join(' ').trim();
  if (!combined) return [];

  const params = new URLSearchParams({
    q: combined,
    limit: '20',
    client: UNISON_USER_AGENT,
  });
  const { controller, didTimeOut, cleanup } = createRequestController(signal);

  try {
    const response = await fetch(`${UNISON_API_BASE}/lyrics/search?${params}`, {
      headers: buildRequestHeaders(),
      signal: controller.signal,
    });
    const payload = await readJsonResponse(response);
    if (!payload || payload.success !== true || !Array.isArray(payload.data)) {
      throw new Error('Unison returned an invalid search response.');
    }

    return payload.data
      .map((item) => {
        const format = String(item?.format ?? '').trim().toLowerCase();
        const syncType = String(item?.syncType ?? '').trim().toLowerCase();
        const hasSyncedLyrics = (format === 'lrc' || format === 'ttml') && syncType !== 'plain';
        const duration = Number(item?.duration);
        const score = Number(item?.matchScore);
        const submitter = item?.submitter && typeof item.submitter === 'object' ? item.submitter : {};
        return {
          provider: /** @type {const} */ ('unison'),
          videoId: typeof item?.videoId === 'string' ? item.videoId.trim() : '',
          trackName: typeof item?.song === 'string' ? item.song.trim() : '',
          artistName: typeof item?.artist === 'string' ? item.artist.trim() : '',
          albumName: typeof item?.album === 'string' ? item.album.trim() : '',
          duration: Number.isFinite(duration) && duration > 0 ? duration : null,
          format,
          syncType,
          matchScore: Number.isFinite(score) ? Math.min(1, Math.max(0, score)) : null,
          hasSyncedLyrics,
          hasPlainLyrics: !hasSyncedLyrics,
          submitter: {
            displayName: typeof submitter.displayName === 'string' ? submitter.displayName.trim() : '',
            keyId: typeof submitter.keyId === 'string' ? submitter.keyId.trim() : '',
          },
        };
      })
      .filter((result) => result.videoId && result.trackName);
  } catch (error) {
    if (didTimeOut()) throw new Error('Unison search timed out. Please try again.');
    throw error;
  } finally {
    cleanup();
  }
}

/**
 * Fetches the full lyrics record for one Unison result.
 * @param {string} videoId
 * @param {{signal?: AbortSignal}} [options]
 * @returns {Promise<{
 *   provider: 'unison',
 *   videoId: string,
 *   trackName: string,
 *   artistName: string,
 *   albumName: string,
 *   duration: number|null,
 *   format: 'lrc'|'ttml',
 *   lyrics: string,
 *   submitter: {displayName: string, keyId: string}
 * }>}
 */
export async function fetchUnisonLyrics(videoId, { signal } = {}) {
  const id = String(videoId ?? '').trim();
  if (!id) throw new Error('The selected Unison result has no video ID.');

  const params = new URLSearchParams({ v: id, client: UNISON_USER_AGENT });
  const { controller, didTimeOut, cleanup } = createRequestController(signal);

  try {
    const response = await fetch(`${UNISON_API_BASE}/lyrics?${params}`, {
      headers: buildRequestHeaders(),
      signal: controller.signal,
    });
    const payload = await readJsonResponse(response);
    if (!payload || payload.success !== true || !payload.data || typeof payload.data !== 'object') {
      throw new Error('Unison did not return lyrics for the selected track.');
    }
    const record = payload.data;
    const lyrics = typeof record.lyrics === 'string' ? record.lyrics.trim() : '';
    if (!lyrics) throw new Error('Unison returned an empty lyrics record.');

    let format = String(record.format ?? '').trim().toLowerCase();
    if (format !== 'lrc' && format !== 'ttml') {
      if (/<tt[\s>]/i.test(lyrics)) format = 'ttml';
      else if (/\[\d{1,3}:[0-5]\d/.test(lyrics)) format = 'lrc';
      else throw new Error('Unison returned an unsupported lyrics format.');
    }
    if (lyrics.length > UNISON_MAX_RESPONSE_CHARS) {
      throw new Error('The Unison lyrics are too large to process safely.');
    }

    const duration = Number(record.duration);
    const submitter = record.submitter && typeof record.submitter === 'object' ? record.submitter : {};
    return {
      provider: /** @type {const} */ ('unison'),
      videoId: id,
      trackName: typeof record.song === 'string' ? record.song.trim() : '',
      artistName: typeof record.artist === 'string' ? record.artist.trim() : '',
      albumName: typeof record.album === 'string' ? record.album.trim() : '',
      duration: Number.isFinite(duration) && duration > 0 ? duration : null,
      format: /** @type {'lrc'|'ttml'} */ (format),
      lyrics,
      submitter: {
        displayName: typeof submitter.displayName === 'string' ? submitter.displayName.trim() : '',
        keyId: typeof submitter.keyId === 'string' ? submitter.keyId.trim() : '',
      },
    };
  } catch (error) {
    if (didTimeOut()) throw new Error('Unison lyrics timed out. Please try again.');
    throw error;
  } finally {
    cleanup();
  }
}

/**
 * Decodes the XML entities that appear in TTML lyric text.
 * @param {string} value
 * @returns {string}
 */
function decodeXmlEntities(value) {
  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity) => {
    const lower = String(entity).toLowerCase();
    if (lower.startsWith('#x')) {
      const code = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    if (lower.startsWith('#')) {
      const code = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
    return named[lower] ?? match;
  });
}

/**
 * Converts a TTML time expression into milliseconds.
 * @param {string} value
 * @returns {number}
 */
function parseTtmlTime(value) {
  const text = String(value ?? '').trim();
  if (!text) return NaN;
  const parts = text.replace(',', '.').split(':');
  if (parts.length === 4) parts.pop();
  if (parts.length > 3 || parts.length === 0) return NaN;
  const seconds = Number(parts[parts.length - 1]);
  const minutes = parts.length >= 2 ? Number(parts[parts.length - 2]) : 0;
  const hours = parts.length >= 3 ? Number(parts[parts.length - 3]) : 0;
  if (![seconds, minutes, hours].every(Number.isFinite)) return NaN;
  return Math.round((hours * 3600 + minutes * 60 + seconds) * 1000);
}

/**
 * Extracts an attribute value from a TTML tag.
 * @param {string} attributes
 * @param {string} name
 * @returns {string}
 */
function readAttribute(attributes, name) {
  const pattern = new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i');
  return String(attributes ?? '').match(pattern)?.[1] ?? '';
}

/**
 * Parses TTML lyrics into lyric lines and millisecond segments.
 * @param {string} ttml
 * @param {number} [durationSeconds]
 * @returns {Promise<{lyricsText: string, timings: Array<{start: number, end: number}>}>}
 */
export async function parseTtmlLyrics(ttml, durationSeconds = 0) {
  const source = String(ttml ?? '');
  if (source.length > UNISON_MAX_TTML_CHARS) {
    throw new Error('The TTML lyrics are too large to process safely.');
  }

  const cues = [];
  const paragraphPattern = /<p\b([^>]*)>([\s\S]*?)<\/p\s*>/gi;
  let match;
  while ((match = paragraphPattern.exec(source)) !== null) {
    if (cues.length > 0 && cues.length % 250 === 0) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    const attributes = match[1];
    const begin = parseTtmlTime(readAttribute(attributes, 'begin'));
    if (!Number.isFinite(begin)) continue;

    let inner = match[2]
      .replace(/<span\b[^>]*ttm:role\s*=\s*["']x-(?:translation|transliteration)["'][^>]*>[\s\S]*?<\/span\s*>/gi, '')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]+>/g, '');
    inner = decodeXmlEntities(inner).replace(/\s+/g, ' ').trim();
    if (!inner) continue;

    const end = parseTtmlTime(readAttribute(attributes, 'end'));
    cues.push({ start: begin, end: Number.isFinite(end) ? end : null, text: inner });
    if (cues.length >= TTML_MAX_CUES) {
      throw new Error('The TTML lyrics contain too many cues to process safely.');
    }
  }

  if (cues.length === 0) {
    throw new Error('The TTML lyrics did not contain any timed lines.');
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
 * Parses a fetched Unison record using its declared format.
 * @param {{format: 'lrc'|'ttml', lyrics: string}} record
 * @param {number} [durationSeconds]
 * @returns {Promise<{lyricsText: string, timings: Array<{start: number, end: number}>}>}
 */
export async function parseUnisonLyrics(record, durationSeconds = 0) {
  if (record?.format === 'lrc') {
    return parseLrcLyrics(record.lyrics, durationSeconds);
  }
  if (record?.format === 'ttml') {
    return parseTtmlLyrics(record.lyrics, durationSeconds);
  }
  throw new Error('Unison returned an unsupported lyrics format.');
}
