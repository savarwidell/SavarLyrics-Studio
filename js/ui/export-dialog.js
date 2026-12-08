/**
 * Export dialog: tabs, validation, preview, and download.
 */

import { getBaseName } from '../config.js';
import { generateSubtitle, validateExport } from '../export/formats.js';
import { downloadTextFile, sanitizeFilename } from '../export/download.js';

const FORMAT_INFO = {
  srt: {
    label: 'SRT',
    extension: 'srt',
    note: 'Classic format compatible with most editors, including Filmora.',
  },
  vtt: {
    label: 'WebVTT',
    extension: 'vtt',
    note: 'WebVTT is the native web format; timestamps use a period.',
  },
  ass: {
    label: 'ASS',
    extension: 'ass',
    note: 'ASS preserves advanced styling; useful in compatible players and editors.',
  },
};

export class ExportDialog {
  /**
   * @param {{
   *   state: import('../core/state.js').AppState,
   *   modals: import('./modals.js').ModalManager,
   *   toast: import('./toasts.js').ToastManager
   * }} options
   */
  constructor({ state, modals, toast }) {
    this.state = state;
    this.modals = modals;
    this.toast = toast;
    this.format = 'srt';
    this._lastSuggested = '';

    this.tabButtons = Array.from(document.querySelectorAll('[data-export-format]'));
    this.filenameInput = /** @type {HTMLInputElement} */ (document.getElementById('exportFilename'));
    this.extensionEl = /** @type {HTMLElement} */ (document.getElementById('exportExtension'));
    this.validationEl = /** @type {HTMLElement} */ (document.getElementById('exportValidation'));
    this.previewEl = /** @type {HTMLElement} */ (document.getElementById('exportPreview'));
    this.cueCountEl = /** @type {HTMLElement} */ (document.getElementById('exportCueCount'));
    this.formatNoteEl = /** @type {HTMLElement} */ (document.getElementById('exportFormatNote'));
    this.downloadBtn = /** @type {HTMLButtonElement} */ (document.getElementById('downloadExportBtn'));
    this.downloadBothTracksBtn = /** @type {HTMLButtonElement} */ (document.getElementById('downloadBothTracksBtn'));
    this.styleOptions = /** @type {HTMLFieldSetElement} */ (document.getElementById('exportStyleOptions'));
    this.italicInput = /** @type {HTMLInputElement} */ (document.getElementById('exportItalic'));
    this.boldInput = /** @type {HTMLInputElement} */ (document.getElementById('exportBold'));
    this.selectedOnlyInput = /** @type {HTMLInputElement} */ (document.getElementById('exportSelectedOnly'));

    this._bindEvents();
    this.state.subscribe((detail) => {
      if (!this.isOpen) return;
      if (['lyrics', 'times', 'history', 'restore', 'track-cleared', 'selection'].includes(detail.reason)) {
        this.refresh();
      }
    });
    this._setFormat('srt', false);
  }

  /** @returns {boolean} */
  get isOpen() {
    return this.modals.currentId === 'exportModal';
  }

  /** Opens the dialog and refreshes its content. */
  open() {
    const suggested = getBaseName(this.state.mediaName) || 'savar-lyrics';
    this._lastSuggested = suggested;
    this.filenameInput.value = suggested;
    this.modals.open('exportModal');
    this.refresh();
    requestAnimationFrame(() => {
      this.filenameInput.focus({ preventScroll: true });
      this.filenameInput.select();
    });
  }

