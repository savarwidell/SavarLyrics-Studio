/**
 * Global shortcuts, key capture, and settings dialog controls.
 */

import {
  MODIFIER_KEY_CODES,
  formatBytes,
  formatKeyLabel,
} from '../config.js';
import { isEditableTarget } from '../utils/dom.js';
import { formatTimestamp } from '../utils/time.js';

export class Shortcuts {
  /**
   * @param {{
   *   state: import('../core/state.js').AppState,
   *   engine: import('../audio/engine.js').MediaEngine,
   *   recorder: import('../audio/recorder.js').Recorder,
   *   player: import('./player.js').PlayerController,
   *   theme: import('./theme.js').ThemeManager,
   *   preview: import('./preview.js').PreviewController,
   *   modals: import('./modals.js').ModalManager,
   *   toast: import('./toasts.js').ToastManager,
   *   onExportProject?: () => void,
   *   onImportProjectFile?: (file: File) => void,
   *   onDeleteSavedMedia?: () => void,
   *   onFontScaleChange?: (fontScale: number) => void,
   *   onPlayerPositionToggle?: () => void,
   *   onShowShortcuts?: () => void
   * }} options
   */
  constructor(options) {
    this.state = options.state;
    this.engine = options.engine;
    this.recorder = options.recorder;
    this.player = options.player;
    this.theme = options.theme;
    this.preview = options.preview;
    this.modals = options.modals;
    this.toast = options.toast;
    this.onExportProject = options.onExportProject || (() => {});
    this.onImportProjectFile = options.onImportProjectFile || (() => {});
    this.onDeleteSavedMedia = options.onDeleteSavedMedia || (() => {});
    this.isCaptureActive = options.isCaptureActive || (() => false);
    this.onFontScaleChange = options.onFontScaleChange || (() => {});
    this.onPlayerPositionToggle = options.onPlayerPositionToggle || (() => {});
    this.onShowShortcuts = options.onShowShortcuts || (() => {});

    this.capturingMode = null;
    this._holdKeyCode = null;

    this.keyButtons = {
      hold: /** @type {HTMLElement} */ (document.getElementById('keyHoldBtn')),
      toggle: /** @type {HTMLElement} */ (document.getElementById('keyToggleBtn')),
    };
    this.shortcutKeyLabels = {
      hold: /** @type {HTMLElement} */ (document.getElementById('shortcutHoldKey')),
      toggle: /** @type {HTMLElement} */ (document.getElementById('shortcutToggleKey')),
    };
    this.mediaStorageInfo = /** @type {HTMLElement} */ (document.getElementById('mediaStorageInfo'));
    this.deleteSavedMediaBtn = /** @type {HTMLButtonElement} */ (document.getElementById('deleteSavedMediaBtn'));
    this.exportProjectBtn = /** @type {HTMLButtonElement} */ (document.getElementById('exportProjectBtn'));
    this.importProjectBtn = /** @type {HTMLButtonElement} */ (document.getElementById('importProjectBtn'));
    this.projectFileInput = /** @type {HTMLInputElement} */ (document.getElementById('projectFileInput'));

    this._bindEvents();
    this.state.subscribe((detail) => {
      if (detail.reason === 'settings' || detail.reason === 'restore') {
        this._renderKeys();
      }
      if (detail.reason === 'recording' && detail.index === -1) {
        this._holdKeyCode = null;
      }
    });
    this._renderKeys();
  }

  /** @private */
  _bindEvents() {
    window.addEventListener('keydown', (event) => this._handleKeyDown(event), true);
    window.addEventListener('keyup', (event) => this._handleKeyUp(event), true);
    window.addEventListener('blur', () => this._handleWindowBlur());

    Object.entries(this.keyButtons).forEach(([mode, button]) => {
      button.addEventListener('click', () => {
        if (this.capturingMode === mode) {
          this.cancelCapture();
          return;
        }
        this._startCapture(/** @type {'hold'|'toggle'} */ (mode));
      });
    });

    this.exportProjectBtn.addEventListener('click', () => this.onExportProject());
    this.importProjectBtn.addEventListener('click', () => this.projectFileInput.click());
    this.projectFileInput.addEventListener('change', () => {
      const file = this.projectFileInput.files?.[0];
      this.projectFileInput.value = '';
      if (file) this.onImportProjectFile(file);
    });
    this.deleteSavedMediaBtn.addEventListener('click', () => this.onDeleteSavedMedia());
  }

