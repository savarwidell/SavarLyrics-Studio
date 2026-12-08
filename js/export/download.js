/**
 * Text file download utilities.
 */

import { triggerBlobDownload } from '../utils/dom.js';

/**
 * Sanitizes a file name for Windows, macOS, and Linux.
 * @param {string} name
 * @param {string} [fallback='savar-lyrics']
 * @returns {string}
 */
export function sanitizeFilename(name, fallback = 'savar-lyrics') {
  const cleaned = String(name ?? '')
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^\.+|[. ]+$/g, '')
    .trim()
    .slice(0, 120);
  return cleaned || fallback;
}

/** MIME type by subtitle format. */
const MIME_BY_EXTENSION = {
  srt: 'application/x-subrip;charset=utf-8',
  vtt: 'text/vtt;charset=utf-8',
  ass: 'text/x-ssa;charset=utf-8',
  json: 'application/json;charset=utf-8',
  txt: 'text/plain;charset=utf-8',
};

/**
 * Downloads UTF-8 text as a file.
 * @param {string} content
 * @param {string} filename
 * @param {'srt'|'vtt'|'ass'|'json'|'txt'} [extension='txt']
 */
export function downloadTextFile(content, filename, extension = 'txt') {
  const safeName = sanitizeFilename(filename).replace(/\.[^.]+$/, '');
  const mime = MIME_BY_EXTENSION[extension] || MIME_BY_EXTENSION.txt;
  const blob = new Blob([content], { type: mime });
  triggerBlobDownload(blob, `${safeName}.${extension}`);
}
