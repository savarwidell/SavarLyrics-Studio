/**
 * SavarLyrics Studio entry point.
 * Initializes modules, wires the interface, and restores the saved session.
 */

import {
  APP_NAME,
  MAX_MEDIA_BYTES,
  formatBytes,
  isSupportedMediaFile,
} from './config.js';
import { AppState } from './core/state.js';
import { MediaEngine } from './audio/engine.js';
import { Waveform } from './audio/waveform.js';
import { Recorder } from './audio/recorder.js';
import { LyricsView } from './lyrics/view.js';
import { parseLrcLyrics, parseMediaFilename, searchLrclib } from './lyrics/lrclib.js';
import { fetchUnisonLyrics, parseUnisonLyrics, searchUnison } from './lyrics/unison.js';
import { detectSubtitleFormat, parseSubtitleText } from './lyrics/subtitles.js';
import { sanitizeHttpUrl } from './lyrics/attribution.js';
import { toggleFormattingTag } from './utils/formatted-text.js';
import { PlayerController } from './ui/player.js';
import { PreviewController } from './ui/preview.js';
import { ExportDialog } from './ui/export-dialog.js';
import { ThemeManager } from './ui/theme.js';
import { ToastManager } from './ui/toasts.js';
import { ModalManager } from './ui/modals.js';
import { Shortcuts } from './ui/shortcuts.js';
import { TutorialController } from './ui/tutorial.js';
import {
  deleteSavedMedia,
  getSavedMedia,
  getSavedMediaInfo,
  saveMediaFile,
} from './storage/media-db.js';
import {
  createProjectAutosave,
  exportProjectFile,
  importProjectFile,
  loadProject,
  saveProject,
} from './storage/project.js';

/* ------------------------------------------------------------------ */
/* Initial state and theme                                             */
/* ------------------------------------------------------------------ */

const state = new AppState();
const toast = new ToastManager(/** @type {HTMLElement} */ (document.getElementById('toastStack')));

let lastGlobalError = '';
let lastGlobalErrorAt = 0;
const reportGlobalError = (message, error) => {
  const description = String(message || 'An unexpected application error occurred.');
  const now = Date.now();
  if (description === lastGlobalError && now - lastGlobalErrorAt < 3000) return;
  lastGlobalError = description;
  lastGlobalErrorAt = now;
  console.error('Unhandled application error:', error || description);
  try {
    toast.error(description);
  } catch (toastError) {
    console.error('Could not display the application error notification:', toastError);
  }
};

window.onerror = (message, _source, _line, _column, error) => {
  reportGlobalError(message || 'An unexpected application error occurred.', error);
  return true;
};
window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason;
  reportGlobalError(reason instanceof Error ? reason.message : String(reason || 'An asynchronous operation failed.'), reason);
  event.preventDefault();
});

/** @type {Waveform|null} */
let waveform = null;

const theme = new ThemeManager({
  button: /** @type {HTMLButtonElement} */ (document.getElementById('themeToggle')),
  onChange: (nextTheme) => {
    if (state.settings.theme !== nextTheme) {
      state.updateSettings({ theme: nextTheme });
    }
    waveform?.refreshTheme();
  },
});
theme.init();
state.settings.theme = theme.current;

/** @type {object|null} */
let savedProject = null;
try {
  savedProject = loadProject();
} catch (error) {
  toast.error(error instanceof Error ? error.message : 'Could not restore the saved project.');
}

let playerPositionMigrationPending = false;
const playerPositionMigrationKey = 'SavarLyrics.playerPositionDefault.v1';
try {
  if (localStorage.getItem(playerPositionMigrationKey) !== 'applied') {
    if (savedProject) {
      savedProject.settings = { ...savedProject.settings, playerAtTop: true };
      playerPositionMigrationPending = true;
    } else {
      localStorage.setItem(playerPositionMigrationKey, 'applied');
    }
  }
} catch (error) {
  toast.warning('The default player position could not be saved in this browser.');
}

let importedProjectTheme = null;
if (savedProject) {
  importedProjectTheme = savedProject.settings.theme;
  state.restoreProject(savedProject);
  if (playerPositionMigrationPending) {
    const result = saveProject(state);
    if (result.ok) {
      try {
        localStorage.setItem(playerPositionMigrationKey, 'applied');
      } catch (error) {
        toast.warning('The default player position migration could not be saved.');
      }
    } else {
      toast.warning('The default player position could not be saved to the project.');
    }
  }
  if (importedProjectTheme) {
    theme.apply(importedProjectTheme, { persist: true, notify: false });
  }
}

/* ------------------------------------------------------------------ */
/* Main components                                                     */
/* ------------------------------------------------------------------ */

const engine = new MediaEngine(/** @type {HTMLVideoElement} */ (document.getElementById('mediaElement')));

/** @type {Recorder} */
let recorder;

waveform = new Waveform({
  waveCanvas: /** @type {HTMLCanvasElement} */ (document.getElementById('waveformCanvas')),
  segmentCanvas: /** @type {HTMLCanvasElement} */ (document.getElementById('segmentCanvas')),
  messageEl: /** @type {HTMLElement} */ (document.getElementById('waveformMessage')),
  mediaElement: /** @type {HTMLVideoElement} */ (document.getElementById('mediaElement')),
  getDuration: () => engine.duration,
  getSegments: () => state.lines,
  getSelectedIndex: () => state.selectedIndex,
  getSelectedIndices: () => [...state.selectedIndices],
  onSegmentSelection: (indices, anchorIndex) => state.setTimelineSelection(indices, anchorIndex),
  onSegmentEdit: (index, startMs, endMs) => {
    state.select(index);
    state.setSegmentTimes(index, startMs, endMs);
  },
  onSegmentsEdit: (updates) => {
    if (!state.setSegmentsTimes(updates)) toast.warning('The selected timeline blocks could not be updated.');
  },
  onSeek: (seconds) => {
    if (recorder?.active) {
      toast.warning('Seeking is unavailable while recording. Finish or cancel the recording first.');
      return;
    }
    engine.seekTo(seconds);
  },
  onStatus: (message) => {
    const statusEl = document.getElementById('waveformStatus');
    if (statusEl) statusEl.textContent = message;
  },
});

recorder = new Recorder({ state, engine, toast });

const player = new PlayerController({
  state,
  engine,
  waveform,
  recorder,
  toast,
  onMediaLoaded: (file, options) => {
    handleMediaLoaded(file, options);
  },
  onMissingMedia: () => showMissingMediaPrompt(),
});

const lyricsView = new LyricsView({
  state,
  engine,
  toast,
  listEl: /** @type {HTMLElement} */ (document.getElementById('lyricsList')),
  emptyEl: /** @type {HTMLElement} */ (document.getElementById('emptyLyrics')),
  lyricsStatsEl: /** @type {HTMLElement} */ (document.getElementById('lyricsStats')),
  syncStatsEl: /** @type {HTMLElement} */ (document.getElementById('syncStats')),
  validationEl: /** @type {HTMLElement} */ (document.getElementById('validationSummary')),
});

/** @type {Shortcuts} */
let shortcuts;

const modals = new ModalManager({
  onClose: (id) => {
    if (id === 'shortcutsModal') shortcuts?.cancelCapture(false);
    if (id === 'lrclibSearchModal') {
      lrclibRequestToken += 1;
      lrclibAbortController?.abort();
      lrclibAbortController = null;
    }
    if (id === 'lrclibResultsModal') {
      lrclibUnisonAbortController?.abort();
      lrclibUnisonAbortController = null;
      resetLrclibResults();
    }
    if (id === 'importLyricsModal') {
      resetImportLyricsForm();
    }
  },
});

const preview = new PreviewController({
  state,
  engine,
  player,
  recorder,
  isCaptureActive: () => captureActive,
  modals,
  toast,
  onMissingMedia: () => showMissingMediaPrompt(),
});

const exportDialog = new ExportDialog({ state, modals, toast });
const tutorial = new TutorialController();

shortcuts = new Shortcuts({
  state,
  engine,
  recorder,
  player,
  theme,
  isCaptureActive: () => captureActive,
  onFontScaleChange: (fontScale) => setFontScale(fontScale),
  onPlayerPositionToggle: () => togglePlayerPosition(),
  onShowShortcuts: () => openKeyboardShortcuts(),
  preview,
  modals,
  toast,
  onExportProject: () => {
    try {
      exportProjectFile(state);
      toast.success('Project exported as a JSON file.');
    } catch (error) {
      toast.error('Could not export the project.');
    }
  },
  onImportProjectFile: (file) => {
    handleImportProject(file);
  },
  onDeleteSavedMedia: () => {
    handleDeleteSavedMedia();
  },
});

/* ------------------------------------------------------------------ */
/* Interface elements                                                  */
/* ------------------------------------------------------------------ */

