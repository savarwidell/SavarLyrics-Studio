const LRCLIB_API_URL = 'https://lrclib.net/api/search';
const LRCLIB_USER_AGENT = 'SavarLyrics Studio v1.0';
const LRCLIB_TIMEOUT_MS = 12000;
const LRCLIB_MAX_RESPONSE_CHARS = 2_000_000;
const LRC_TIMESTAMP_TAG_PATTERN = /\[\d{1,3}:[0-5]\d(?:[.:]\d{1,3})?\]/g;
const LRC_METADATA_LINE_PATTERN = /^\[(?:ar|ti|al|by|offset|re|ve|length):[^\]]*\]\s*$/i;

/**
 * @typedef {Object} LrclibSearchResult
 * @property {string} trackName
 * @property {string} artistName
 * @property {string} albumName
 * @property {number|null} duration Duration in seconds, when provided by LRCLIB.
 * @property {string|null} syncedLyrics
 * @property {string|null} plainLyrics
 * @property {boolean} hasSyncedLyrics
 * @property {boolean} hasPlainLyrics
 * @property {string} snippet First few lyric lines used for visual verification.
 */

/**
 * Builds a short lyric snippet for result previews.
 * @param {string} lyrics
 * @param {number} [maxLines=3]
 * @returns {string}
 */
export function buildLyricsSnippet(lyrics, maxLines = 3) {
  const lines = [];
  for (const rawLine of String(lyrics ?? '').split(/\r?\n/)) {
    const text = rawLine.replace(LRC_TIMESTAMP_TAG_PATTERN, '').trim();
    if (!text || LRC_METADATA_LINE_PATTERN.test(text)) continue;
    lines.push(text);
    if (lines.length >= maxLines) break;
  }
  return lines.join('\n');
}

/**
 * Searches LRCLIB and returns every match with its metadata and lyrics.
 * The caller decides which result to import, so no match is auto-selected.
 * @param {{trackName: string, artistName?: string}} query
 * @returns {Promise<LrclibSearchResult[]>}
 */
export async function searchLrclib({ trackName, artistName = '' }, { signal } = {}) {
  const params = new URLSearchParams({ q: trackName.trim() });
  if (artistName.trim()) params.set('artist_name', artistName.trim());

  const controller = new AbortController();
  let timedOut = false;
  const abortFromCaller = () => controller.abort(signal?.reason);
  if (signal?.aborted) abortFromCaller();
  else signal?.addEventListener('abort', abortFromCaller, { once: true });
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, LRCLIB_TIMEOUT_MS);

  try {
    const response = await fetch(`${LRCLIB_API_URL}?${params}`, {
      headers: { 'X-User-Agent': LRCLIB_USER_AGENT },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`LRCLIB search failed with status ${response.status}.`);
    }
    const contentLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > LRCLIB_MAX_RESPONSE_CHARS) {
      throw new Error('LRCLIB returned a response that was too large to process safely.');
    }
    const responseText = await response.text();
    if (responseText.length > LRCLIB_MAX_RESPONSE_CHARS) {
      throw new Error('LRCLIB returned a response that was too large to process safely.');
    }
    let results;
    try {
      results = JSON.parse(responseText);
    } catch {
      throw new Error('LRCLIB returned invalid JSON.');
    }
    if (!Array.isArray(results)) {
      throw new Error('LRCLIB returned an invalid search response.');
    }

    const normalizedTrackName = trackName.trim();
    const normalizedArtistName = artistName.trim();
    return results
      .map((result) => {
        const syncedLyrics = typeof result.syncedLyrics === 'string' ? result.syncedLyrics.trim() : '';
        const plainLyrics = typeof result.plainLyrics === 'string' ? result.plainLyrics.trim() : '';
        const duration = Number(result.duration);
        return {
          trackName: (typeof result.trackName === 'string' ? result.trackName.trim() : '') || normalizedTrackName,
          artistName: (typeof result.artistName === 'string' ? result.artistName.trim() : '') || normalizedArtistName,
          albumName: typeof result.albumName === 'string' ? result.albumName.trim() : '',
          duration: Number.isFinite(duration) && duration > 0 ? duration : null,
          syncedLyrics: syncedLyrics || null,
          plainLyrics: plainLyrics || null,
          hasSyncedLyrics: Boolean(syncedLyrics),
          hasPlainLyrics: Boolean(plainLyrics),
          snippet: buildLyricsSnippet(syncedLyrics || plainLyrics),
        };
      })
      .filter((result) => result.hasSyncedLyrics || result.hasPlainLyrics);
  } catch (error) {
    if (timedOut) throw new Error('LRCLIB search timed out. Please try again.');
    throw error;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abortFromCaller);
  }
}

