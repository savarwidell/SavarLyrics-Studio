/**
 * Global configuration and SavarLyrics Studio constants.
 */

export const APP_NAME = 'SavarLyrics Studio';

/** Local storage keys. */
export const STORAGE_KEYS = {
  project: 'SavarLyrics.project.v1',
  theme: 'SavarLyrics.theme.v1',
  mediaDb: 'SavarLyricsMedia',
};

/** Validation and storage limits. */
export const MIN_SEGMENT_MS = 100;
export const MIN_EXPORT_DURATION_MS = 50;
export const MAX_MEDIA_BYTES = 200 * 1024 * 1024;
export const HISTORY_LIMIT = 120;
export const AUTOSAVE_DELAY_MS = 450;
export const MAX_RECENT_MEDIA_NAME_LENGTH = 140;

/** Default settings. */
export const DEFAULT_SETTINGS = Object.freeze({
  theme: 'dark',
  mode: 'hold',
  autoAdvance: true,
  speed: 1,
  volume: 0.9,
  fontScale: 1,
  playerAtTop: true,
  globalOffsetMs: 0,
  recordKeys: Object.freeze({
    hold: 'Space',
    toggle: 'KeyT',
  }),
});

/** Playback speeds supported by the player. */
export const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5];

/** Color palette for segment lane blocks. */
export const SEGMENT_COLORS = [
  '#007acc',
  '#4ec9b0',
  '#c586c0',
  '#dcdcaa',
  '#ce9178',
  '#569cd6',
  '#b5cea8',
  '#d7ba7d',
  '#9cdcfe',
  '#f48771',
];

/** Accepted audio/video extensions when the browser does not provide a MIME type. */
const MEDIA_EXTENSION_REGEX = /\.(mp3|wav|wave|ogg|oga|m4a|aac|flac|opus|weba|mp4|m4v|webm|mov|ogv|mkv)$/i;
const AUDIO_EXTENSION_REGEX = /\.(mp3|wav|wave|ogg|oga|m4a|aac|flac|opus|weba)$/i;
const VIDEO_EXTENSION_REGEX = /\.(mp4|m4v|webm|mov|ogv|mkv)$/i;

/**
 * Returns cloned default settings to avoid shared mutations.
 * @returns {typeof DEFAULT_SETTINGS}
 */
export function createDefaultSettings() {
  return {
    ...DEFAULT_SETTINGS,
    recordKeys: { ...DEFAULT_SETTINGS.recordKeys },
  };
}

/**
 * Checks whether a file can be opened as media.
 * @param {File|Blob} file
 * @returns {boolean}
 */
export function isSupportedMediaFile(file) {
  if (!file) return false;
  const type = file.type || '';
  if (type.startsWith('audio/') || type.startsWith('video/')) return true;
  return MEDIA_EXTENSION_REGEX.test(file.name || '');
}

/**
 * Determines whether the file is audio or video.
 * @param {File} file
 * @returns {'audio'|'video'}
 */
export function getMediaKind(file) {
  if (!file) return 'audio';
  const type = file.type || '';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('audio/')) return 'audio';
  return VIDEO_EXTENSION_REGEX.test(file.name || '') ? 'video' : 'audio';
}

/**
 * Checks whether the file appears to be audio (to attempt waveform decoding).
 * @param {File} file
 * @returns {boolean}
 */
export function looksLikeAudioFile(file) {
  if (!file) return false;
  if ((file.type || '').startsWith('audio/')) return true;
  if ((file.type || '').startsWith('video/')) return false;
  return AUDIO_EXTENSION_REGEX.test(file.name || '');
}

/**
 * File name without its extension.
 * @param {string} fileName
 * @returns {string}
 */
export function getBaseName(fileName) {
  if (!fileName) return '';
  return fileName.replace(/\.[^.]+$/, '');
}

/**
 * Formats bytes in a human-readable form.
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** exponent;
  return `${value.toFixed(value >= 100 || exponent === 0 ? 0 : 1)} ${units[exponent]}`;
}

/** Human-readable labels for physical key codes. */
const KEY_CODE_LABELS = {
  Space: 'Space',
  Enter: 'Enter',
  NumpadEnter: 'Enter',
  Escape: 'Esc',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Home: 'Home',
  End: 'End',
  PageUp: 'Page Up',
  PageDown: 'Page Down',
  ShiftLeft: 'Shift',
  ShiftRight: 'Shift',
  ControlLeft: 'Ctrl',
  ControlRight: 'Ctrl',
  AltLeft: 'Alt',
  AltRight: 'Alt',
  MetaLeft: 'Meta',
  MetaRight: 'Meta',
  CapsLock: 'Caps Lock',
  Semicolon: ';',
  Equal: '=',
  Comma: ',',
  Minus: '-',
  Period: '.',
  Slash: '/',
  Backquote: '`',
  BracketLeft: '[',
  Backslash: '\\',
  BracketRight: ']',
  Quote: "'",
};

/**
 * Converts an `event.code` to a human-readable label.
 * @param {string} code
 * @returns {string}
 */
export function formatKeyLabel(code) {
  if (!code) return '—';
  if (KEY_CODE_LABELS[code]) return KEY_CODE_LABELS[code];
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Numpad[0-9]$/.test(code)) return `Num ${code.slice(6)}`;
  if (/^F([1-9]|1[0-2])$/.test(code)) return code;
  return code;
}

/** Modifier key codes that are not accepted as recording keys. */
export const MODIFIER_KEY_CODES = new Set([
  'ShiftLeft',
  'ShiftRight',
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
  'CapsLock',
  'ContextMenu',
]);
