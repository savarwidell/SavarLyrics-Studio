/**
 * Player controller: transport, settings, waveform, and visual state.
 */

import { formatKeyLabel, isSupportedMediaFile } from '../config.js';
import { findActiveLineIndex } from '../lyrics/model.js';
import { renderFormattedText } from '../utils/formatted-text.js';
import { formatSeconds, formatTimestamp } from '../utils/time.js';

export class PlayerController {
  /**
   * @param {{
   *   state: import('../core/state.js').AppState,
   *   engine: import('../audio/engine.js').MediaEngine,
   *   waveform: import('../audio/waveform.js').Waveform,
   *   recorder: import('../audio/recorder.js').Recorder,
   *   toast: import('./toasts.js').ToastManager,
   *   onMediaLoaded?: (file: File, options: {persist: boolean, restored: boolean}) => void,
   *   onMissingMedia?: () => void
   * }} options
   */
  constructor(options) {
    this.state = options.state;
    this.engine = options.engine;
    this.waveform = options.waveform;
    this.recorder = options.recorder;
    this.toast = options.toast;
    this.onMediaLoaded = options.onMediaLoaded || (() => {});
    this.onMissingMedia = options.onMissingMedia || (() => {});

    this.mediaElement = /** @type {HTMLVideoElement} */ (document.getElementById('mediaElement'));
    this.playBtn = /** @type {HTMLButtonElement} */ (document.getElementById('playBtn'));
    this.stopBtn = /** @type {HTMLButtonElement} */ (document.getElementById('stopBtn'));
    this.seekRange = /** @type {HTMLInputElement} */ (document.getElementById('seekRange'));
    this.speedSelect = /** @type {HTMLSelectElement} */ (document.getElementById('speedSelect'));
    this.volumeRange = /** @type {HTMLInputElement} */ (document.getElementById('volumeRange'));
    this.recordMode = /** @type {HTMLSelectElement} */ (document.getElementById('recordMode'));
    this.activeKey = /** @type {HTMLElement} */ (document.getElementById('activeKey'));
    this.autoAdvanceToggle = /** @type {HTMLInputElement} */ (document.getElementById('autoAdvanceToggle'));
    this.currentTimeEl = /** @type {HTMLElement} */ (document.getElementById('currentTime'));
    this.durationTimeEl = /** @type {HTMLElement} */ (document.getElementById('durationTime'));
    this.recordingIndicator = /** @type {HTMLElement} */ (document.getElementById('recordingIndicator'));
    this.recordingElapsed = /** @type {HTMLElement} */ (document.getElementById('recordingElapsed'));
    this.mediaNameEl = /** @type {HTMLElement} */ (document.getElementById('mediaName'));
    this.mediaMetaEl = /** @type {HTMLElement} */ (document.getElementById('mediaMeta'));
    this.mediaThumb = /** @type {HTMLElement} */ (document.getElementById('mediaThumb'));
    this.waveformStatus = /** @type {HTMLElement} */ (document.getElementById('waveformStatus'));
    this.waveformCanvas = /** @type {HTMLCanvasElement} */ (document.getElementById('waveformCanvas'));
    this.artworkEl = /** @type {HTMLImageElement} */ (document.getElementById('playerArtwork'));
    this.liveLyricsEl = /** @type {HTMLElement} */ (document.getElementById('playerLyrics'));
    this.liveLyricsInner = /** @type {HTMLElement} */ (document.getElementById('playerLyricsInner'));
    this.liveLyricsTrackOne = /** @type {HTMLElement} */ (document.getElementById('playerLyricsTrackOne'));
    this.liveLyricsTrackTwo = /** @type {HTMLElement} */ (document.getElementById('playerLyricsTrackTwo'));
    this.albumMetadata = null;
    this._artworkToken = 0;

    this._isSeekingRange = false;
    this._loopId = null;
    this._lastDisplayedMs = -1;
    this._lastTickAt = 0;
    this._liveLyricsKey = '';
    this._liveLyricsTimer = null;
    this._reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

    this._bindEvents();
    this._bindState();
    this._applySettingsToControls();
    this._updateTransportState();
    this._updateTime(0);
    this._updateLiveLyrics(0);
  }

