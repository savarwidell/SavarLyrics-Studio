/**
 * Full-screen synchronized lyrics preview.
 * Does not modify timings; it only reads application state and playback time.
 */

import { findActiveLineIndex, findUpcomingLineIndex } from '../lyrics/model.js';
import { renderFormattedText } from '../utils/formatted-text.js';

// Highlight the next line slightly before its timestamp so the CSS transition
// finishes right as the singer starts.
const ACTIVE_LEAD_SECONDS = 0.15;
const RENDER_INTERVAL_MS = 33;
const WINDOW_BEFORE = 3;
const WINDOW_AFTER = 3;

export class PreviewController {
  /**
   * @param {{
   *   state: import('../core/state.js').AppState,
   *   engine: import('../audio/engine.js').MediaEngine,
   *   player: import('./player.js').PlayerController,
   *   recorder: import('../audio/recorder.js').Recorder,
   *   isCaptureActive?: () => boolean,
   *   modals: import('./modals.js').ModalManager,
   *   toast: import('./toasts.js').ToastManager,
   *   onMissingMedia?: () => void
   * }} options
   */
  constructor({ state, engine, player, recorder, modals, toast, isCaptureActive = () => false, onMissingMedia = () => {} }) {
    this.state = state;
    this.engine = engine;
    this.player = player;
    this.recorder = recorder;
    this.modals = modals;
    this.toast = toast;
    this.isCaptureActive = isCaptureActive;
    this.onMissingMedia = onMissingMedia;

    this.overlay = /** @type {HTMLElement} */ (document.getElementById('previewOverlay'));
    this.canvas = /** @type {HTMLCanvasElement} */ (document.getElementById('previewCanvas'));
    this.linesEl = /** @type {HTMLElement} */ (document.getElementById('previewLines'));
    this.trackContainers = [
      /** @type {HTMLElement} */ (document.getElementById('previewTrackOne')),
      /** @type {HTMLElement} */ (document.getElementById('previewTrackTwo')),
    ];
    this.emptyEl = /** @type {HTMLElement} */ (document.getElementById('previewEmpty'));
    this.playBtn = /** @type {HTMLButtonElement} */ (document.getElementById('previewPlayBtn'));
    this.closeBtn = /** @type {HTMLButtonElement} */ (document.getElementById('previewCloseBtn'));
    this.mediaNameEl = /** @type {HTMLElement} */ (document.getElementById('previewMediaName'));
    this.previewArtwork = /** @type {HTMLImageElement} */ (document.getElementById('previewArtwork'));
    this.artworkPlaceholder = /** @type {HTMLElement} */ (document.getElementById('previewArtworkPlaceholder'));
    this.trackTitleEl = /** @type {HTMLElement} */ (document.getElementById('previewTrackTitle'));
    this.trackArtistEl = /** @type {HTMLElement} */ (document.getElementById('previewTrackArtist'));

    this._open = false;
    this._rafId = null;
    this._previousFocus = null;
    this._signature = '';
    this._lineElements = new Map();
    this._needsRebuild = false;
    this._lastTickAt = 0;
    this._lastPlaying = null;

    this._bindEvents();
    this.state.subscribe((detail) => {
      if (!this._open) return;
      if (['lyrics', 'times', 'history', 'restore', 'media', 'artwork'].includes(detail.reason)) {
        this._needsRebuild = true;
        this._updateMediaContext();
      }
      if (['restore', 'track-cleared'].includes(detail.reason)) {
        this._needsRebuild = true;
      }
    });
  }

  /** @returns {boolean} */
  get isOpen() {
    return this._open;
  }

