/**
 * Project persistence in localStorage and JSON export/import.
 */

import {
  AUTOSAVE_DELAY_MS,
  DEFAULT_SETTINGS,
  SPEEDS,
  STORAGE_KEYS,
  createDefaultSettings,
  getBaseName,
} from '../config.js';
import { debounce } from '../utils/dom.js';
import { downloadTextFile } from '../export/download.js';
import { sanitizeAttribution } from '../lyrics/attribution.js';

const PROJECT_VERSION = 1;

/**
 * Normalizes settings from storage or an external JSON file.
 * @param {object} [raw]
 * @returns {ReturnType<typeof createDefaultSettings>}
 */
function sanitizeSettings(raw) {
  const defaults = createDefaultSettings();
  if (!raw || typeof raw !== 'object') return defaults;
  const keys = raw.recordKeys && typeof raw.recordKeys === 'object' ? raw.recordKeys : {};
  const speed = Number(raw.speed);
  const volume = Number(raw.volume);
  const fontScale = Number(raw.fontScale);
  const globalOffsetMs = Number(raw.globalOffsetMs);
  return {
    theme: raw.theme === 'light' ? 'light' : 'dark',
    mode: raw.mode === 'toggle' ? 'toggle' : 'hold',
    autoAdvance: typeof raw.autoAdvance === 'boolean' ? raw.autoAdvance : defaults.autoAdvance,
    speed: SPEEDS.includes(speed) ? speed : defaults.speed,
    volume: Number.isFinite(volume) ? Math.min(Math.max(volume, 0), 1) : defaults.volume,
    fontScale: Number.isFinite(fontScale) ? Math.min(Math.max(fontScale, 0.85), 1.4) : defaults.fontScale,
    playerAtTop: typeof raw.playerAtTop === 'boolean' ? raw.playerAtTop : defaults.playerAtTop,
    globalOffsetMs: Number.isFinite(globalOffsetMs)
      ? Math.min(120000, Math.max(-120000, Math.round(globalOffsetMs)))
      : defaults.globalOffsetMs,
    recordKeys: {
      hold: typeof keys.hold === 'string' && keys.hold ? keys.hold : defaults.recordKeys.hold,
      toggle: typeof keys.toggle === 'string' && keys.toggle ? keys.toggle : defaults.recordKeys.toggle,
    },
  };
}

/**
 * Normalizes an imported line.
 * @param {any} raw
 * @param {number} index
 * @returns {{id: string, text: string, start: number|null, end: number|null}|null}
 */
function sanitizeLine(raw, index) {
  if (!raw || typeof raw.text !== 'string') return null;
  const text = raw.text.trim();
  if (!text) return null;
  const start = Number.isFinite(raw.start) ? Math.max(0, Math.round(raw.start)) : null;
  const end = Number.isFinite(raw.end) ? Math.max(0, Math.round(raw.end)) : null;
  const validPair = start !== null && end !== null && end > start;
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : `line_${index + 1}`,
    text,
    start: validPair ? start : null,
    end: validPair ? end : null,
  };
}

/**
 * Validates and normalizes a project object.
 * @param {any} raw
 * @returns {object|null}
 */
export function sanitizeProject(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.version !== undefined && Number(raw.version) !== PROJECT_VERSION) {
    throw new Error(`Unsupported project version (${raw.version}).`);
  }
  if (!Array.isArray(raw.lines)) {
    throw new Error('The project does not contain a valid line list.');
  }

  const lines = raw.lines
    .map((line, index) => sanitizeLine(line, index))
    .filter(Boolean);
  const tracks = Array.isArray(raw.tracks)
    ? raw.tracks.slice(0, 2).map((track, trackIndex) => ({
        id: trackIndex === 0 ? 'track-1' : 'track-2',
        label: trackIndex === 0 ? 'Lyrics 1' : 'Lyrics 2',
        lyricsText: typeof track?.lyricsText === 'string' ? track.lyricsText : '',
        lines: Array.isArray(track?.lines)
          ? track.lines.map((line, index) => sanitizeLine(line, index)).filter(Boolean)
          : [],
      }))
    : [];
  if (!tracks.length) {
    tracks.push({
      id: 'track-1',
      label: 'Lyrics 1',
      lyricsText: typeof raw.lyricsText === 'string' ? raw.lyricsText : lines.map((line) => line.text).join('\n'),
      lines,
    });
  }
  if (!tracks[1]) tracks.push({ id: 'track-2', label: 'Lyrics 2', lyricsText: '', lines: [] });
  const settings = sanitizeSettings(raw.settings);
  const selectedIndex = Number.isInteger(raw.selectedIndex)
    ? Math.min(Math.max(raw.selectedIndex, 0), Math.max(0, lines.length - 1))
    : 0;

  return {
    version: PROJECT_VERSION,
    savedAt: typeof raw.savedAt === 'string' ? raw.savedAt : new Date().toISOString(),
    lyricsText: typeof raw.lyricsText === 'string' ? raw.lyricsText : lines.map((line) => line.text).join('\n'),
    lines,
    tracks,
    settings,
    selectedIndex: lines.length ? selectedIndex : -1,
    mediaName: typeof raw.mediaName === 'string' ? raw.mediaName.slice(0, 240) : '',
    mediaKind: raw.mediaKind === 'video' ? 'video' : 'audio',
    lyricsSourceTitle: typeof raw.lyricsSourceTitle === 'string' ? raw.lyricsSourceTitle.slice(0, 240) : '',
    lyricsAttribution: sanitizeAttribution(raw.lyricsAttribution),
  };
}