  /** @private */
  _bindEvents() {
    this.playBtn.addEventListener('click', () => {
      this.togglePlayback();
    });
    this.stopBtn.addEventListener('click', () => {
      this.stopPlayback();
    });

    this.seekRange.addEventListener('pointerdown', () => {
      this._isSeekingRange = true;
    });
    const endSeeking = () => {
      this._isSeekingRange = false;
    };
    this.seekRange.addEventListener('pointerup', endSeeking);
    this.seekRange.addEventListener('pointercancel', endSeeking);
    this.seekRange.addEventListener('change', endSeeking);
    this.seekRange.addEventListener('input', () => {
      if (this.recorder.active) {
        // Seeking is locked while recording.
        this._syncSeekRange();
        return;
      }
      if (!this.engine.hasMedia || !this.engine.duration) return;
      const ratio = Number(this.seekRange.value) / 1000;
      this.engine.seekTo(ratio * this.engine.duration);
      this._updateTime(this.engine.currentTime);
    });

    this.speedSelect.addEventListener('change', () => {
      const speed = Number(this.speedSelect.value);
      this.state.updateSettings({ speed });
      this.engine.setRate(speed);
    });

    this.volumeRange.addEventListener('input', () => {
      const volume = Number(this.volumeRange.value) / 100;
      this.state.updateSettings({ volume });
      this.engine.setVolume(volume);
    });

    this.recordMode.addEventListener('change', () => {
      if (this.recorder.active) {
        this.recordMode.value = this.state.settings.mode;
        this.toast.warning('Finish recording before changing modes.');
        return;
      }
      this.state.setMode(this.recordMode.value === 'toggle' ? 'toggle' : 'hold');
    });

    this.autoAdvanceToggle.addEventListener('change', () => {
      this.state.updateSettings({ autoAdvance: this.autoAdvanceToggle.checked });
    });

    this.mediaElement.addEventListener('loadedmetadata', () => {
      this._handleMetadata();
    });
    this.mediaElement.addEventListener('seeked', () => {
      const time = this.engine.currentTime;
      this.waveform.render(time, true);
      this._updateTime(time);
      this._updateLiveLyrics(time);
    });
    this.mediaElement.addEventListener('play', () => {
      this.playBtn.classList.add('is-playing');
      this.playBtn.setAttribute('aria-label', 'Pause');
      this.waveform.resumeAudioContext();
      this._startLoop();
    });
    this.mediaElement.addEventListener('pause', () => {
      this.playBtn.classList.remove('is-playing');
      this.playBtn.setAttribute('aria-label', 'Play');
      if (!this.recorder.active) this._stopLoop();
    });
    this.mediaElement.addEventListener('ended', () => {
      this.playBtn.classList.remove('is-playing');
      this.playBtn.setAttribute('aria-label', 'Play');
      if (!this.recorder.active) this._stopLoop();
    });
    this.mediaElement.addEventListener('error', () => {
      if (!this.engine.hasMedia) return;
      this.waveformStatus.textContent = 'Media playback error';
      this.toast.error('Media playback encountered an error.');
    });
  }

  /** @private */
  _bindState() {
    this.state.subscribe((detail) => {
      if (detail.reason === 'settings') {
        this._applySettingsToControls();
      }
      if (detail.reason === 'restore') {
        this._applySettingsToControls();
        this._updateTransportState();
      }
      if (detail.reason === 'lyrics') this._updateTransportState();
      if (detail.reason === 'recording') {
        this._updateTransportState();
        if (this.recorder.active) this._startLoop();
        else {
          this._hideRecordingIndicator();
          if (this.mediaElement.paused) this._stopLoop();
        }
      }
      if (detail.reason === 'times' || detail.reason === 'lyrics' || detail.reason === 'selection' || detail.reason === 'history' || detail.reason === 'restore') {
        this.waveform.markDirty();
        this.waveform.render(this.engine.currentTime, true);
        this._updateLiveLyrics(this.engine.currentTime);
      }
      if (detail.reason === 'track-cleared') {
        this._updateLiveLyrics(this.engine.currentTime);
      }
      if (detail.reason === 'media') {
        this._updateMediaLabels();
        this._updateLiveLyrics(this.engine.currentTime);
      }
    });
  }