  /** @private */
  _bindEvents() {
    this.closeBtn.addEventListener('click', () => this.close());
    this.linesEl.addEventListener('click', (event) => {
      const target = event.target instanceof HTMLElement ? event.target.closest('.preview-line') : null;
      if (!(target instanceof HTMLElement)) return;
      const index = Number(target.dataset.index);
      const line = this.state.lines[index];
      if (!line || !Number.isFinite(line.start)) return;
      this.engine.seekTo(line.start / 1000);
      if (this.engine.media.paused) this.player.togglePlayback();
      this._updatePlayButton();
    });
    this.playBtn.addEventListener('click', () => {
      this.player.togglePlayback();
    });

    this.engine.media.addEventListener('play', () => this._updatePlayButton());
    this.engine.media.addEventListener('pause', () => this._updatePlayButton());
    this.engine.media.addEventListener('ended', () => this._updatePlayButton());

    document.addEventListener('keydown', (event) => {
      if (!this._open || event.key !== 'Tab') return;
      const focusable = [this.playBtn, this.closeBtn];
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !focusable.includes(active))) {
        event.preventDefault();
        last.focus({ preventScroll: true });
      } else if (!event.shiftKey && (active === last || !focusable.includes(active))) {
        event.preventDefault();
        first.focus({ preventScroll: true });
      }
    });

    window.addEventListener('resize', () => {
      if (!this._open) return;
      this._resizeCanvas();
    });
  }

  /**
   * Opens the preview.
   * @returns {boolean}
   */
  open() {
    if (!this.engine.hasMedia) {
      this.onMissingMedia();
      return false;
    }
    if (this.recorder.active) {
      this.toast.warning('Finish or cancel recording before opening the preview.');
      return false;
    }
    if (this.isCaptureActive()) {
      this.toast.warning('Stop Capture mode before opening the preview.');
      return false;
    }
    if (this._open) return true;

    this.modals.closeAll();
    this._previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this._open = true;
    this.overlay.hidden = false;
    this.overlay.setAttribute('aria-hidden', 'false');
    document.body.classList.add('preview-open');
    this._updateMediaContext();
    this._lastPlaying = null;
    this._updatePlayButton();
    this._resizeCanvas();
    this._needsRebuild = true;
    this._signature = '';

    if (this.engine.media.paused) {
      this.player.togglePlayback();
    }

    this.closeBtn.focus({ preventScroll: true });
    this._startLoop();
    return true;
  }

  /** Closes the preview. */
  close() {
    if (!this._open) return;
    this._open = false;
    if (this._rafId !== null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    this.overlay.hidden = true;
    this.overlay.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('preview-open');
    const ctx = this.canvas.getContext('2d');
    if (ctx) ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.trackContainers.forEach((container) => container.replaceChildren());
    this._lineElements.clear();
    this._signature = '';
    if (this._previousFocus && this._previousFocus.isConnected) {
      this._previousFocus.focus({ preventScroll: true });
    }
    this._previousFocus = null;
  }

  /** @private */
  _updateMediaContext() {
    const isVideo = this.state.mediaKind === 'video';
    this.overlay.classList.toggle('has-video', isVideo);
    const metadata = this.player.albumMetadata;
    this.mediaNameEl.textContent = this.state.mediaName || 'No media';
    this.trackTitleEl.textContent = metadata?.title || this.state.mediaName || 'No media open';
    this.trackArtistEl.textContent = metadata?.artist || 'Album artwork and artist details appear here when available.';
    if (metadata?.artworkUrl) {
      this.previewArtwork.src = metadata.artworkUrl;
      this.previewArtwork.hidden = false;
      this.artworkPlaceholder.hidden = true;
    } else {
      this.previewArtwork.hidden = true;
      this.previewArtwork.removeAttribute('src');
      this.artworkPlaceholder.hidden = false;
    }
  }

  /** @private */
  _updatePlayButton() {
    const playing = !this.engine.media.paused && !this.engine.media.ended;
    if (this._lastPlaying === playing) return;
    this._lastPlaying = playing;
    this.playBtn.classList.toggle('is-playing', playing);
    this.playBtn.setAttribute('aria-label', playing ? 'Pause preview' : 'Play preview');
  }

  /** @private */
  _startLoop() {
    if (this._rafId !== null) cancelAnimationFrame(this._rafId);
    const frame = () => {
      if (!this._open) return;
      this._rafId = requestAnimationFrame(frame);
      this._tick();
    };
    this._rafId = requestAnimationFrame(frame);
  }

  /** @private */
  _tick() {
    const now = performance.now();
    if (now - this._lastTickAt < RENDER_INTERVAL_MS) return;
    this._lastTickAt = now;

    const time = this.engine.currentTime;
    const leadTime = time + ACTIVE_LEAD_SECONDS;
    const active = findActiveLineIndex(this.state.lines, leadTime);
    const next = active === -1 ? findUpcomingLineIndex(this.state.lines, leadTime) : -1;
    const center = this._resolveCenter(active, next, time);
    const secondaryLines = this.state.tracks[1]?.lines || [];
    const hasSecondary = secondaryLines.some((line) => String(line.text ?? '').trim());
    const signature = `${active}|${center}|${this.state.lines.length}|${hasSecondary ? 1 : 0}|${this._needsRebuild ? Date.now() : 'same'}`;

    if (this._needsRebuild || this._signature !== signature) {
      this._buildLineWindow(center);
      this._signature = `${active}|${center}|${this.state.lines.length}|${hasSecondary ? 1 : 0}|same`;
      this._needsRebuild = false;
    }

    this._drawVideoFrame();
    this._updatePlayButton();
  }

  /**
   * Center of the visible line window.
   * @param {number} active
   * @param {number} next
   * @param {number} time
   * @returns {number}
   * @private
   */
  _resolveCenter(active, next, time) {
    if (active !== -1) return active;
    if (next !== -1) return next;
    const timeMs = time * 1000;
    let nearest = -1;
    let nearestStart = -Infinity;
    this.state.lines.forEach((line, index) => {
      if (Number.isFinite(line.start) && line.start <= timeMs && line.start > nearestStart) {
        nearest = index;
        nearestStart = line.start;
      }
    });
    if (nearest !== -1) return nearest;
    return this.state.selectedIndex >= 0 ? this.state.selectedIndex : 0;
  }

  /**
   * Builds the visible lines around the center.
   * @param {number} center
   * @private
   */
  _buildLineWindow(center) {
    const { lines } = this.state;
    const timedCount = lines.filter(
      (line) => Number.isFinite(line.start) && Number.isFinite(line.end),
    ).length;

    this.linesEl.hidden = timedCount === 0;
    this.emptyEl.hidden = timedCount !== 0;

    if (timedCount === 0) {
      this.trackContainers.forEach((container) => container.replaceChildren());
      this._lineElements.clear();
      return;
    }

    const start = Math.max(0, center - WINDOW_BEFORE);
    let windowStart = start;
    const windowSize = WINDOW_BEFORE + WINDOW_AFTER + 1;
    const end = Math.min(lines.length, windowStart + windowSize);
    if (end - windowStart < windowSize) {
      windowStart = Math.max(0, end - windowSize);
    }

    const leadTime = this.engine.currentTime + ACTIVE_LEAD_SECONDS;
    const active = findActiveLineIndex(lines, leadTime);
    const next = active === -1 ? findUpcomingLineIndex(lines, leadTime) : -1;
    this._buildLineWindowRange(windowStart, end, active, next);
  }

  /**
   * Renders the given index range around the active center.
   *
   * Both track containers use `display: contents`, so their line elements
   * become cells of a single CSS grid. Each line gets an explicit row based on
   * its index. That keeps line N of Track 1 horizontally aligned with line N of
   * Track 2 even when one track has fewer lines or one side wraps.
   * @param {number} start
   * @param {number} end
   * @param {number} active
   * @param {number} next
   * @private
   */
  _buildLineWindowRange(start, end, active, next) {
    const secondaryTrack = this.state.tracks[1];
    const hasSecondary = Boolean(
      secondaryTrack?.lines?.some((line) => String(line.text ?? '').trim()),
    );

    this.linesEl.classList.toggle('is-dual', hasSecondary);
    this.linesEl.classList.toggle('is-single', !hasSecondary);

    const visibleKeys = new Set();
    this.trackContainers.forEach((container, trackIndex) => {
      const track = this.state.tracks[trackIndex];
      const visible = trackIndex === 0 || hasSecondary;
      container.hidden = !visible;

      if (!visible) {
        container.replaceChildren();
        return;
      }

      let insertionPoint = container.firstElementChild;

      for (let index = start; index < end; index += 1) {
        const line = track?.lines[index];
        if (!line || !String(line.text ?? '').trim()) continue;
        const key = `${trackIndex}:${index}`;
        visibleKeys.add(key);
        const isTimed = Number.isFinite(line.start) && Number.isFinite(line.end);
        let row = this._lineElements.get(key);
        if (!row) {
          row = document.createElement('div');
          row.className = 'preview-line';
          this._lineElements.set(key, row);
        }
        row.dataset.index = String(index);
        row.dataset.track = String(trackIndex);
        row.className = 'preview-line';
        if (index === active) row.classList.add('is-active');
        else if (index === next) row.classList.add('is-upcoming');
        else if (active !== -1 && index < active) row.classList.add('is-past');
        else if (Math.abs(index - active) <= 2 || (active === -1 && Math.abs(index - next) <= 2)) {
          row.classList.add('is-near');
        }
        if (!isTimed) row.classList.add('is-untimed');

        // Explicit placement is what keeps both tracks aligned row for row.
        row.style.gridColumn = hasSecondary ? String(trackIndex + 1) : '1';
        row.style.gridRow = String(index - start + 1);

        let text = row.querySelector('.preview-text');
        if (!(text instanceof HTMLElement)) {
          text = document.createElement('span');
          text.className = 'preview-text';
          row.append(text);
        }
        if (text.dataset.sourceText !== line.text) {
          text.replaceChildren();
          renderFormattedText(text, line.text);
          text.dataset.sourceText = line.text;
        }
        // className is reset on every rebuild, so re-apply the long-line state
        // on each pass instead of only when the text changes.
        row.classList.toggle('is-long', line.text.replace(/<\/?[bi]>/g, '').length > 50);

        if (row === insertionPoint) {
          insertionPoint = insertionPoint.nextElementSibling;
        } else {
          container.insertBefore(row, insertionPoint);
        }
      }
    });
    for (const [key, row] of this._lineElements) {
      if (!visibleKeys.has(key)) {
        row.remove();
        this._lineElements.delete(key);
      }
    }
  }

  /** @private */
  _resizeCanvas() {
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(this.overlay.clientWidth * dpr));
    const height = Math.max(1, Math.round(this.overlay.clientHeight * dpr));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
  }

  /** @private */
  _drawVideoFrame() {
    if (this.state.mediaKind !== 'video') return;
    const video = this.engine.media;
    if (!video.videoWidth || video.readyState < 2) return;
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.max(1, Math.round(this.overlay.clientWidth * dpr));
    const ch = Math.max(1, Math.round(this.overlay.clientHeight * dpr));
    if (this.canvas.width !== cw || this.canvas.height !== ch) {
      this.canvas.width = cw;
      this.canvas.height = ch;
    }
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    const scale = Math.max(cw / video.videoWidth, ch / video.videoHeight);
    const dw = video.videoWidth * scale;
    const dh = video.videoHeight * scale;
    const dx = (cw - dw) / 2;
    const dy = (ch - dh) / 2;
    ctx.clearRect(0, 0, cw, ch);
    try {
      ctx.drawImage(video, dx, dy, dw, dh);
    } catch (error) {
      // The frame may not be available immediately.
    }
  }
}