const lyricsInput = /** @type {HTMLTextAreaElement} */ (document.getElementById('lyricsInput'));
const charCount = /** @type {HTMLElement} */ (document.getElementById('charCount'));
const generateBtn = /** @type {HTMLButtonElement} */ (document.getElementById('generateLyricsBtn'));
const clearTimesBtn = /** @type {HTMLButtonElement} */ (document.getElementById('clearTimesBtn'));
const openMediaBtn = /** @type {HTMLButtonElement} */ (document.getElementById('openMediaBtn'));
const mediaFileInput = /** @type {HTMLInputElement} */ (document.getElementById('mediaFileInput'));
const exportBtn = /** @type {HTMLButtonElement} */ (document.getElementById('exportBtn'));
const previewBtn = /** @type {HTMLButtonElement} */ (document.getElementById('previewBtn'));
const keyboardShortcutsBtn = /** @type {HTMLButtonElement} */ (document.getElementById('keyboardShortcutsBtn'));
const shortcutsBtn = /** @type {HTMLButtonElement} */ (document.getElementById('shortcutsBtn'));
const restartTutorialBtn = /** @type {HTMLButtonElement} */ (document.getElementById('restartTutorialBtn'));
const helpBtn = /** @type {HTMLButtonElement} */ (document.getElementById('helpBtn'));
const themeToggle = /** @type {HTMLButtonElement} */ (document.getElementById('themeToggle'));
const generateComplete = /** @type {HTMLElement} */ (document.getElementById('generateComplete'));
const startRecordingBtn = /** @type {HTMLButtonElement} */ (document.getElementById('startRecordingBtn'));
const stopRecordingBtn = /** @type {HTMLButtonElement} */ (document.getElementById('stopRecordingBtn'));
const appShell = /** @type {HTMLElement} */ (document.getElementById('appShell'));
const fontScaleRange = /** @type {HTMLInputElement} */ (document.getElementById('fontScaleRange'));
const fontScaleValue = /** @type {HTMLElement} */ (document.getElementById('fontScaleValue'));
const resetFontScaleBtn = /** @type {HTMLButtonElement} */ (document.getElementById('resetFontScaleBtn'));
const togglePlayerPositionBtn = /** @type {HTMLButtonElement} */ (document.getElementById('togglePlayerPositionBtn'));
const trackTabs = Array.from(document.querySelectorAll('[data-track-index]'));
const clearTrack2Btn = /** @type {HTMLButtonElement} */ (document.getElementById('clearTrack2Btn'));
const autoSyncBtn = /** @type {HTMLButtonElement} */ (document.getElementById('autoSyncBtn'));
const autoSyncSpinner = /** @type {HTMLElement} */ (autoSyncBtn.querySelector('.button-spinner'));
const importLyricsBtn = /** @type {HTMLButtonElement} */ (document.getElementById('importLyricsBtn'));
const importLyricsForm = /** @type {HTMLFormElement} */ (document.getElementById('importLyricsForm'));
const importLyricsText = /** @type {HTMLTextAreaElement} */ (document.getElementById('importLyricsText'));
const importLyricsFileInput = /** @type {HTMLInputElement} */ (document.getElementById('importLyricsFile'));
const importLyricsFileName = /** @type {HTMLElement} */ (document.getElementById('importLyricsFileName'));
const importLyricsStatus = /** @type {HTMLElement} */ (document.getElementById('importLyricsStatus'));
const importLyricsSubmitBtn = /** @type {HTMLButtonElement} */ (document.getElementById('importLyricsSubmitBtn'));
const importLyricsSpinner = /** @type {HTMLElement} */ (importLyricsSubmitBtn.querySelector('.button-spinner'));
const lrclibSearchTitle = /** @type {HTMLElement} */ (document.getElementById('lrclibSearchTitle'));
const lrclibSearchSubtitle = /** @type {HTMLElement} */ (document.getElementById('lrclibSearchSubtitle'));
const lyricsProviderHint = /** @type {HTMLElement} */ (document.getElementById('lyricsProviderHint'));
const lrclibLocalDuration = /** @type {HTMLElement} */ (document.getElementById('lrclibLocalDuration'));
const lrclibLocalDurationText = /** @type {HTMLElement} */ (document.getElementById('lrclibLocalDurationText'));
const lyricsProviderButtons = Array.from(document.querySelectorAll('[data-lyrics-provider]'));
const lrclibStatus = /** @type {HTMLElement} */ (document.getElementById('lrclibStatus'));
const lrclibSearchBtn = /** @type {HTMLButtonElement} */ (document.getElementById('lrclibSearchBtn'));
const lrclibSearchSpinner = /** @type {HTMLElement} */ (lrclibSearchBtn.querySelector('.button-spinner'));
const lrclibModal = /** @type {HTMLFormElement} */ (document.getElementById('lrclibSearchForm'));
const lrclibSongInput = /** @type {HTMLInputElement} */ (document.getElementById('lrclibSongName'));
const lrclibArtistInput = /** @type {HTMLInputElement} */ (document.getElementById('lrclibArtistName'));
const lrclibBanner = /** @type {HTMLElement} */ (document.getElementById('lrclibBanner'));
const lrclibBannerText = /** @type {HTMLElement} */ (document.getElementById('lrclibBannerText'));
const lrclibUseLyricsBtn = /** @type {HTMLButtonElement} */ (document.getElementById('lrclibUseLyricsBtn'));
const lrclibIgnoreBtn = /** @type {HTMLButtonElement} */ (document.getElementById('lrclibIgnoreBtn'));
const lrclibResultsBody = /** @type {HTMLElement} */ (document.getElementById('lrclibResultsBody'));
const lrclibFeaturedResults = /** @type {HTMLElement} */ (document.getElementById('lrclibFeaturedResults'));
const lrclibResultsDivider = /** @type {HTMLElement} */ (document.getElementById('lrclibResultsDivider'));
const lrclibResultsList = /** @type {HTMLElement} */ (document.getElementById('lrclibResultsList'));
const lrclibResultsSummary = /** @type {HTMLElement} */ (document.getElementById('lrclibResultsSummary'));
const lrclibResultsTitle = /** @type {HTMLElement} */ (document.getElementById('lrclibResultsTitle'));
const lrclibResultsAttribution = /** @type {HTMLElement} */ (document.getElementById('lrclibResultsAttribution'));
const lyricsAttribution = /** @type {HTMLElement} */ (document.getElementById('lyricsAttribution'));
const globalOffsetInput = /** @type {HTMLInputElement} */ (document.getElementById('globalOffsetInput'));
const globalOffsetMinus = /** @type {HTMLButtonElement} */ (document.getElementById('globalOffsetMinus'));
const globalOffsetPlus = /** @type {HTMLButtonElement} */ (document.getElementById('globalOffsetPlus'));
const splitLineBtn = /** @type {HTMLButtonElement} */ (document.getElementById('splitLineBtn'));
const mergeLineBtn = /** @type {HTMLButtonElement} */ (document.getElementById('mergeLineBtn'));
const boldLineBtn = /** @type {HTMLButtonElement} */ (document.getElementById('boldLineBtn'));
const italicLineBtn = /** @type {HTMLButtonElement} */ (document.getElementById('italicLineBtn'));
const missingMediaMessage = /** @type {HTMLElement} */ (document.getElementById('missingMediaMessage'));
const missingMediaOpenBtn = /** @type {HTMLButtonElement} */ (document.getElementById('missingMediaOpenBtn'));
let captureActive = false;
let autoSyncActive = false;
const generatedText = ['', ''];
let lrclibRequestToken = 0;
let lrclibAbortController = null;
let pendingLrclibImport = null;
/** @type {Array<object>} */
let lrclibResults = [];
/** @type {File|null} */
let lrclibResultsFile = null;
/** @type {{trackName: string, artistName: string}} */
let lrclibResultsQuery = { trackName: '', artistName: '' };
let lrclibResultsDuration = 0;
let lrclibSearchDuration = 0;
let lrclibImportActive = false;
const DURATION_MATCH_TOLERANCE_SECONDS = 3;
/** @type {'lrclib'|'unison'} */
let lyricsProvider = 'lrclib';
/** @type {'lrclib'|'unison'} */
let lrclibResultsProvider = 'lrclib';
let lrclibUnisonActive = false;
let lrclibUnisonAbortController = null;
let importLyricsActive = false;
const MAX_SUBTITLE_FILE_BYTES = 5 * 1024 * 1024;
const MAX_SUBTITLE_TEXT_LENGTH = 5_000_000;

/* ------------------------------------------------------------------ */
/* Autosave                                                            */
/* ------------------------------------------------------------------ */

let lastSaveErrorAt = 0;
const autosave = createProjectAutosave(state, {
  onError: (error) => {
    const now = Date.now();
    if (now - lastSaveErrorAt > 8000) {
      lastSaveErrorAt = now;
      toast.error(`Could not save the project automatically: ${error.message}`);
    }
  },
});

const SAVED_REASONS = new Set([
  'lyrics',
  'times',
  'selection',
  'settings',
  'media',
  'history',
  'restore',
  'track-cleared',
  'source-title',
]);

state.subscribe((detail) => {
  if (SAVED_REASONS.has(detail.reason)) autosave.schedule();
  if (['lyrics', 'times', 'selection', 'history', 'restore', 'track-cleared'].includes(detail.reason)) {
    waveform?.markDirty();
  }
  if (['settings', 'restore', 'history'].includes(detail.reason)) updateGlobalOffsetControls();
  if (['media', 'restore', 'lyrics'].includes(detail.reason)) updateDocumentTitle();
  if (detail.reason === 'restore' || detail.reason === 'source-title') updateLyricsAttribution();
  if (detail.reason === 'settings' || detail.reason === 'restore') {
    applyAppearanceSettings();
  }
});
window.addEventListener('beforeunload', () => {
  autosave.flush();
});

/* ------------------------------------------------------------------ */
/* Interface initialization                                            */
/* ------------------------------------------------------------------ */

if (savedProject) {
  lyricsInput.value = state.tracks[0].lyricsText;
}
if (state.lines.length > 0 && state.tracks[0].lyricsText === lyricsInput.value) {
  generatedText[0] = lyricsInput.value;
}
globalOffsetInput.value = String(state.settings.globalOffsetMs);
updateCharCount();
updateDocumentTitle();
updateLyricsAttribution();
applyAppearanceSettings();
if (savedProject) {
  toast.info('Project restored from local storage.');
}

bindHeader();
bindLyricsPanel();
bindDragAndDrop();
state.subscribe((detail) => {
  updateWorkflowControls();
  updateLineEditControls();
  if (
    (detail.reason === 'lyrics' && ['split', 'merge', 'format-line', 'duplicate-segments'].includes(detail.action)) ||
    (detail.reason === 'history' && detail.structure)
  ) {
    syncLyricsTextareas();
  }
});
updateWorkflowControls();
updateLineEditControls();
refreshMediaStorageInfo();
restoreSavedMedia();
startFirstRunTutorial();

/* ------------------------------------------------------------------ */
/* Header events                                                       */
/* ------------------------------------------------------------------ */