  /** @private */
  _applySettingsToControls() {
    const { settings } = this.state;
    this.recordMode.value = settings.mode;
    this.activeKey.textContent = formatKeyLabel(settings.recordKeys[settings.mode]);
    this.speedSelect.value = String(settings.speed);
    this.volumeRange.value = String(Math.round(settings.volume * 100));
    this.autoAdvanceToggle.checked = settings.autoAdvance;
    this.engine.setRate(settings.speed);
    this.engine.setVolume(settings.volume);
  }

  /**
   * Opens an audio or video file.
   * @param {File} file
   * @param {{persist?: boolean, restored?: boolean, silent?: boolean}} [options]
   * @returns {Promise<boolean>}
   */
  async openFile(file, options = {}) {
    const { persist = true, restored = false, silent = false } = options;
    if (!file) return false;
    if (!isSupportedMediaFile(file)) {
      this.toast.error('Unsupported format. Use MP3, WAV, OGG, M4A, MP4, WebM, and similar formats.');
      return false;
    }

    this._artworkToken += 1;
    this.albumMetadata = null;
    this.artworkEl.hidden = true;
    this.artworkEl.removeAttribute('src');
    if (this.recorder.active) {
      this.recorder.cancel(true);
    }

    this.waveformStatus.textContent = 'Loading media…';
    this.playBtn.disabled = true;
    this.stopBtn.disabled = true;
    this.seekRange.disabled = true;

    try {
      const result = await this.engine.load(file);
      const isVideo = result.kind === 'video';
      this.mediaThumb.classList.toggle('is-video', isVideo);
      this.state.setMedia({ name: file.name || 'media', kind: result.kind });
      this.albumMetadata = null;
      this.artworkEl.hidden = true;
      this.artworkEl.removeAttribute('src');
      this.engine.setRate(this.state.settings.speed);
      this.engine.setVolume(this.state.settings.volume);
      this.waveform.setDuration(result.duration);
      this._handleMetadata();
      this._updateTime(0);

      // Prepare the waveform in the background so playback is not delayed.
      this.waveform
        .load(file, result.duration, isVideo)
        .catch(() => {
          this.waveformStatus.textContent = 'Waveform unavailable';
        });

      if (!silent) {
        this.toast.success(
          restored ? `Media restored: ${file.name}` : `Media loaded: ${file.name}`,
        );
      }
      this.onMediaLoaded(file, { persist, restored });
      this._lookupArtwork(file);
      return true;
    } catch (error) {
      this.engine.release();
      this.state.setMedia({ name: '', kind: 'audio' });
      this.mediaThumb.classList.remove('is-video');
      this.waveform.clear('Media could not be loaded');
      this.waveformStatus.textContent = 'Media failed to load';
      this._updateTransportState();
      this.toast.error(error instanceof Error ? error.message : 'Could not load media.');
      return false;
    }
  }

  /** @private */
  _handleMetadata() {
    const duration = this.engine.duration;
    this.durationTimeEl.textContent = formatSeconds(duration);
    this._updateTransportState();
    this.seekRange.max = '1000';
    this._updateMediaLabels();
    this._updateTime(this.engine.currentTime);
    this._updateLiveLyrics(this.engine.currentTime);
  }

  /** @private */
  _updateMediaLabels() {
    const hasMedia = this.engine.hasMedia;
    const name = this.state.mediaName;
    if (hasMedia) {
      this.mediaNameEl.textContent = this.albumMetadata?.title || name || 'Untitled media';
      const kindLabel = this.state.mediaKind === 'video' ? 'Video' : 'Audio';
      const artist = this.albumMetadata?.artist;
      this.mediaMetaEl.textContent = `${artist ? `${artist} · ` : ''}${kindLabel} · ${formatSeconds(this.engine.duration)}`;
    } else if (name) {
      this.mediaNameEl.textContent = name;
      this.mediaMetaEl.textContent = 'Reopen this file to synchronize';
    } else {
      this.mediaNameEl.textContent = 'No media open';
      this.mediaMetaEl.textContent = 'Open an MP3, WAV, MP4, WebM…';
    }
  }