  /**
   * Handles all global key presses.
   * @param {KeyboardEvent} event
   * @private
   */
  _handleKeyDown(event) {
    if (document.body.classList.contains('tutorial-open')) return;
    const isCtrl = event.ctrlKey || event.metaKey;
    if (isCtrl && (event.code === 'Digit0' || event.code === 'Numpad0')) {
      event.preventDefault();
      this.onFontScaleChange(100);
      return;
    }

    // Key capture has absolute priority, including inside a modal.
    if (this.capturingMode) {
      this._captureKey(event);
      return;
    }

    if (this.isCaptureActive()) {
      const activeMode = this.state.settings.mode;
      const recordKey = this.state.settings.recordKeys[activeMode];
      if (event.code === recordKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        if (activeMode === 'hold') {
          this._holdKeyCode = this.recorder.start('hold') ? event.code : null;
        } else {
          this.recorder.toggle('toggle');
        }
        return;
      }
    }

    if (isEditableTarget(event.target)) return;

    // Preview: minimal controls and no recording.
    if (this.preview.isOpen) {
      if (event.code === 'Escape') {
        event.preventDefault();
        this.preview.close();
        return;
      }
      if (event.code === 'Space' || event.code === 'KeyK') {
        event.preventDefault();
        this.player.togglePlayback();
        return;
      }
      return;
    }

    // When a modal is open, only the modal handles Escape and Tab.
    if (this.modals.isOpen) return;

    if (event.key === '?' || (event.code === 'Slash' && event.shiftKey)) {
      event.preventDefault();
      this.onShowShortcuts();
      return;
    }

    if (!this.recorder.active && event.code === 'KeyC' && !isCtrl && !event.altKey && !event.metaKey && !event.shiftKey) {
      if (!this.engine.hasMedia) return;
      event.preventDefault();
      if (event.repeat) return;
      this._cutActiveBlock();
      return;
    }

    if (this.recorder.active) {
      if (event.code === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.recorder.cancel(true);
        this._holdKeyCode = null;
        return;
      }
      const mode = this.recorder.mode || this.state.settings.mode;
      const activeKey = this.state.settings.recordKeys[mode];
      if (event.code === activeKey) {
        event.preventDefault();
        if (mode === 'hold' && !event.repeat && !this._holdKeyCode) {
          this._holdKeyCode = event.code;
        } else if (mode === 'toggle' && !event.repeat) {
          this.recorder.toggle('toggle');
          this._holdKeyCode = null;
        }
      }
      return;
    }

    const { settings } = this.state;
    const activeMode = settings.mode;
    const recordKey = settings.recordKeys[activeMode];

    if (this.isCaptureActive() && event.code === recordKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault();
      if (event.repeat) return;
      if (activeMode === 'hold') {
        const started = this.recorder.start('hold');
        this._holdKeyCode = started ? event.code : null;
      } else {
        this.recorder.toggle('toggle');
      }
      return;
    }

    if (isCtrl && (event.code === 'Equal' || event.code === 'NumpadAdd' || event.code === 'Minus' || event.code === 'NumpadSubtract')) {
      event.preventDefault();
      const delta = event.code === 'Minus' || event.code === 'NumpadSubtract' ? -0.05 : 0.05;
      this.onFontScaleChange((this.state.settings.fontScale + delta) * 100);
      return;
    }
    if (isCtrl && event.code === 'KeyP') {
      event.preventDefault();
      this.onPlayerPositionToggle();
      return;
    }
    if (isCtrl && event.code === 'KeyD') {
      event.preventDefault();
      const duplicated = this.state.duplicateSelectedSegments();
      if (duplicated) this.toast.success(`Duplicated ${duplicated} selected ${duplicated === 1 ? 'block' : 'blocks'}. Press Ctrl+Z to undo.`);
      else this.toast.info('Select one or more timed blocks to duplicate.');
      return;
    }
    if (isCtrl && (event.code === 'ArrowLeft' || event.code === 'ArrowRight')) {
      if (this.state.selectedIndices.size === 0) return;
      event.preventDefault();
      const delta = event.code === 'ArrowLeft' ? -10 : 10;
      if (!this.state.nudgeSelectedSegments(delta)) this.toast.info('The selected blocks could not be nudged further.');
      return;
    }
    if (isCtrl && event.code === 'KeyZ') {
      event.preventDefault();
      if (event.shiftKey) this._redo();
      else this._undo();
      return;
    }
    if (isCtrl && event.code === 'KeyY') {
      event.preventDefault();
      this._redo();
      return;
    }

    if (isCtrl && event.altKey && event.code === 'KeyT') {
      event.preventDefault();
      this.theme.toggle();
      return;
    }

    if (event.code === 'KeyK') {
      event.preventDefault();
      this.player.togglePlayback();
      return;
    }

    if (event.code === 'KeyL') {
      event.preventDefault();
      this.player.stopPlayback();
      return;
    }

    if (event.code === 'ArrowDown' || event.code === 'Enter') {
      if (this.state.lines.length === 0) return;
      event.preventDefault();
      this.state.selectNext();
      return;
    }

    if (event.code === 'ArrowUp') {
      if (this.state.lines.length === 0) return;
      event.preventDefault();
      this.state.selectPrevious();
      return;
    }

    if (event.code === 'ArrowLeft' || event.code === 'ArrowRight') {
      if (!this.engine.hasMedia) return;
      event.preventDefault();
      const direction = event.code === 'ArrowLeft' ? -1 : 1;
      this.engine.seekBy(direction * (event.shiftKey ? 0.5 : 2));
      return;
    }

    if (event.code === 'Delete') {
      if (this.state.selectedIndices.size === 0) return;
      event.preventDefault();
      if (this.state.selectedIndices.size > 1) {
        const deleted = this.state.deleteSelectedTimes();
        if (deleted) this.toast.info(`Deleted timings for ${deleted} selected blocks. Press Ctrl+Z to undo.`);
        else this.toast.info('The selected blocks have no timings.');
        return;
      }
      if (this.state.selectedIndices.size === 1 && this.state.deleteSelectedTimes()) {
        this.toast.info('Timing deleted. Press Ctrl+Z to undo.');
      } else if (this.state.deleteTimes(this.state.selectedIndex)) {
        this.toast.info('Timing deleted. Press Ctrl+Z to undo.');
      } else {
        this.toast.info('The selected line has no timings.');
      }
    }
  }