/** @private */
function bindHeader() {
  themeToggle.addEventListener('click', () => {
    theme.toggle();
  });

  openMediaBtn.addEventListener('click', () => {
    mediaFileInput.click();
  });

  missingMediaOpenBtn.addEventListener('click', () => {
    modals.close();
    mediaFileInput.click();
  });

  mediaFileInput.addEventListener('change', () => {
    const file = mediaFileInput.files?.[0];
    mediaFileInput.value = '';
    if (file) {
      dismissLrclibBanner();
      if (captureActive) stopCaptureMode();
      player.openFile(file);
    }
  });

  exportBtn.addEventListener('click', () => {
    if (preview.isOpen) preview.close();
    exportDialog.open();
  });

  previewBtn.addEventListener('click', () => {
    preview.open();
  });

  keyboardShortcutsBtn.addEventListener('click', () => openKeyboardShortcuts());

  restartTutorialBtn.addEventListener('click', () => {
    modals.close();
    window.setTimeout(() => tutorial.start(), 120);
  });

  shortcutsBtn.addEventListener('click', () => {
    if (preview.isOpen) preview.close();
    refreshMediaStorageInfo();
    modals.open('shortcutsModal');
  });

  helpBtn.addEventListener('click', () => {
    if (preview.isOpen) preview.close();
    modals.open('helpModal');
  });
}

/* ------------------------------------------------------------------ */
/* Lyrics panel                                                        */
/* ------------------------------------------------------------------ */

/**
 * Opens the dedicated keyboard shortcut reference.
 */
function openKeyboardShortcuts() {
  if (preview.isOpen) preview.close();
  modals.open('keyboardShortcutsModal');
}

/** @private */
function bindLyricsPanel() {
  startRecordingBtn.addEventListener('click', () => startCaptureMode());
  fontScaleRange.addEventListener('input', () => setFontScale(fontScaleRange.value));
  resetFontScaleBtn.addEventListener('click', () => setFontScale(100));
  togglePlayerPositionBtn.addEventListener('click', () => togglePlayerPosition());
  trackTabs.forEach((tab) => {
    tab.addEventListener('click', () => activateTrack(Number(tab.dataset.trackIndex)));
  });
  clearTrack2Btn.addEventListener('click', () => {
    if (captureActive || recorder.active || autoSyncActive) {
      toast.warning('Finish Capture mode and audio analysis before clearing a lyric track.');
      return;
    }
    state.clearTrack2();
    generatedText[1] = '';
    if (state.activeTrackIndex === 1) activateTrack(0);
    autosave.schedule();
    toast.success('Lyrics 2 cleared.');
  });
  autoSyncBtn.addEventListener('click', () => handleAutoSync());
  importLyricsBtn.addEventListener('click', () => openImportLyricsModal());
  importLyricsForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void handleImportLyricsSubmit();
  });
  importLyricsFileInput.addEventListener('change', () => {
    void handleImportLyricsFileChange();
  });
  lyricsProviderButtons.forEach((button) => {
    button.addEventListener('click', () => {
      if (autoSyncActive) return;
      setLyricsProvider(button.dataset.lyricsProvider);
    });
  });
  lrclibSongInput.addEventListener('input', updateSearchSubmitState);
  lrclibUseLyricsBtn.addEventListener('click', () => {
    const pending = pendingLrclibImport;
    dismissLrclibBanner();
    if (!pending || engine.file !== pending.file) return;
    if (Array.isArray(pending.results)) {
      if (preview.isOpen) preview.close();
      openLrclibResultsModal(pending.results, { file: pending.file, query: pending.query });
      return;
    }
    if (!pending.result) return;
    void importLrclibResult(pending.result).catch((error) => {
      console.error('LRCLIB lyrics import failed:', error);
      toast.error(error instanceof Error ? error.message : 'LRCLIB lyrics could not be imported.');
    });
  });
  lrclibIgnoreBtn.addEventListener('click', dismissLrclibBanner);
  lrclibResultsBody.addEventListener('click', handleLrclibResultClick);
  globalOffsetInput.addEventListener('change', () => {
    applyGlobalOffset(Number(globalOffsetInput.value));
  });
  globalOffsetInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    applyGlobalOffset(Number(globalOffsetInput.value));
    globalOffsetInput.blur();
  });
  globalOffsetMinus.addEventListener('click', () => {
    applyGlobalOffset(state.settings.globalOffsetMs - 100);
  });
  globalOffsetPlus.addEventListener('click', () => {
    applyGlobalOffset(state.settings.globalOffsetMs + 100);
  });
  splitLineBtn.addEventListener('click', () => {
    const line = state.lines[state.selectedIndex];
    if (!line) return;
    const markedText = window.prompt('Enter split points using | between each part:', line.text);
    if (markedText === null) return;
    const result = state.splitLine(state.selectedIndex, markedText);
    if (!result.ok) toast.warning(result.error || 'The line could not be split.');
    else toast.success('Line split. Press Ctrl+Z to undo.');
  });
  mergeLineBtn.addEventListener('click', () => {
    const result = state.mergeLineWithNext(state.selectedIndex);
    if (!result.ok) toast.warning(result.error || 'The lines could not be merged.');
    else toast.success('Lines merged. Press Ctrl+Z to undo.');
  });
  boldLineBtn.addEventListener('click', () => formatSelectedLine('b'));
  italicLineBtn.addEventListener('click', () => formatSelectedLine('i'));
  lrclibModal.addEventListener('submit', (event) => {
    event.preventDefault();
    void handleLrclibSearch();
  });
  lyricsInput.addEventListener('input', () => {
    const trackIndex = state.activeTrackIndex;
    state.setLyricsText(lyricsInput.value, trackIndex);
    if (lyricsInput.value !== generatedText[trackIndex]) {
      generatedText[trackIndex] = '';
      generateComplete.hidden = true;
    }
    updateWorkflowControls();
    updateCharCount();
    autosave.schedule();
  });

  lyricsInput.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      handleGenerateLyrics();
    }
  });

  generateBtn.addEventListener('click', () => {
    handleGenerateLyrics();
  });

  stopRecordingBtn.addEventListener('click', () => {
    stopCaptureMode();
  });

  clearTimesBtn.addEventListener('click', () => {
    if (recorder.active || captureActive) {
      toast.warning('Finish or cancel Capture mode before clearing timings.');
      return;
    }
    const analysis = state.analyze();
    if (analysis.timedCount === 0) {
      toast.info('There are no timings to clear.');
      return;
    }
    const confirmed = window.confirm(
      `This will clear timings from ${analysis.timedCount} ${analysis.timedCount === 1 ? 'line' : 'lines'}. Continue?`,
    );
    if (!confirmed) return;
    const affected = state.clearAllTimes();
    if (affected > 0) {
      toast.success(`Cleared timings from ${affected} ${affected === 1 ? 'line' : 'lines'}.`);
    }
  });
}

function updateLineEditControls() {
  const index = state.selectedIndex;
  const available = !captureActive && !recorder.active && index >= 0 && index < state.lines.length;
  splitLineBtn.disabled = !available;
  mergeLineBtn.disabled = !available || index >= state.lines.length - 1;
  boldLineBtn.disabled = !available || !state.tracks[state.activeTrackIndex]?.lines[index];
  italicLineBtn.disabled = boldLineBtn.disabled;
}

function syncLyricsTextareas() {
  for (let index = 0; index < state.tracks.length; index += 1) {
    generatedText[index] = state.tracks[index].lyricsText;
  }
  lyricsInput.value = state.tracks[state.activeTrackIndex].lyricsText;
  generateComplete.hidden = lyricsInput.value.trim().length === 0;
  updateCharCount();
  updateWorkflowControls();
  autosave.schedule();
}

function formatSelectedLine(tag) {
  const trackIndex = state.activeTrackIndex;
  const lineIndex = state.selectedIndex;
  const line = state.tracks[trackIndex]?.lines[lineIndex];
  if (!line) return;

  const bounds = findLyricsLineBounds(lyricsInput.value, lineIndex);
  if (!bounds) {
    toast.warning('The selected lyric could not be located in the text editor.');
    return;
  }
  const selectionStart = lyricsInput.selectionStart;
  const selectionEnd = lyricsInput.selectionEnd;
  const hasSelection = selectionEnd > selectionStart
    && selectionStart >= bounds.start
    && selectionEnd <= bounds.end;
  const start = hasSelection ? selectionStart : bounds.start;
  const end = hasSelection ? selectionEnd : bounds.end;
  const selectedText = lyricsInput.value.slice(start, end).trim();
  if (!selectedText) {
    toast.warning('Select text or choose a non-empty line to format.');
    return;
  }
  const wrapped = toggleFormattingTag(selectedText, tag);
  lyricsInput.setRangeText(wrapped, start, end, 'select');
  if (!state.updateLineText(trackIndex, lineIndex, wrapped)) {
    toast.warning('The selected line could not be formatted.');
    return;
  }
  generatedText[trackIndex] = state.tracks[trackIndex].lyricsText;
  updateWorkflowControls();
  toast.info(`Selected line formatted as ${tag === 'b' ? 'bold' : 'italic'}.`);
}

function findLyricsLineBounds(text, lineIndex) {
  const rawLines = String(text).split(/\r?\n/);
  let offset = 0;
  let parsedIndex = 0;
  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (trimmed) {
      if (parsedIndex === lineIndex) {
        const leadingWhitespace = rawLine.indexOf(trimmed);
        const start = offset + leadingWhitespace;
        return { start, end: start + trimmed.length };
      }
      parsedIndex += 1;
    }
    offset += rawLine.length + 1;
  }
  return null;
}