  async _lookupArtwork(file) {
    const token = ++this._artworkToken;
    if (this.state.mediaKind !== 'audio') return;
    const query = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
    if (!query) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 6500);
    try {
      const response = await fetch(`https://itunes.apple.com/search?entity=song&limit=1&term=${encodeURIComponent(query)}`, {
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`Artwork search failed (${response.status}).`);
      const data = await response.json();
      const result = Array.isArray(data.results) ? data.results[0] : null;
      if (token !== this._artworkToken || !result) return;
      const imageUrl = typeof result.artworkUrl100 === 'string'
        ? result.artworkUrl100.replace(/100x100bb/, '600x600bb')
        : '';
      this.albumMetadata = {
        title: typeof result.trackName === 'string' ? result.trackName : query,
        artist: typeof result.artistName === 'string' ? result.artistName : '',
        artworkUrl: imageUrl,
      };
      if (imageUrl) {
        this.artworkEl.src = imageUrl;
        this.artworkEl.hidden = false;
      }
      this._updateMediaLabels();
      this.state.dispatchEvent(new CustomEvent('change', { detail: { reason: 'artwork' } }));
    } catch (error) {
      if (error?.name !== 'AbortError') console.warn('Album artwork lookup failed:', error);
    } finally {
      window.clearTimeout(timeout);
    }
  }

  /** @private */
  _updateTransportState() {
    this.mediaElement.classList.toggle('is-audio', this.state.mediaKind !== 'video');
    this._updateMediaLabels();
    const hasMedia = this.engine.hasMedia;
    const hasLyrics = this.state.lines.some((line) => line.text.trim());
    const isRecording = this.state.recordingIndex !== -1;
    this.playBtn.disabled = !hasMedia && !hasLyrics;
    this.stopBtn.disabled = !hasMedia || isRecording;
    this.seekRange.disabled = !hasMedia || isRecording;
    this.seekRange.title = this.state.recordingIndex !== -1
      ? 'Seeking is locked while recording'
      : '';
  }

  /** @private */
  _syncSeekRange() {
    const duration = this.engine.duration;
    const ratio = duration > 0 ? Math.min(Math.max(this.engine.currentTime / duration, 0), 1) : 0;
    this.seekRange.value = String(Math.round(ratio * 1000));
  }

  /**
   * Toggles playback and reports errors to the user.
   * @returns {Promise<boolean>}
   */
  async togglePlayback() {
    if (!this.engine.hasMedia) {
      this.onMissingMedia();
      return false;
    }
    try {
      const playing = await this.engine.togglePlay();
      return playing;
    } catch (error) {
      this.toast.error('Could not play the file. Check its format.');
      return false;
    }
  }

  /** Stops playback and returns to the beginning. */
  stopPlayback() {
    if (!this.engine.hasMedia) return;
    this.engine.stop();
    this._updateTime(0);
    this._updateLiveLyrics(0);
  }

  /** @private */
  _startLoop() {
    if (this._loopId !== null || !this.engine.hasMedia) return;
    const loop = () => {
      if (!this.engine.hasMedia || (this.mediaElement.paused && !this.recorder.active)) {
        this._loopId = null;
        return;
      }
      this._loopId = requestAnimationFrame(loop);
      this._tick();
    };
    this._loopId = requestAnimationFrame(loop);
  }

  /** @private */
  _stopLoop() {
    if (this._loopId === null) return;
    cancelAnimationFrame(this._loopId);
    this._loopId = null;
  }

  /** @private */
  _tick() {
    const now = performance.now();
    if (now - this._lastTickAt < 33) return;
    this._lastTickAt = now;
    if (!this.engine.hasMedia) {
      this._hideRecordingIndicator();
      return;
    }
    const time = this.engine.currentTime;
    this.waveform.render(time);
    this._updateTime(time);
    this._updateLiveLyrics(time);

    if (this.state.recordingIndex !== -1 && this.recorder.active) {
      this.recordingIndicator.hidden = false;
      this.recordingElapsed.textContent = formatTimestamp(this.recorder.getElapsedMs());
    } else {
      this._hideRecordingIndicator();
    }
  }

  /** @private */
  _hideRecordingIndicator() {
    if (!this.recordingIndicator.hidden) {
      this.recordingIndicator.hidden = true;
      this.recordingElapsed.textContent = '00:00.000';
    }
  }