/**
 * Extracts a track title and optional artist from a media filename.
 * @param {string} filename
 * @returns {{trackName: string, artistName: string}}
 */
export function parseMediaFilename(filename) {
  const withoutExtension = String(filename ?? '')
    .split(/[\\/]/)
    .pop()
    .replace(/\.[^.]+$/, '')
    .trim();
  const separator = withoutExtension.match(/\s[-–—]\s/);
  if (!separator || separator.index === undefined) {
    return { trackName: withoutExtension, artistName: '' };
  }

  const artistName = withoutExtension.slice(0, separator.index).trim();
  const trackName = withoutExtension.slice(separator.index + separator[0].length).trim();
  return trackName
    ? { trackName, artistName }
    : { trackName: withoutExtension, artistName: '' };
}

/**
 * Parses timestamped LRC text into lyric lines and millisecond segments.
 * @param {string} lrc
 * @param {number} [durationSeconds]
 * @returns {Promise<{lyricsText: string, timings: Array<{start: number, end: number}>}>}
 */
export async function parseLrcLyrics(lrc, durationSeconds = 0) {
  const timestampPattern = /\[(\d{1,3}):([0-5]\d)(?:[.:](\d{1,3}))?\]/g;
  const cues = [];
  const rawLines = String(lrc ?? '').split(/\r?\n/);
  if (rawLines.length > 20000) {
    throw new Error('The lyrics contain too many lines to process safely.');
  }

  for (let lineIndex = 0; lineIndex < rawLines.length; lineIndex += 1) {
    const rawLine = rawLines[lineIndex];
    if (lineIndex > 0 && lineIndex % 250 === 0) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    const timestamps = [];
    for (const match of rawLine.matchAll(timestampPattern)) {
      if (cues.length + timestamps.length >= 20000) {
        throw new Error('The lyrics contain too many timestamps to process safely.');
      }
      const minutes = Number(match[1]);
      const seconds = Number(match[2]);
      const fraction = (match[3] || '0').padEnd(3, '0');
      timestamps.push((minutes * 60 + seconds) * 1000 + Number(fraction));
    }

    const text = rawLine.replace(timestampPattern, '').trim();
    if (!text || timestamps.length === 0) continue;
    for (const start of timestamps) cues.push({ start, text });
  }

  if (cues.length > 20000) {
    throw new Error('The lyrics contain too many timestamps to process safely.');
  }
  cues.sort((first, second) => first.start - second.start);
  const lyricsText = cues.map((cue) => cue.text).join('\n');
  const durationMs = Number.isFinite(durationSeconds) && durationSeconds > 0
    ? Math.round(durationSeconds * 1000)
    : 0;
  const timings = cues.map((cue, index) => {
    const nextStart = cues[index + 1]?.start;
    const candidateEnd = Number.isFinite(nextStart) && nextStart - cue.start >= 50
      ? nextStart
      : index === cues.length - 1 && durationMs > cue.start + 50
        ? durationMs
        : cue.start + 3500;
    return { start: Math.round(cue.start), end: Math.max(Math.round(cue.start) + 1, Math.round(candidateEnd)) };
  });

  return { lyricsText, timings };
}