  /**
   * Key release handler for Hold mode.
   * @param {KeyboardEvent} event
   * @private
   */
  _handleKeyUp(event) {
    if (this.capturingMode) return;
    if (!this.recorder.active || this.recorder.mode !== 'hold') return;
    if (!this._holdKeyCode || event.code !== this._holdKeyCode) return;
    event.preventDefault();
    this.recorder.finish();
    this._holdKeyCode = null;
  }

  /** @private */
  _handleWindowBlur() {
    if (this.recorder.active && this.recorder.mode === 'hold') {
      this.recorder.finish();
      this._holdKeyCode = null;
    }
  }

  /** @private */
  _cutActiveBlock() {
    const cutAtMs = Math.round(this.engine.currentTime * 1000);
    const result = this.state.cutSegmentAt(cutAtMs);
    if (!result.ok) {
      const messages = {
        'no-active-block': 'Move the playhead inside a timed block before pressing C.',
        'too-close-to-start': 'The playhead is too close to the block start to cut.',
        'too-close-to-end': 'The playhead is too close to the block end to cut.',
        'recording': 'Finish recording before cutting a block.',
      };
      this.toast.info(messages[result.reason] || 'The active block could not be cut.');
      return;
    }
    const adjusted = result.adjustedCount
      ? ` ${result.adjustedCount} overlapping ${result.adjustedCount === 1 ? 'line was' : 'lines were'} adjusted.`
      : '';
    this.toast.success(`Block cut at ${formatTimestamp(result.cutAt)}. Gap created.${adjusted}`);
  }