/** @private */
function handleGenerateLyrics() {
  if (recorder.active || captureActive) {
    toast.warning('Finish or cancel Capture mode before generating lyrics again.');
    return;
  }
  const activeTrackIndex = state.activeTrackIndex;
  state.setLyricsText(lyricsInput.value, activeTrackIndex);
  const texts = state.tracks.map((track) => track.lyricsText);
  if (!texts.some((text) => text.trim())) {
    toast.warning('Paste the song lyrics first.');
    lyricsInput.focus();
    return;
  }

  const results = [];
  texts.forEach((text, trackIndex) => {
    if (!text.trim()) {
      generatedText[trackIndex] = '';
      return;
    }
    const oldTimed = state.tracks[trackIndex].lines.filter(
      (line) => Number.isFinite(line.start) && Number.isFinite(line.end),
    ).length;
    const result = state.generateLines(text, trackIndex);
    generatedText[trackIndex] = result.count > 0 ? text : '';
    results.push({ ...result, trackIndex, lost: Math.max(0, oldTimed - result.preservedCount) });
  });
  const totalCount = results.reduce((sum, result) => sum + result.count, 0);
  if (totalCount === 0) {
    toast.warning('No lyric lines were found.');
    return;
  }

  if (activeTrackIndex === 0) lyricsInput.value = state.tracks[0].lyricsText;
  else lyricsInput.value = state.tracks[1].lyricsText;
  generateComplete.hidden = !generatedText[activeTrackIndex];
  updateWorkflowControls();
  const trackSummary = results
    .map((result) => `${result.trackIndex === 0 ? 'Lyrics 1' : 'Lyrics 2'}: ${result.count} ${result.count === 1 ? 'line' : 'lines'}`)
    .join(' and ');
  const preservedCount = results.reduce((sum, result) => sum + result.preservedCount, 0);
  toast.success(
    `Generated ${trackSummary}${preservedCount ? `. Preserved ${preservedCount} ${preservedCount === 1 ? 'timing' : 'timings'}` : ''}.`,
  );
  const lostCount = results.reduce((sum, result) => sum + result.lost, 0);
  if (lostCount > 0) {
    toast.warning(
      `${lostCount} previous ${lostCount === 1 ? 'timing did' : 'timings did'} not match the new text and ${lostCount === 1 ? 'was' : 'were'} discarded.`,
    );
  }
  autosave.schedule();
}

/** @private */
function updateWorkflowControls() {
  const activeTrackIndex = state.activeTrackIndex;
  const generated = generatedText[activeTrackIndex].length > 0
    && generatedText[activeTrackIndex] === state.tracks[activeTrackIndex].lyricsText
    && state.tracks[activeTrackIndex].lines.length > 0;
  const primaryGenerated = generatedText[0].length > 0
    && generatedText[0] === state.tracks[0].lyricsText
    && state.lines.length > 0;
  const label = startRecordingBtn.querySelector('span:last-child');
  generateBtn.disabled = captureActive || recorder.active || autoSyncActive;
  importLyricsBtn.disabled = captureActive || recorder.active || autoSyncActive;
  startRecordingBtn.disabled = !primaryGenerated || !engine.hasMedia || captureActive || autoSyncActive;
  startRecordingBtn.classList.toggle('is-recording', captureActive);
  startRecordingBtn.setAttribute('aria-pressed', captureActive ? 'true' : 'false');
  if (label) label.textContent = captureActive ? 'Capturing...' : 'Start Capture';
  stopRecordingBtn.disabled = !captureActive;
  generateComplete.hidden = !generated;
  autoSyncBtn.disabled = autoSyncActive || captureActive || recorder.active;
  autoSyncBtn.classList.toggle('needs-media', !engine.hasMedia);
  autoSyncBtn.setAttribute('aria-busy', String(autoSyncActive));
  autoSyncBtn.classList.toggle('is-loading', autoSyncActive);
  autoSyncSpinner.hidden = !autoSyncActive;
  autoSyncBtn.title = 'Search LRCLIB or Unison for synchronized lyrics';
  updateGlobalOffsetControls();
}

function activateTrack(index) {
  if (index !== 0 && index !== 1) return;
  if (captureActive || recorder.active || autoSyncActive) {
    toast.warning('Finish Capture mode and audio analysis before switching lyric tracks.');
    return;
  }
  state.setActiveTrack(index);
  lyricsInput.value = state.tracks[index].lyricsText;
  trackTabs.forEach((tab) => {
    const active = Number(tab.dataset.trackIndex) === index;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
  });
  updateCharCount();
  updateWorkflowControls();
}

/** Keeps the search button disabled until a song name is entered. */
function updateSearchSubmitState() {
  if (autoSyncActive) return;
  lrclibSearchBtn.disabled = lrclibSongInput.value.trim().length === 0;
}

/** Opens the lyrics search dialog with LRCLIB selected by default. */
function handleAutoSync() {
  if (captureActive || recorder.active || autoSyncActive) {
    toast.warning('Stop Capture mode before searching for lyrics.');
    return;
  }
  lrclibSongInput.value = '';
  lrclibArtistInput.value = '';
  updateSearchDurationInfo();
  setLyricsProvider('lrclib');
  updateSearchSubmitState();
  modals.open('lrclibSearchModal');
}

/**
 * Shows the loaded media duration in the search dialog and caches it for ranking.
 */
function updateSearchDurationInfo() {
  const duration = Number(engine.duration);
  lrclibSearchDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
  if (lrclibSearchDuration > 0) {
    lrclibLocalDurationText.innerHTML = `Loaded media duration: <strong>${formatDuration(lrclibSearchDuration)}</strong>. Results within ±${DURATION_MATCH_TOLERANCE_SECONDS} s are ranked first.`;
    lrclibLocalDuration.hidden = false;
  } else {
    lrclibLocalDurationText.textContent = 'No media duration is available yet. Open your audio or video file to prioritize results that match its length.';
    lrclibLocalDuration.hidden = false;
  }
}

/**
 * Updates the search dialog for the selected lyrics provider.
 * @param {string} provider
 */