/**
 * Serializes the current state as a project object.
 * @param {import('../core/state.js').AppState} state
 * @returns {object}
 */
export function serializeProject(state) {
  return {
    version: PROJECT_VERSION,
    savedAt: new Date().toISOString(),
    lyricsText: state.lyricsText,
    lines: state.lines.map((line) => ({
      id: line.id,
      text: line.text,
      start: line.start,
      end: line.end,
    })),
    tracks: state.tracks.map((track) => ({
      id: track.id,
      label: track.label,
      lyricsText: track.lyricsText,
      lines: track.lines.map((line) => ({
        id: line.id,
        text: line.text,
        start: line.start,
        end: line.end,
      })),
    })),
    settings: {
      ...state.settings,
      recordKeys: { ...state.settings.recordKeys },
    },
    selectedIndex: state.selectedIndex,
    mediaName: state.mediaName,
    mediaKind: state.mediaKind,
    lyricsSourceTitle: state.lyricsSourceTitle,
    lyricsAttribution: state.lyricsAttribution,
  };
}

/**
 * Saves the project to localStorage.
 * @param {import('../core/state.js').AppState} state
 * @returns {{ok: boolean, error?: Error}}
 */
export function saveProject(state) {
  try {
    localStorage.setItem(STORAGE_KEYS.project, JSON.stringify(serializeProject(state)));
    return { ok: true };
  } catch (error) {
    return { ok: false, error: /** @type {Error} */ (error) };
  }
}

/**
 * Loads and validates the saved project.
 * @returns {object|null}
 */
export function loadProject() {
  const raw = localStorage.getItem(STORAGE_KEYS.project);
  if (!raw) return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error('The saved project is corrupted and could not be read.');
  }
  return sanitizeProject(parsed);
}

/**
 * Exports the project as a `.json` file.
 * @param {import('../core/state.js').AppState} state
 */
export function exportProjectFile(state) {
  const project = serializeProject(state);
  const base = state.mediaName ? getBaseName(state.mediaName) : 'savar-lyrics-project';
  downloadTextFile(JSON.stringify(project, null, 2), base, 'json');
}

/**
 * Reads a project JSON file.
 * @param {File} file
 * @returns {Promise<object>}
 */
export async function importProjectFile(file) {
  if (!file) throw new Error('No project was selected.');
  if (file.size > 10 * 1024 * 1024) {
    throw new Error('The project file is too large (10 MB maximum).');
  }
  let parsed;
  try {
    parsed = JSON.parse(await file.text());
  } catch (error) {
    throw new Error('The file does not contain valid JSON.');
  }
  const project = sanitizeProject(parsed);
  if (!project) throw new Error('The file is not a valid SavarLyrics project.');
  return project;
}

/**
 * Creates a debounced autosave.
 * @param {import('../core/state.js').AppState} state
 * @param {{onError?: (error: Error) => void}} [options]
 * @returns {{schedule: () => void, flush: () => void, cancel: () => void}}
 */
export function createProjectAutosave(state, options = {}) {
  const save = () => {
    const result = saveProject(state);
    if (!result.ok) {
      options.onError?.(result.error || new Error('Could not save the project.'));
    }
  };
  const debounced = debounce(save, AUTOSAVE_DELAY_MS);
  return {
    schedule: debounced,
    flush: () => debounced.flush(),
    cancel: () => debounced.cancel(),
  };
}

/** Exports default settings for tests or reset. */
export { PROJECT_VERSION, DEFAULT_SETTINGS };