  /** @private */
  _undo() {
    if (this.state.undo()) this.toast.info('Change undone.');
    else this.toast.info('There are no changes to undo.');
  }

  /** @private */
  _redo() {
    if (this.state.redo()) this.toast.info('Change redone.');
    else this.toast.info('There are no changes to redo.');
  }

  /**
   * Starts capturing a new key.
   * @param {'hold'|'toggle'} mode
   * @private
   */
  _startCapture(mode) {
    this.cancelCapture(false);
    this.capturingMode = mode;
    const button = this.keyButtons[mode];
    button.classList.add('is-capturing');
    button.querySelector('kbd').textContent = '…';
    button.querySelector('span').textContent = 'Press a key…';
    this.toast.info(
      `Press a key for ${mode === 'hold' ? 'Hold' : 'Toggle'} mode. Escape cancels.`,
    );
  }

  /** Cancels key capture and restores the interface. */
  cancelCapture(notify = true) {
    if (!this.capturingMode) return;
    const mode = this.capturingMode;
    this.capturingMode = null;
    this._restoreCaptureButton(mode);
    if (notify) this.toast.info('Key capture cancelled.');
  }

  /** @private */
  _restoreCaptureButton(mode) {
    const button = this.keyButtons[mode];
    button.classList.remove('is-capturing');
    button.querySelector('kbd').textContent = formatKeyLabel(this.state.settings.recordKeys[mode]);
    button.querySelector('span').textContent = 'Change';
  }

  /**
   * Processes the captured key.
   * @param {KeyboardEvent} event
   * @private
   */
  _captureKey(event) {
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;

    if (event.code === 'Escape') {
      this.cancelCapture();
      return;
    }
    if (MODIFIER_KEY_CODES.has(event.code)) {
      this.toast.warning('Press a regular key, not a modifier.');
      return;
    }
    if (!event.code) {
      this.toast.warning('Could not identify that key.');
      return;
    }

    const mode = this.capturingMode;
    const result = this.state.setRecordKey(mode, event.code);
    if (!result.ok) {
      this.toast.error(result.error || 'Could not assign that key.');
      return;
    }

    this.capturingMode = null;
    this._restoreCaptureButton(mode);
    this._renderKeys();
    this.toast.success(
      `Key ${formatKeyLabel(event.code)} assigned to ${mode === 'hold' ? 'Hold' : 'Toggle'} mode.`,
    );
  }

  /**
   * Refreshes all key labels.
   * @private
   */
  _renderKeys() {
    const { recordKeys } = this.state.settings;
    ['hold', 'toggle'].forEach((mode) => {
      if (this.capturingMode !== mode) {
        this.keyButtons[mode].querySelector('kbd').textContent = formatKeyLabel(recordKeys[mode]);
        const label = this.keyButtons[mode].querySelector('span');
        if (label) label.textContent = 'Change';
      }
      this.shortcutKeyLabels[mode].textContent = formatKeyLabel(recordKeys[mode]);
    });
  }

  /**
   * Updates information about media stored in IndexedDB.
   * @param {{name: string, size: number, savedAt: number}|null} info
   * @param {string} [errorMessage]
   */
  setMediaStorageInfo(info, errorMessage = '') {
    if (errorMessage) {
      this.mediaStorageInfo.textContent = errorMessage;
      this.deleteSavedMediaBtn.disabled = true;
      return;
    }
    if (!info) {
      this.mediaStorageInfo.textContent = 'No media is stored for automatic restoration.';
      this.deleteSavedMediaBtn.disabled = true;
      return;
    }
    const date = info.savedAt ? new Date(info.savedAt).toLocaleString('en-US') : '';
    this.mediaStorageInfo.textContent = `${info.name} · ${formatBytes(info.size)}${date ? ` · ${date}` : ''}`;
    this.deleteSavedMediaBtn.disabled = false;
  }

  /**
   * Indicates whether key capture is in progress.
   * @returns {boolean}
   */
  get isCapturing() {
    return Boolean(this.capturingMode);
  }
}