function setLyricsProvider(provider) {
  lyricsProvider = provider === 'unison' ? 'unison' : 'lrclib';
  const isUnison = lyricsProvider === 'unison';
  lyricsProviderButtons.forEach((button) => {
    const active = button.dataset.lyricsProvider === lyricsProvider;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  lrclibSearchTitle.textContent = 'Search lyrics';
  lrclibSearchSubtitle.textContent = isUnison
    ? 'Search Unison for community-submitted lyrics by song title and artist.'
    : 'Search LRCLIB for synchronized lyrics by song title and artist.';
  lyricsProviderHint.textContent = isUnison
    ? 'Unison results are fetched on demand and credited to their submitters.'
    : 'LRCLIB provides community-submitted synchronized lyrics.';
  lrclibStatus.hidden = true;
  updateSearchSubmitState();
}

async function handleLrclibSearch() {
  if (autoSyncActive) return;
  const provider = lyricsProvider;
  const trackName = lrclibSongInput.value.trim();
  const artistName = lrclibArtistInput.value.trim();
  const localDuration = Number(engine.duration) || lrclibSearchDuration;
  if (!trackName) {
    lrclibSongInput.focus();
    toast.warning(provider === 'unison'
      ? 'Enter a song name to search Unison.'
      : 'Enter a song name to search LRCLIB.');
    return;
  }

  const requestToken = ++lrclibRequestToken;
  const abortController = new AbortController();
  lrclibAbortController = abortController;
  const mediaFile = engine.file;
  autoSyncActive = true;
  lrclibSearchBtn.disabled = true;
  lrclibSearchBtn.classList.add('is-loading');
  lrclibSearchSpinner.hidden = false;
  lrclibSongInput.disabled = true;
  lrclibArtistInput.disabled = true;
  lyricsProviderButtons.forEach((button) => { button.disabled = true; });
  updateWorkflowControls();
  lrclibStatus.hidden = false;
  lrclibStatus.textContent = provider === 'unison' ? 'Searching Unison…' : 'Searching LRCLIB…';
  try {
    if (provider === 'unison') {
      const results = await searchUnison({ trackName, artistName }, { signal: abortController.signal });
      if (requestToken !== lrclibRequestToken || engine.file !== mediaFile) return;
      if (results.length === 0) {
        toast.error('No matching lyrics were found on Unison.');
        return;
      }
      if (modals.currentId === 'lrclibSearchModal') modals.close();
      openLrclibResultsModal(results, {
        file: mediaFile,
        query: { trackName, artistName },
        provider: 'unison',
        localDuration,
      });
      return;
    }

    const results = await searchLrclib({ trackName, artistName }, { signal: abortController.signal });
    if (requestToken !== lrclibRequestToken || engine.file !== mediaFile) return;
    const syncedResults = results.filter((result) => result.hasSyncedLyrics);
    if (syncedResults.length === 0) {
      toast.error('No synchronized lyrics were found on LRCLIB.');
      return;
    }
    if (syncedResults.length === 1) {
      if (await importLrclibResult(syncedResults[0]) && modals.currentId === 'lrclibSearchModal') {
        modals.close();
      }
      return;
    }
    if (modals.currentId === 'lrclibSearchModal') modals.close();
    openLrclibResultsModal(results, {
      file: mediaFile,
      query: { trackName, artistName },
      provider: 'lrclib',
      localDuration,
    });
  } catch (error) {
    if (requestToken !== lrclibRequestToken) return;
    console.error('Lyrics search or import failed:', error);
    toast.error(error instanceof Error ? error.message : 'The lyrics search failed.');
  } finally {
    if (lrclibAbortController === abortController) lrclibAbortController = null;
    autoSyncActive = false;
    lrclibSearchBtn.classList.remove('is-loading');
    lrclibSearchSpinner.hidden = true;
    lrclibSongInput.disabled = false;
    lrclibArtistInput.disabled = false;
    lyricsProviderButtons.forEach((button) => { button.disabled = false; });
    lrclibStatus.hidden = true;
    updateSearchSubmitState();
    updateWorkflowControls();
  }
}

/**
 * Applies parsed timings to the project and updates both tracks.
 * @param {{
 *   lyricsText: string,
 *   timings: Array<{start: number, end: number}>,
 *   title: string,
 *   artistName?: string,
 *   attribution?: object|null,
 *   sourceLabel?: string
 * }} input
 * @returns {boolean}
 */
function applyParsedLyrics({ lyricsText, timings, title, artistName = '', attribution = null, sourceLabel = '' }) {
  if (captureActive || recorder.active) {
    toast.warning('Finish Capture mode before importing synchronized lyrics.');
    return false;
  }
  if (!lyricsText || !Array.isArray(timings) || timings.length === 0) {
    toast.warning('The selected lyrics did not contain usable timestamps.');
    return false;
  }

  // Generate the timeline lines immediately so every import completes this step.
  const primary = state.generateLines(lyricsText, 0);
  if (primary.count !== timings.length || primary.count === 0) {
    toast.error('The lyrics could not be converted into timeline lines.');
    return false;
  }
  generatedText[0] = lyricsText;

  if (state.tracks[1].lyricsText.trim()) {
    state.generateLines(state.tracks[1].lyricsText, 1);
    generatedText[1] = state.tracks[1].lyricsText;
  }
  const offset = state.settings.globalOffsetMs;
  const shifted = timings.map((timing) => ({
    start: timing.start + offset,
    end: timing.end + offset,
  }));
  if (!state.applyAutoSync(shifted)) {
    toast.error('The imported timings could not be applied.');
    return false;
  }

  state.setLyricsSourceTitle(title);
  state.setLyricsAttribution(attribution);
  if (state.activeTrackIndex === 0) lyricsInput.value = state.tracks[0].lyricsText;
  updateCharCount();
  updateWorkflowControls();
  autosave.schedule();
  const source = sourceLabel ? ` from ${sourceLabel}` : '';
  toast.success(
    `Imported synchronized lyrics${source} for ${title}${artistName ? ` by ${artistName}` : ''}.`,
  );
  return true;
}

/**
 * Imports an LRCLIB result after checking that its synchronized lyrics are usable.
 * @param {{trackName: string, artistName: string, syncedLyrics: string}} result
 * @returns {Promise<boolean>}
 */
async function importLrclibResult(result) {
  const parsed = await parseLrcLyrics(result.syncedLyrics, engine.duration);
  if (!parsed.lyricsText || parsed.timings.length === 0) {
    toast.warning('The LRCLIB result did not contain usable synchronized lyrics.');
    return false;
  }
  return applyParsedLyrics({
    lyricsText: parsed.lyricsText,
    timings: parsed.timings,
    title: result.trackName || 'Imported lyrics',
    artistName: result.artistName,
    attribution: null,
    sourceLabel: 'LRCLIB',
  });
}

/** Searches LRCLIB after media load and offers the matching lyrics. */
async function searchLrclibForMedia(file) {
  dismissLrclibBanner();
  const query = parseMediaFilename(file.name);
  if (!query.trackName) return;
  const requestToken = ++lrclibRequestToken;
  try {
    const results = await searchLrclib(query);
    if (requestToken !== lrclibRequestToken || engine.file !== file) return;
    const syncedResults = results.filter((result) => result.hasSyncedLyrics);
    if (syncedResults.length === 0) return;

    if (syncedResults.length === 1) {
      const result = syncedResults[0];
      const title = result.trackName || query.trackName;
      const artist = result.artistName ? ` by ${result.artistName}` : '';
      pendingLrclibImport = { file, result };
      lrclibUseLyricsBtn.textContent = 'Accept';
      lrclibBannerText.textContent = `Synced lyrics found for ${title}${artist}.`;
      lrclibBanner.hidden = false;
      return;
    }

    // Several synchronized versions exist. Never pick one automatically.
    if (!modals.isOpen && !preview.isOpen && !captureActive && !recorder.active) {
      pendingLrclibImport = null;
      openLrclibResultsModal(results, { file, query, localDuration: engine.duration });
      return;
    }
    pendingLrclibImport = { file, results, query };
    lrclibUseLyricsBtn.textContent = 'Choose';
    lrclibBannerText.textContent = `Multiple synced lyric matches found for ${query.trackName}. Choose the correct one.`;
    lrclibBanner.hidden = false;
  } catch {
    // Automatic lookup is best-effort; media loading must not depend on the service.
  }
}

/** Hides and clears a pending filename-search banner. */
function dismissLrclibBanner() {
  pendingLrclibImport = null;
  lrclibBanner.hidden = true;
  lrclibUseLyricsBtn.textContent = 'Accept';
}

/**
 * Opens the result picker with every match so the user can choose.
 * @param {Array<object>} results
 * @param {{file?: File|null, query?: {trackName: string, artistName: string}|null, provider?: 'lrclib'|'unison', localDuration?: number}} [options]
 */
function openLrclibResultsModal(results, { file = null, query = null, provider = 'lrclib', localDuration = 0 } = {}) {
  lrclibResults = Array.isArray(results) ? results : [];
  lrclibResultsFile = file;
  lrclibResultsProvider = provider === 'unison' ? 'unison' : 'lrclib';
  const duration = Number(localDuration);
  lrclibResultsDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
  lrclibResultsQuery = {
    trackName: String(query?.trackName ?? ''),
    artistName: String(query?.artistName ?? ''),
  };
  renderLrclibResults();
  if (!modals.open('lrclibResultsModal')) {
    resetLrclibResults();
    toast.error('The lyrics selection dialog could not be opened.');
  }
}

/**
 * Normalizes text for basic title/artist similarity checks.
 * @param {string} value
 * @returns {string}
 */
function normalizeMatchText(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/**
 * Dice-style token similarity with a boost for substring containment.
 * @param {string} left
 * @param {string} right
 * @returns {number}
 */
function matchTextSimilarity(left, right) {
  if (!left || !right) return 0;
  if (left === right) return 1;
  if (left.includes(right) || right.includes(left)) return 0.9;
  const leftTokens = new Set(left.split(' ').filter(Boolean));
  const rightTokens = new Set(right.split(' ').filter(Boolean));
  if (leftTokens.size === 0 || rightTokens.size === 0) return 0;
  let shared = 0;
  for (const token of leftTokens) {
    if (rightTokens.has(token)) shared += 1;
  }
  return (2 * shared) / (leftTokens.size + rightTokens.size);
}

/**
 * Compares a result duration with the loaded media duration.
 * @param {object} result
 * @param {number} localDuration
 * @returns {number}
 */
function durationDifference(result, localDuration) {
  const resultDuration = Number(result?.duration);
  if (!Number.isFinite(localDuration) || localDuration <= 0) return Infinity;
  if (!Number.isFinite(resultDuration) || resultDuration <= 0) return Infinity;
  return Math.abs(localDuration - resultDuration);
}

/**
 * Indicates whether a result is within the accepted duration tolerance.
 * @param {object} result
 * @param {number} localDuration
 * @returns {boolean}
 */
function isDurationMatch(result, localDuration) {
  return durationDifference(result, localDuration) <= DURATION_MATCH_TOLERANCE_SECONDS;
}

/**
 * Scores a result against the original search query. Track and artist matches
 * are weighted separately so an exact name/artist pair wins over partial matches.
 * When a local duration is available, values close to it receive a strong boost.
 * @param {object} result
 * @param {{trackName: string, artistName: string}} query
 * @param {number} [localDuration=0]
 * @returns {number}
 */
function scoreLrclibMatch(result, query, localDuration = 0) {
  const trackQuery = normalizeMatchText(query?.trackName);
  const artistQuery = normalizeMatchText(query?.artistName);
  const track = normalizeMatchText(result.trackName);
  const artist = normalizeMatchText(result.artistName);
  let score = 0;
  if (trackQuery) {
    score += track === trackQuery ? 70 : 50 * matchTextSimilarity(track, trackQuery);
  }
  if (artistQuery) {
    score += artist === artistQuery ? 50 : 35 * matchTextSimilarity(artist, artistQuery);
  } else if (artist) {
    score += 2;
  }

  if (Number.isFinite(localDuration) && localDuration > 0) {
    const difference = durationDifference(result, localDuration);
    if (difference <= DURATION_MATCH_TOLERANCE_SECONDS) {
      score += 90;
    } else if (difference <= 8) {
      score += 25;
    } else if (Number.isFinite(difference)) {
      // Strongly demote results whose length cannot match the local media.
      score -= Math.min(60, difference / 2);
    } else {
      score -= 15;
    }
  }
  return score;
}

/**
 * Chooses the exact match and the remaining results.
 * Only synced results are eligible for the featured card because those are the
 * only matches this feature can import.
 * @param {Array<object>} results
 * @param {{trackName: string, artistName: string}} query
 * @param {number} [localDuration=0]
 * @returns {{
 *   exact: {result: object, index: number}|null,
 *   remaining: Array<{result: object, index: number}>
 * }}
 */
function rankLrclibResults(results, query, localDuration = 0) {
  const entries = results.map((result, index) => ({ result, index }));
  const usable = entries.filter(({ result }) => result.hasSyncedLyrics);
  if (usable.length === 0) {
    return { exact: null, remaining: entries };
  }

  let exact = usable[0];
  let exactScore = -Infinity;
  for (const entry of usable) {
    const score = scoreLrclibMatch(entry.result, query, localDuration);
    if (score > exactScore) {
      exact = entry;
      exactScore = score;
    }
  }

  // Keep the rest sorted by relevance too, so results whose length matches the
  // loaded media appear before longer or shorter versions.
  const remaining = entries
    .filter((entry) => entry.index !== exact.index)
    .map((entry) => ({ ...entry, score: scoreLrclibMatch(entry.result, query, localDuration) }))
    .sort((left, right) => (
      Number(right.result.hasSyncedLyrics) - Number(left.result.hasSyncedLyrics)
      || right.score - left.score
      || left.index - right.index
    ))
    .map(({ result, index }) => ({ result, index }));
  return { exact, remaining };
}

/**
 * Creates a clickable result card.
 * @param {object} result
 * @param {number} index
 * @param {'standard'|'exact'} [variant='standard']
 * @returns {HTMLButtonElement}
 */
function createLrclibResultCard(result, index, variant = 'standard') {
  const isUnison = lrclibResultsProvider === 'unison';
  const usable = isUnison ? Boolean(result.hasSyncedLyrics) : Boolean(result.syncedLyrics);
  const card = document.createElement('button');
  card.type = 'button';
  card.className = 'lrclib-result-card';
  if (variant === 'exact') card.classList.add('is-featured', 'is-exact-match');
  card.dataset.lrclibResultIndex = String(index);
  if (!usable) {
    card.disabled = true;
    card.classList.add('is-unavailable');
    card.title = isUnison
      ? 'Unison only has plain lyrics for this match, which cannot be synchronized.'
      : 'Only plain-text lyrics are available for this match.';
  }

  const heading = document.createElement('span');
  heading.className = 'lrclib-result-heading';
  const titleRow = document.createElement('span');
  titleRow.className = 'lrclib-result-title-row';
  if (variant === 'exact') {
    const star = document.createElement('span');
    star.className = 'lrclib-result-star';
    star.setAttribute('aria-hidden', 'true');
    star.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 2.6l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5-5.8-3-5.8 3 1.1-6.5L2.6 9.4l6.5-.9L12 2.6Z" fill="currentColor"/></svg>';
    titleRow.append(star);
  }
  const title = document.createElement('span');
  title.className = 'lrclib-result-title';
  title.textContent = result.trackName || 'Untitled track';
  titleRow.append(title);

  const badges = document.createElement('span');
  badges.className = 'lrclib-result-badges';
  const durationValue = Number(result.duration);
  const hasDuration = Number.isFinite(durationValue) && durationValue > 0;
  const matchesDuration = isDurationMatch(result, lrclibResultsDuration);
  const durationBadge = document.createElement('span');
  durationBadge.className = 'lrclib-result-duration';
  if (matchesDuration) durationBadge.classList.add('is-match');
  else if (!hasDuration) durationBadge.classList.add('is-unknown');
  durationBadge.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 7.5V12l3 1.8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const durationText = document.createElement('span');
  durationText.textContent = hasDuration
    ? (matchesDuration ? `Match: ${formatDuration(durationValue)} (Exact Duration)` : formatDuration(durationValue))
    : 'Unknown';
  durationBadge.append(durationText);
  if (matchesDuration) {
    durationBadge.title = `Duration matches the loaded media within ±${DURATION_MATCH_TOLERANCE_SECONDS} seconds.`;
  } else if (hasDuration && lrclibResultsDuration > 0) {
    const differenceSeconds = Math.round(durationDifference(result, lrclibResultsDuration));
    durationBadge.title = `Differs from the loaded media length by ${differenceSeconds} ${differenceSeconds === 1 ? 'second' : 'seconds'}.`;
  } else {
    durationBadge.title = 'Result duration';
  }
  badges.append(durationBadge);
  if (isUnison) {
    const score = Number(result.matchScore);
    if (Number.isFinite(score) && score >= 0) {
      const scoreBadge = document.createElement('span');
      scoreBadge.className = 'lrclib-result-score';
      scoreBadge.textContent = `${Math.round(score * 100)}% match`;
      scoreBadge.title = 'Unison match score';
      badges.append(scoreBadge);
    }
  }
  const typeBadge = document.createElement('span');
  typeBadge.className = `lrclib-result-badge ${usable ? 'is-synced' : 'is-plain'}`;
  typeBadge.textContent = usable ? 'Synced' : 'Plain text';
  badges.append(typeBadge);
  heading.append(titleRow, badges);
  card.append(heading);

  if (variant === 'exact') {
    const label = document.createElement('span');
    label.className = 'lrclib-result-feature-label is-exact';
    label.textContent = matchesDuration && hasDuration
      ? `Exact Match · ${formatDuration(durationValue)} (Exact Duration)`
      : 'Exact Match (Name & Artist)';
    card.append(label);
  }

  const meta = document.createElement('span');
  meta.className = 'lrclib-result-meta';
  const metaParts = [result.artistName || 'Unknown artist'];
  if (result.albumName) metaParts.push(result.albumName);
  metaParts.push(formatDuration(result.duration));
  if (isUnison && result.format) metaParts.push(result.format.toUpperCase());
  meta.textContent = metaParts.join(' · ');
  card.append(meta);

  if (!isUnison && result.snippet) {
    const snippet = document.createElement('span');
    snippet.className = 'lrclib-result-snippet';
    snippet.textContent = result.snippet;
    card.append(snippet);
  }

  if (isUnison) {
    const fetchRow = document.createElement('span');
    fetchRow.className = 'lrclib-result-fetch';
    if (usable) {
      const spinner = document.createElement('span');
      spinner.className = 'button-spinner';
      spinner.setAttribute('aria-hidden', 'true');
      spinner.hidden = true;
      const label = document.createElement('span');
      label.className = 'lrclib-result-fetch-label';
      label.textContent = 'Fetch lyrics';
      fetchRow.append(spinner, label);
    } else {
      fetchRow.classList.add('is-unavailable');
      fetchRow.textContent = 'Plain lyrics cannot be synchronized.';
    }
    card.append(fetchRow);
  }
  return card;
}

/** Renders the match list without blocking the main thread. */
function renderLrclibResults() {
  lrclibFeaturedResults.replaceChildren();
  lrclibResultsList.replaceChildren();
  lrclibResultsAttribution.replaceChildren();
  lrclibResultsAttribution.hidden = true;

  const isUnison = lrclibResultsProvider === 'unison';
  const syncedCount = lrclibResults.filter((result) => result.hasSyncedLyrics).length;
  const total = lrclibResults.length;
  lrclibResultsTitle.textContent = isUnison ? 'Choose a Unison version' : 'Select the correct lyrics';

  let exact = null;
  let remaining = lrclibResults.map((result, index) => ({ result, index }));
  if (isUnison) {
    lrclibResultsSummary.textContent = total === 1
      ? '1 Unison match found. Choose it to fetch its lyrics.'
      : `${total} Unison matches found (${syncedCount} with synced lyrics). Choose a version to fetch its lyrics.`;
  } else {
    const ranked = rankLrclibResults(lrclibResults, lrclibResultsQuery, lrclibResultsDuration);
    exact = ranked.exact;
    remaining = ranked.remaining;
    lrclibResultsSummary.textContent = total === 1
      ? '1 match found. Choose it to import its synchronized lyrics.'
      : `${total} matches found (${syncedCount} with synced lyrics). The best match is highlighted below.`;
  }

  let autofocusAssigned = false;
  if (!isUnison && exact) {
    const card = createLrclibResultCard(exact.result, exact.index, 'exact');
    if (!card.disabled) {
      autofocusAssigned = true;
      card.setAttribute('autofocus', '');
    }
    lrclibFeaturedResults.append(card);
  }

  const featuredCount = lrclibFeaturedResults.childElementCount;
  lrclibFeaturedResults.classList.toggle('is-single', featuredCount === 1);
  lrclibFeaturedResults.hidden = featuredCount === 0;
  lrclibResultsDivider.hidden = !(featuredCount > 0 && remaining.length > 0);
  lrclibResultsList.hidden = remaining.length === 0;

  const fragment = document.createDocumentFragment();
  for (const entry of remaining) {
    const card = createLrclibResultCard(entry.result, entry.index);
    if (!autofocusAssigned && !card.disabled) {
      autofocusAssigned = true;
      card.setAttribute('autofocus', '');
    }
    const item = document.createElement('li');
    item.className = 'lrclib-result-item';
    item.append(card);
    fragment.append(item);
  }
  lrclibResultsList.append(fragment);
}

/** Clears the result picker state when the dialog closes. */
function resetLrclibResults() {
  lrclibResults = [];
  lrclibResultsFile = null;
  lrclibResultsProvider = 'lrclib';
  lrclibResultsDuration = 0;
  lrclibResultsQuery = { trackName: '', artistName: '' };
  lrclibFeaturedResults.replaceChildren();
  lrclibFeaturedResults.hidden = true;
  lrclibResultsDivider.hidden = true;
  lrclibResultsList.replaceChildren();
  lrclibResultsList.hidden = false;
  lrclibResultsAttribution.replaceChildren();
  lrclibResultsAttribution.hidden = true;
  lrclibResultsTitle.textContent = 'Select the correct lyrics';
  lrclibResultsSummary.textContent = 'Choose the match that corresponds to your audio.';
}

/**
 * Handles a click on one of the rendered result cards.
 * @param {MouseEvent} event
 */
function handleLrclibResultClick(event) {
  const target = event.target instanceof Element ? event.target : null;
  const card = target?.closest('[data-lrclib-result-index]');
  if (!(card instanceof HTMLButtonElement) || !lrclibResultsBody.contains(card) || card.disabled) return;
  const index = Number(card.dataset.lrclibResultIndex);
  if (lrclibResultsProvider === 'unison') {
    void selectUnisonResult(index, card);
  } else {
    void selectLrclibResult(index);
  }
}

/**
 * Imports the selected LRCLIB result's specific synchronized lyrics.
 * @param {number} index
 */
async function selectLrclibResult(index) {
  if (lrclibImportActive) return;
  const result = lrclibResults[index];
  if (!result || !result.syncedLyrics) return;
  const expectedFile = lrclibResultsFile;
  if (expectedFile && engine.file !== expectedFile) {
    modals.close();
    toast.warning('The loaded media changed. Search again to import these lyrics.');
    return;
  }

  lrclibImportActive = true;
  modals.close();
  try {
    // Let the dialog close and the browser paint before parsing larger lyrics.
    await new Promise((resolve) => requestAnimationFrame(() => resolve()));
    await importLrclibResult(result);
  } catch (error) {
    console.error('LRCLIB lyrics import failed:', error);
    toast.error(error instanceof Error ? error.message : 'LRCLIB lyrics could not be imported.');
  } finally {
    lrclibImportActive = false;
  }
}

/**
 * Fetches and imports a selected Unison result, showing a per-card spinner.
 * @param {number} index
 * @param {HTMLButtonElement|null} card
 */
async function selectUnisonResult(index, card) {
  if (lrclibUnisonActive) return;
  const result = lrclibResults[index];
  if (!result || !result.hasSyncedLyrics || !result.videoId) return;
  const expectedFile = lrclibResultsFile;
  if (expectedFile && engine.file !== expectedFile) {
    modals.close();
    toast.warning('The loaded media changed. Search again to import these lyrics.');
    return;
  }

  lrclibUnisonActive = true;
  const abortController = new AbortController();
  lrclibUnisonAbortController = abortController;
  // Show the credit from the search metadata while the full record loads.
  showLrclibResultsAttribution(buildUnisonAttribution(result));
  const spinner = card?.querySelector('.button-spinner');
  const label = card?.querySelector('.lrclib-result-fetch-label');
  if (card) {
    card.classList.add('is-busy');
    card.setAttribute('aria-busy', 'true');
  }
  if (spinner) spinner.hidden = false;
  if (label) label.textContent = 'Fetching lyrics…';

  try {
    const record = await fetchUnisonLyrics(result.videoId, { signal: abortController.signal });
    if (abortController.signal.aborted || engine.file !== expectedFile) return;
    const parsed = await parseUnisonLyrics(record, engine.duration);
    if (!parsed.lyricsText || parsed.timings.length === 0) {
      throw new Error('Unison returned lyrics without usable timestamps.');
    }
    const attribution = buildUnisonAttribution(record);
    showLrclibResultsAttribution(attribution);
    const imported = applyParsedLyrics({
      lyricsText: parsed.lyricsText,
      timings: parsed.timings,
      title: record.trackName || result.trackName || 'Imported lyrics',
      artistName: record.artistName || result.artistName,
      attribution,
      sourceLabel: 'Unison',
    });
    if (imported) modals.close();
  } catch (error) {
    if (abortController.signal.aborted) return;
    console.error('Unison lyrics import failed:', error);
    toast.error(error instanceof Error ? error.message : 'Unison lyrics could not be imported.');
  } finally {
    if (lrclibUnisonAbortController === abortController) lrclibUnisonAbortController = null;
    lrclibUnisonActive = false;
    if (card?.isConnected) {
      card.classList.remove('is-busy');
      card.removeAttribute('aria-busy');
      if (spinner) spinner.hidden = true;
      if (label) label.textContent = 'Fetch lyrics';
    }
  }
}

/**
 * Builds the required Unison attribution metadata.
 * @param {{videoId: string, submitter: {displayName: string, keyId: string}}} record
 * @returns {object}
 */
function buildUnisonAttribution(record) {
  const keyId = String(record.submitter?.keyId ?? '').trim();
  return {
    provider: 'unison',
    serviceName: 'Unison',
    serviceUrl: 'https://unison.betterlyrics.org',
    songUrl: `https://unison.betterlyrics.org/song/${encodeURIComponent(record.videoId)}`,
    submitterName: String(record.submitter?.displayName ?? '').trim() || 'Unknown submitter',
    submitterUrl: keyId
      ? `https://unison.betterlyrics.org/curator/${encodeURIComponent(keyId)}`
      : '',
  };
}

/**
 * Renders a safe attribution line into a container.
 * @param {HTMLElement} container
 * @param {object|null} meta
 */
function renderAttributionLine(container, meta) {
  container.replaceChildren();
  if (!meta) {
    container.hidden = true;
    return;
  }
  container.hidden = false;
  container.append(document.createTextNode('Lyrics from '));
  appendSafeLink(container, meta.serviceName, meta.songUrl || meta.serviceUrl);
  let host = '';
  try {
    host = meta.serviceUrl ? new URL(meta.serviceUrl).host : '';
  } catch {
    host = '';
  }
  if (host) {
    container.append(document.createTextNode(' ('));
    appendSafeLink(container, host, meta.serviceUrl);
    container.append(document.createTextNode(')'));
  }
  container.append(document.createTextNode(' · submitted by '));
  appendSafeLink(container, meta.submitterName || 'Unknown submitter', meta.submitterUrl);
}

/**
 * Appends a link only when its URL uses a safe HTTP(S) protocol.
 * @param {HTMLElement} container
 * @param {string} text
 * @param {string} url
 */
function appendSafeLink(container, text, url) {
  const href = sanitizeHttpUrl(url);
  if (!href) {
    container.append(document.createTextNode(text));
    return;
  }
  const link = document.createElement('a');
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = text;
  container.append(link);
}

/** Shows attribution in the results dialog before it closes. */
function showLrclibResultsAttribution(meta) {
  renderAttributionLine(lrclibResultsAttribution, meta);
}

/** Updates the persistent attribution bar below the timeline. */
function updateLyricsAttribution() {
  renderAttributionLine(lyricsAttribution, state.lyricsAttribution);
}

/** Opens the manual subtitle import dialog. */
function openImportLyricsModal() {
  if (captureActive || recorder.active || autoSyncActive) {
    toast.warning('Finish Capture mode before importing subtitle text.');
    return;
  }
  resetImportLyricsForm();
  if (!modals.open('importLyricsModal')) {
    toast.error('The subtitle import dialog could not be opened.');
  }
}

/** Clears the manual subtitle import dialog. */
function resetImportLyricsForm() {
  importLyricsForm.reset();
  importLyricsText.value = '';
  importLyricsFileName.textContent = 'No file selected';
  setImportLyricsStatus('');
  importLyricsSubmitBtn.disabled = false;
  importLyricsSubmitBtn.classList.remove('is-loading');
  importLyricsSpinner.hidden = true;
}

/**
 * Updates the inline status of the import dialog.
 * @param {string} message
 * @param {boolean} [isError]
 */
function setImportLyricsStatus(message, isError = false) {
  importLyricsStatus.hidden = !message;
  importLyricsStatus.textContent = message;
  importLyricsStatus.classList.toggle('is-error', isError);
}

/** Loads a selected .lrc or .srt file into the import textarea. */
async function handleImportLyricsFileChange() {
  const file = importLyricsFileInput.files?.[0];
  if (!file) {
    importLyricsFileName.textContent = 'No file selected';
    return;
  }
  importLyricsFileName.textContent = `${file.name} · ${formatBytes(file.size)}`;
  if (file.size > MAX_SUBTITLE_FILE_BYTES) {
    importLyricsFileInput.value = '';
    importLyricsFileName.textContent = 'No file selected';
    toast.error('The subtitle file is larger than 5 MB.');
    return;
  }
  try {
    setImportLyricsStatus('Reading subtitle file…');
    const text = await file.text();
    importLyricsText.value = text;
    const format = detectSubtitleFormat(text);
    if (format === 'unknown') {
      setImportLyricsStatus('File loaded, but no LRC or SRT timestamps were detected.', true);
    } else {
      setImportLyricsStatus(`File loaded. ${format.toUpperCase()} subtitles detected.`);
    }
    importLyricsText.focus();
  } catch (error) {
    console.error('Subtitle file could not be read:', error);
    setImportLyricsStatus('The subtitle file could not be read.', true);
    toast.error('The subtitle file could not be read.');
  }
}

/** Parses the pasted subtitle text and applies it to the timeline. */
async function handleImportLyricsSubmit() {
  if (importLyricsActive) return;
  const text = importLyricsText.value.trim();
  if (!text) {
    importLyricsText.focus();
    toast.warning('Paste subtitle text or load a subtitle file first.');
    return;
  }
  if (text.length > MAX_SUBTITLE_TEXT_LENGTH) {
    toast.error('The subtitle text is too large to import.');
    return;
  }

  importLyricsActive = true;
  importLyricsSubmitBtn.disabled = true;
  importLyricsSubmitBtn.classList.add('is-loading');
  importLyricsSpinner.hidden = false;
  setImportLyricsStatus('Detecting subtitle format…');
  try {
    // Let the dialog paint the loading state before parsing larger files.
    await new Promise((resolve) => requestAnimationFrame(() => resolve()));
    const format = detectSubtitleFormat(text);
    if (format === 'unknown') {
      throw new Error('No LRC or SRT timestamps were detected in the subtitle text.');
    }
    setImportLyricsStatus(`Parsing ${format.toUpperCase()} subtitles…`);
    const parsed = await parseSubtitleText(text, engine.duration);
    if (!parsed.lyricsText || parsed.timings.length === 0) {
      throw new Error('The subtitles did not contain any usable timed lines.');
    }
    const mediaTitle = engine.file ? parseMediaFilename(engine.file.name).trackName : '';
    const imported = applyParsedLyrics({
      lyricsText: parsed.lyricsText,
      timings: parsed.timings,
      title: mediaTitle || 'Imported lyrics',
      attribution: null,
      sourceLabel: `${format.toUpperCase()} subtitles`,
    });
    if (!imported) return;
    modals.close();
  } catch (error) {
    console.error('Subtitle import failed:', error);
    const message = error instanceof Error ? error.message : 'The subtitles could not be imported.';
    setImportLyricsStatus(message, true);
    toast.error(message);
  } finally {
    importLyricsActive = false;
    importLyricsSubmitBtn.disabled = false;
    importLyricsSubmitBtn.classList.remove('is-loading');
    importLyricsSpinner.hidden = true;
    if (!modals.isOpen) setImportLyricsStatus('');
  }
}

/**
 * Formats a duration in seconds as mm:ss.
 * @param {number|null} seconds
 * @returns {string}
 */
function formatDuration(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value <= 0) return '—';
  const total = Math.round(value);
  const minutes = Math.floor(total / 60);
  const remainder = total % 60;
  return `${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`;
}

/**
 * Shifts the project timeline by setting a new cumulative offset in milliseconds.
 * @param {number} offset
 */
function applyGlobalOffset(offset) {
  if (captureActive || recorder.active) {
    toast.warning('Stop Capture mode before changing the global offset.');
    updateGlobalOffsetControls();
    return;
  }
  if (!Number.isFinite(offset)) {
    toast.warning('Enter a valid global offset in milliseconds.');
    updateGlobalOffsetControls();
    return;
  }
  const nextOffset = Math.min(120000, Math.max(-120000, Math.round(offset)));
  if (!state.setGlobalOffset(nextOffset)) {
    toast.error('The global offset could not be applied.');
    updateGlobalOffsetControls();
    return;
  }
  globalOffsetInput.value = String(nextOffset);
}

/** Keeps the global offset field and step buttons in sync with application state. */
function updateGlobalOffsetControls() {
  globalOffsetInput.value = String(state.settings.globalOffsetMs);
  const disabled = captureActive || recorder.active;
  globalOffsetInput.disabled = disabled;
  globalOffsetMinus.disabled = disabled;
  globalOffsetPlus.disabled = disabled;
}

/** Opens the local-media prompt for synchronized lyrics that have no loaded source. */
function showMissingMediaPrompt() {
  const songName = state.lyricsSourceTitle || 'your synchronized lyrics';
  missingMediaMessage.textContent = `No audio loaded. Please open the audio file for ${songName} to preview the lyrics.`;
  modals.open('missingMediaModal');
}

async function startCaptureMode() {
  if (!generatedText[0] || generatedText[0] !== state.tracks[0].lyricsText || state.lines.length === 0) {
    toast.warning('Generate the lyric lines before starting Capture mode.');
    return;
  }
  if (!engine.hasMedia) {
    toast.warning('Open audio or video before starting Capture mode.');
    return;
  }
  lyricsInput.readOnly = true;
  lyricsInput.blur();
  captureActive = true;
  updateWorkflowControls();
  try {
    if (engine.media.paused) await player.togglePlayback();
    if (engine.media.paused) throw new Error('Playback did not start.');
  } catch (error) {
    captureActive = false;
    lyricsInput.readOnly = false;
    toast.error('Capture mode could not start because media playback failed.');
    updateWorkflowControls();
  }
}

function stopCaptureMode() {
  if (!captureActive) return;
  if (recorder.active) recorder.finish();
  captureActive = false;
  lyricsInput.readOnly = false;
  player.stopPlayback();
  updateWorkflowControls();
}

function setFontScale(value) {
  const requestedScale = Number(value) / 100;
  const fontScale = Number.isFinite(requestedScale)
    ? Math.min(1.4, Math.max(0.85, requestedScale))
    : 1;
  document.documentElement.style.setProperty('--ui-font-scale', String(fontScale));
  fontScaleRange.value = String(Math.round(fontScale * 100));
  fontScaleValue.textContent = `${fontScaleRange.value}%`;
  if (state.settings.fontScale !== fontScale) state.updateSettings({ fontScale });
}

function applyAppearanceSettings() {
  const fontScale = Number.isFinite(state.settings.fontScale)
    ? Math.min(1.4, Math.max(0.85, state.settings.fontScale))
    : 1;
  const { playerAtTop } = state.settings;
  document.documentElement.style.setProperty('--ui-font-scale', String(fontScale));
  fontScaleRange.value = String(Math.round(fontScale * 100));
  fontScaleValue.textContent = `${fontScaleRange.value}%`;
  appShell.classList.toggle('player-at-top', playerAtTop);
  togglePlayerPositionBtn.textContent = playerAtTop ? 'Move player to bottom' : 'Move player to top';
  togglePlayerPositionBtn.setAttribute('aria-pressed', String(playerAtTop));
}

function togglePlayerPosition() {
  const playerAtTop = !state.settings.playerAtTop;
  state.updateSettings({ playerAtTop });
  appShell.classList.toggle('player-at-top', playerAtTop);
  togglePlayerPositionBtn.textContent = playerAtTop ? 'Move player to bottom' : 'Move player to top';
  togglePlayerPositionBtn.setAttribute('aria-pressed', String(playerAtTop));
}

/**
 * Runs the interactive guided tour on the first visit only.
 * The tutorial tracks completion in `localStorage` under `hasSeenTutorial`.
 */
function startFirstRunTutorial() {
  window.setTimeout(() => {
    if (modals.isOpen || preview.isOpen) return;
    tutorial.startIfNeeded();
  }, 250);
}

/** @private */
function updateCharCount() {
  const count = lyricsInput.value.length;
  charCount.textContent = `${count.toLocaleString('en-US')} ${count === 1 ? 'character' : 'characters'}`;
}

/* ------------------------------------------------------------------ */
/* Media                                                               */
/* ------------------------------------------------------------------ */

/**
 * Callback after media loads successfully.
 * @param {File} file
 * @param {{persist: boolean, restored: boolean}} options
 */
async function handleMediaLoaded(file, options) {
  void searchLrclibForMedia(file);
  if (!options.persist) {
    await refreshMediaStorageInfo();
    return;
  }

  const result = await saveMediaFile(file);
  if (result.saved) {
    toast.info(`Media saved for the next session (${formatBytes(file.size)}).`);
  } else if (result.reason === 'too-large') {
    toast.info(
      `The media file is ${formatBytes(file.size)}, exceeding the ${formatBytes(MAX_MEDIA_BYTES)} limit. It will not be restored automatically.`,
    );
  } else if (result.reason === 'error') {
    toast.warning('Could not save media to IndexedDB. You can reopen it from disk.');
  }
  await refreshMediaStorageInfo();
}

/** Restores the latest media from IndexedDB when it matches the project. */
async function restoreSavedMedia() {
  const info = await getSavedMediaInfo();
  if (!info) {
    shortcuts.setMediaStorageInfo(null);
    if (state.mediaName) {
      toast.info(`Project restored. Reopen "${state.mediaName}" to synchronize it.`);
    }
    return;
  }
  shortcuts.setMediaStorageInfo(info);

  if (!state.mediaName) {
    // Media is not restored automatically when the project has no associated file.
    return;
  }
  if (info.name !== state.mediaName) {
    toast.info(
      `The project expects "${state.mediaName}". The stored media is a different file; open the expected file manually.`,
    );
    return;
  }

  const saved = await getSavedMedia();
  if (!saved) {
    toast.info(`Reopen "${state.mediaName}" to synchronize it.`);
    return;
  }
  const loaded = await player.openFile(saved.file, { persist: false, restored: true, silent: true });
  if (loaded) {
    toast.success(`Media restored automatically: ${saved.name}`);
  } else {
    toast.info(`Reopen "${state.mediaName}" manually.`);
  }
}

/** @private */
async function refreshMediaStorageInfo() {
  try {
    const info = await getSavedMediaInfo();
    shortcuts.setMediaStorageInfo(info);
  } catch (error) {
    shortcuts.setMediaStorageInfo(null, 'Could not read media storage.');
  }
}

/** @private */
async function handleDeleteSavedMedia() {
  const confirmed = window.confirm(
    'Delete the media stored in this browser? The project and timings will be kept. The audio/video file on disk will not be deleted.',
  );
  if (!confirmed) return;
  const deleted = await deleteSavedMedia();
  if (deleted) {
    toast.success('Stored media deleted from this browser.');
  } else {
    toast.error('Could not delete the stored media.');
  }
  await refreshMediaStorageInfo();
}

/* ------------------------------------------------------------------ */
/* JSON project                                                        */
/* ------------------------------------------------------------------ */

/**
 * Imports a project from a JSON file.
 * @param {File} file
 */
async function handleImportProject(file) {
  if (recorder.active || captureActive) {
    toast.warning('Finish or cancel Capture mode before importing a project.');
    return;
  }

  let project;
  try {
    project = await importProjectFile(file);
  } catch (error) {
    toast.error(error instanceof Error ? error.message : 'Could not import the project.');
    return;
  }

  const confirmed = window.confirm(
    `The current lyrics and timings will be replaced by project "${file.name}". Continue?`,
  );
  if (!confirmed) return;

  const hadMedia = engine.hasMedia;
  const currentMediaName = engine.fileName;
  const currentMediaKind = state.mediaKind;
  const expectedMedia = project.mediaName;

  state.restoreProject(project);
  lyricsInput.value = state.tracks[0].lyricsText;
  generatedText[0] = project.lines.length > 0 ? state.tracks[0].lyricsText : '';
  generatedText[1] = state.tracks[1].lines.length > 0 ? state.tracks[1].lyricsText : '';
  activateTrack(0);
  updateCharCount();
  updateWorkflowControls();
  updateDocumentTitle();

  theme.apply(project.settings.theme, { persist: true, notify: false });
  waveform.refreshTheme();

  if (hadMedia) {
    state.setMedia({ name: currentMediaName, kind: currentMediaKind });
  }

  modals.closeAll();
  toast.success('Project imported successfully.');

  const mediaMatches = hadMedia && currentMediaName === expectedMedia;
  if (expectedMedia && !mediaMatches) {
    toast.info(`This project expects media "${expectedMedia}". Open it to synchronize the project.`);
  }
  autosave.schedule();
}

/* ------------------------------------------------------------------ */
/* Drag and drop                                                       */
/* ------------------------------------------------------------------ */

/** @private */
function bindDragAndDrop() {
  let dragDepth = 0;

  window.addEventListener('dragenter', (event) => {
    if (!event.dataTransfer?.types?.includes('Files')) return;
    event.preventDefault();
    dragDepth += 1;
    document.body.classList.add('is-dragging');
  });

  window.addEventListener('dragover', (event) => {
    if (!event.dataTransfer?.types?.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  });

  window.addEventListener('dragleave', (event) => {
    if (!event.dataTransfer?.types?.includes('Files')) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) document.body.classList.remove('is-dragging');
  });

  window.addEventListener('drop', (event) => {
    if (!event.dataTransfer?.files?.length) return;
    event.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('is-dragging');
    const file = event.dataTransfer.files[0];
    if (!isSupportedMediaFile(file)) {
      toast.error('Drop a supported audio or video file.');
      return;
    }
    if (event.dataTransfer.files.length > 1) {
      toast.info('Only the first dropped audio/video file will be opened.');
    }
    if (captureActive) stopCaptureMode();
    player.openFile(file);
  });
}

/* ------------------------------------------------------------------ */
/* Interface utilities                                                 */
/* ------------------------------------------------------------------ */

/** @private */
function updateDocumentTitle() {
  document.title = state.mediaName ? `${state.mediaName} — ${APP_NAME}` : APP_NAME;
}

// Explicit reference for manual debugging in the browser console.
window.SavarLyrics = {
  state,
  engine,
  player,
  waveform,
  recorder,
  lyricsView,
};