  /**
   * Updates the live lyric strip with the line that is active right now.
   * Track 2 uses the same line index as Track 1, matching how timings are
   * shared between the two tracks.
   * @param {number} [seconds]
   * @private
   */
  _updateLiveLyrics(seconds = this.engine.currentTime) {
    const primaryLines = this.state.tracks[0]?.lines || this.state.lines;
    const secondaryLines = this.state.tracks[1]?.lines || [];
    const time = Number.isFinite(seconds) ? seconds : 0;
    const hasTimedLyrics = primaryLines.some(
      (line) => Number.isFinite(line.start) && Number.isFinite(line.end),
    );
    const activeIndex = hasTimedLyrics ? findActiveLineIndex(primaryLines, time) : -1;
    const primaryText = activeIndex >= 0 ? String(primaryLines[activeIndex]?.text ?? '').trim() : '';
    const secondaryText = activeIndex >= 0 ? String(secondaryLines[activeIndex]?.text ?? '').trim() : '';

    let placeholder = '';
    if (!this.engine.hasMedia) {
      placeholder = 'Open media to display live lyrics.';
    } else if (!hasTimedLyrics) {
      placeholder = 'No synchronized lyrics yet.';
    } else if (activeIndex === -1) {
      placeholder = '…';
    }

    const isEmpty = !primaryText && !secondaryText;
    const key = `${activeIndex}\u0000${primaryText}\u0000${secondaryText}\u0000${isEmpty ? placeholder : ''}`;
    if (key === this._liveLyricsKey) return;
    this._liveLyricsKey = key;

    if (this._liveLyricsTimer !== null) {
      window.clearTimeout(this._liveLyricsTimer);
      this._liveLyricsTimer = null;
    }

    const render = () => {
      this._renderLiveLyrics(primaryText, secondaryText, isEmpty ? placeholder : '');
    };

    if (this._reducedMotion?.matches) {
      this.liveLyricsInner.classList.remove('is-fading');
      render();
      return;
    }

    // Fade the old line out for a moment, then swap and fade the new one back in.
    this.liveLyricsInner.classList.add('is-fading');
    this._liveLyricsTimer = window.setTimeout(() => {
      this._liveLyricsTimer = null;
      render();
      this.liveLyricsInner.classList.remove('is-fading');
    }, 120);
  }

  /**
   * Writes the live lyric DOM once a line change has been committed.
   * @param {string} primaryText
   * @param {string} secondaryText
   * @param {string} placeholder
   * @private
   */
  _renderLiveLyrics(primaryText, secondaryText, placeholder) {
    const primary = primaryText || placeholder;
    this.liveLyricsTrackOne.hidden = !primary;
    this.liveLyricsTrackOne.replaceChildren();
    if (primary) renderFormattedText(this.liveLyricsTrackOne, primary);

    this.liveLyricsTrackTwo.hidden = !secondaryText;
    this.liveLyricsTrackTwo.replaceChildren();
    if (secondaryText) renderFormattedText(this.liveLyricsTrackTwo, secondaryText);

    this.liveLyricsEl.classList.toggle('is-empty', !primaryText && !secondaryText);
  }

  /**
   * Updates timings, the slider, and accessibility text.
   * @param {number} seconds
   * @private
   */
  _updateTime(seconds) {
    const ms = Math.round(seconds * 1000);
    if (ms !== this._lastDisplayedMs) {
      this.currentTimeEl.textContent = formatTimestamp(Math.max(0, ms));
      this._lastDisplayedMs = ms;
    }

    const duration = this.engine.duration;
    const ratio = duration > 0 ? Math.min(Math.max(seconds / duration, 0), 1) : 0;
    if (!this._isSeekingRange) {
      this.seekRange.value = String(Math.round(ratio * 1000));
    }

    const valueText = formatTimestamp(Math.max(0, ms));
    this.seekRange.setAttribute('aria-valuetext', valueText);
    if (this.waveformCanvas) {
      this.waveformCanvas.setAttribute('aria-valuemax', String(Math.round(duration)));
      this.waveformCanvas.setAttribute('aria-valuenow', String(Math.round(seconds)));
      this.waveformCanvas.setAttribute('aria-valuetext', valueText);
    }
  }

  /**
   * Updates the external waveform status text.
   * @param {string} text
   */
  setWaveformStatus(text) {
    this.waveformStatus.textContent = text;
  }
}