  /** @private */
  _bindEvents() {
    this.tabButtons.forEach((button) => {
      button.addEventListener('click', () => {
        this._setFormat(/** @type {any} */ (button.dataset.exportFormat));
      });
      button.addEventListener('keydown', (event) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const currentIndex = this.tabButtons.indexOf(button);
        let nextIndex = currentIndex;
        if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % this.tabButtons.length;
        if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + this.tabButtons.length) % this.tabButtons.length;
        if (event.key === 'Home') nextIndex = 0;
        if (event.key === 'End') nextIndex = this.tabButtons.length - 1;
        const next = this.tabButtons[nextIndex];
        next.focus({ preventScroll: true });
        this._setFormat(/** @type {any} */ (next.dataset.exportFormat));
      });
    });

    this.downloadBtn.addEventListener('click', () => this.download());
    this.downloadBothTracksBtn.addEventListener('click', () => this.downloadBothTracks());
    this.italicInput.addEventListener('change', () => this.refresh());
    this.boldInput.addEventListener('change', () => this.refresh());
    this.selectedOnlyInput.addEventListener('change', () => this.refresh());

    this.filenameInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        this.download();
      }
    });
  }

  /**
   * Changes the active format.
   * @param {'srt'|'vtt'|'ass'} format
   * @param {boolean} [refresh=true]
   * @private
   */
  _setFormat(format, refresh = true) {
    this.format = FORMAT_INFO[format] ? format : 'srt';
    this.tabButtons.forEach((button) => {
      const active = button.dataset.exportFormat === this.format;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', active ? 'true' : 'false');
      button.tabIndex = active ? 0 : -1;
    });
    const info = FORMAT_INFO[this.format];
    this.extensionEl.textContent = `.${info.extension}`;
    this.formatNoteEl.textContent = info.note;
    if (refresh) this.refresh();
  }

  /** Updates validation and preview. */
  refresh() {
    const selectedAvailable = this.state.selectedIndices.size > 0;
    this.selectedOnlyInput.disabled = !selectedAvailable;
    if (!selectedAvailable) this.selectedOnlyInput.checked = false;
    const lines = this._linesForExport(this.state.lines);
    const validation = validateExport(lines);
    this._renderValidation(validation);
    const info = FORMAT_INFO[this.format];
    const baseName = this.filenameInput.value.trim() || this._lastSuggested || 'savar-lyrics';
    const options = this._exportOptions(baseName);
    this.styleOptions.disabled = this.format !== 'srt';
    const content = generateSubtitle(this.format, lines, options);
    this.previewEl.textContent = content.trim()
      ? content
      : 'There are no synchronized cues to export yet.';
    this.cueCountEl.textContent = `${validation.cueCount} ${validation.cueCount === 1 ? 'cue' : 'cues'}`;
    this.extensionEl.textContent = `.${info.extension}`;
    this.downloadBtn.disabled = !validation.canExport;
    this.downloadBothTracksBtn.hidden = this.format !== 'srt'
      || !this.state.tracks[0]?.lines.some((line) => line.text.trim())
      || !this.state.tracks[1]?.lines.some((line) => line.text.trim());
  }

  /**
   * @param {{canExport: boolean, issues: Array<{severity: string, message: string}>}} validation
   * @private
   */
  _renderValidation(validation) {
    const fragment = document.createDocumentFragment();
    validation.issues.forEach((issue) => {
      const line = document.createElement('div');
      line.className = `validation-line is-${issue.severity}`;
      const message = document.createElement('span');
      message.textContent = issue.message;
      line.append(message);
      fragment.append(line);
    });
    this.validationEl.replaceChildren(fragment);
  }

  /** Downloads the file in the active format. */
  download() {
    const lines = this._linesForExport(this.state.lines);
    const validation = validateExport(lines);
    if (!validation.canExport) {
      this.toast.error('There are no timed lines to export.');
      return;
    }

    const info = FORMAT_INFO[this.format];
    const rawName = this.filenameInput.value.trim() || this._lastSuggested || 'savar-lyrics';
    const safeName = sanitizeFilename(rawName.replace(new RegExp(`\\.${info.extension}$`, 'i'), ''));
    const content = generateSubtitle(this.format, lines, this._exportOptions(safeName));
    downloadTextFile(content, safeName, /** @type {any} */ (this.format));
    this.toast.success(`${info.label} file generated: ${safeName}.${info.extension}`);
  }

  /** Downloads one SRT per populated lyric track using the shared timings. */
  downloadBothTracks() {
    const tracks = this.state.tracks.filter((track) => track.lines.some((line) => line.text.trim()));
    if (this.format !== 'srt' || tracks.length < 2) {
      this.toast.warning('Add lyrics to both tracks and select SRT to download both files.');
      return;
    }

    const selectedOnly = this.selectedOnlyInput.checked;
    const sourceLines = selectedOnly
      ? track => [...this.state.selectedIndices].sort((a, b) => a - b).map((index) => track.lines[index]).filter(Boolean)
      : track => track.lines;
    const primaryLines = sourceLines(this.state.tracks[0]);
    const validation = validateExport(primaryLines);
    if (!validation.canExport) {
      this.toast.error('There are no timed lines to export.');
      return;
    }
    const rawName = this.filenameInput.value.trim() || this._lastSuggested || 'savar-lyrics';
    const baseName = sanitizeFilename(rawName.replace(/\.srt$/i, ''));
    tracks.forEach((track, index) => {
      const suffix = index === 0 ? 'lyrics-1' : 'lyrics-2';
      const filename = `${baseName}-${suffix}`;
      const content = generateSubtitle('srt', sourceLines(track), {
        italic: this.italicInput.checked,
        bold: this.boldInput.checked,
      });
      downloadTextFile(content, filename, 'srt');
    });
    this.toast.success('SRT files generated for both lyric tracks.');
  }

  /** @private */
  _exportOptions(title) {
    return {
      title,
      italic: this.format === 'srt' && this.italicInput.checked,
      bold: this.format === 'srt' && this.boldInput.checked,
    };
  }

  /** @private */
  _linesForExport(lines) {
    if (!this.selectedOnlyInput.checked) return lines;
    return [...this.state.selectedIndices]
      .sort((a, b) => a - b)
      .map((index) => lines[index])
      .filter(Boolean);
  }
}
