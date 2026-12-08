/**
 * Canvas-rendered waveform.
 * - Audio: offline decoding with the Web Audio API.
 * - Video or fallback: AnalyserNode connected to the HTMLMediaElement.
 * - Lower lane with synchronized segments.
 */

import { SEGMENT_COLORS } from '../config.js';
import { clamp, formatSeconds } from '../utils/time.js';

export class Waveform {
  /**
   * @param {{
   *   waveCanvas: HTMLCanvasElement,
   *   segmentCanvas: HTMLCanvasElement,
   *   messageEl: HTMLElement,
   *   mediaElement: HTMLVideoElement,
   *   getDuration: () => number,
   *   getSegments: () => Array<{start: number|null, end: number|null}>,
   *   getSelectedIndex: () => number,
   *   getSelectedIndices?: () => number[],
   *   onSeek: (seconds: number) => void,
   *   onSegmentEdit?: (index: number, startMs: number, endMs: number) => void,
   *   onSegmentsEdit?: (updates: Array<{index: number, start: number, end: number}>) => void,
   *   onSegmentSelection?: (indices: number[], anchorIndex: number) => void,
   *   onStatus?: (message: string) => void
   * }} options
   */
  constructor(options) {
    this.waveCanvas = options.waveCanvas;
    this.segmentCanvas = options.segmentCanvas;
    this.messageEl = options.messageEl;
    this.mediaElement = options.mediaElement;
    this.getDuration = options.getDuration;
    this.getSegments = options.getSegments;
    this.getSelectedIndex = options.getSelectedIndex;
    this.getSelectedIndices = options.getSelectedIndices || (() => [this.getSelectedIndex()].filter((index) => index >= 0));
    this.onSeek = options.onSeek;
    this.onSegmentEdit = options.onSegmentEdit || (() => {});
    this.onSegmentsEdit = options.onSegmentsEdit || ((updates) => {
      updates.forEach(({ index, start, end }) => this.onSegmentEdit(index, start, end));
    });
    this.onSegmentSelection = options.onSegmentSelection || (() => {});
    this.onStatus = options.onStatus || (() => {});

    this.waveCtx = this.waveCanvas.getContext('2d');
    this.segmentCtx = this.segmentCanvas.getContext('2d');

    this.mode = 'empty';
    this.peaks = null;
    this.duration = 0;
    this.lastTime = 0;
    this.dirty = true;
    this.segmentsDirty = true;
    this._token = 0;
    this._themeKey = '';
    this._colors = null;
    this._draggingWave = false;
    this._dragSegment = null;
    this._selectionAnchor = -1;
    this._segmentDragFrame = 0;
    this._segmentHoverFrame = 0;
    this._waveSeekFrame = 0;
    this._pendingWaveX = null;
    this._pendingHoverX = null;
    this._viewStart = 0;
    this._zoom = 1;
    this._resizeObserver = null;

    this._initEvents();
    this._initResize();
    this._readThemeColors(true);
    this.clear('Open audio or video to view the waveform');
  }

  /** @private */
  _initEvents() {
    this.waveCanvas.addEventListener('pointerdown', (event) => {
      if (!this.duration || event.button !== 0) return;
      event.preventDefault();
      this._draggingWave = true;
      this.waveCanvas.setPointerCapture?.(event.pointerId);
      this.waveCanvas.focus({ preventScroll: true });
      this._seekFromEvent(event, this.waveCanvas);
    });

    this.waveCanvas.addEventListener('pointermove', (event) => {
      if (!this._draggingWave) return;
      this._pendingWaveX = event.clientX;
      if (this._waveSeekFrame) return;
      this._waveSeekFrame = requestAnimationFrame(() => {
        this._waveSeekFrame = 0;
        if (Number.isFinite(this._pendingWaveX)) this._seekFromClientX(this._pendingWaveX, this.waveCanvas);
      });
    });

    const endDrag = (event) => {
      if (!this._draggingWave) return;
      this._draggingWave = false;
      if (this._waveSeekFrame) {
        cancelAnimationFrame(this._waveSeekFrame);
        this._waveSeekFrame = 0;
        if (Number.isFinite(this._pendingWaveX)) this._seekFromClientX(this._pendingWaveX, this.waveCanvas);
      }
      this.waveCanvas.releasePointerCapture?.(event.pointerId);
    };
    this.waveCanvas.addEventListener('pointerup', endDrag);
    this.waveCanvas.addEventListener('pointercancel', endDrag);

    this.segmentCanvas.addEventListener('pointerdown', (event) => this._startSegmentDrag(event));
    this.segmentCanvas.addEventListener('pointermove', (event) => this._moveSegmentPointer(event));
    this.segmentCanvas.addEventListener('pointerup', (event) => this._finishSegmentDrag(event));
    this.segmentCanvas.addEventListener('pointercancel', (event) => this._finishSegmentDrag(event));
    this.segmentCanvas.addEventListener('wheel', (event) => this._handleTimelineWheel(event), { passive: false });
    this.waveCanvas.addEventListener('wheel', (event) => this._handleTimelineWheel(event), { passive: false });
    this.scrollRange = /** @type {HTMLInputElement} */ (document.getElementById('timelineScrollRange'));
    this.fitButton = /** @type {HTMLButtonElement|null} */ (document.getElementById('timelineFitBtn'));
    this.fitButton?.addEventListener('click', () => this.fitToScreen());
    this.scrollRange.addEventListener('input', () => {
      const maxStart = Math.max(0, this.duration - this._visibleDuration());
      this._viewStart = maxStart * (Number(this.scrollRange.value) / 1000);
      this.dirty = true;
      this.segmentsDirty = true;
      this._draw();
    });
  }

  /** @private */
  _startSegmentDrag(event) {
    if (!this.duration || event.button !== 0) return;
    const rect = this.segmentCanvas.getBoundingClientRect();
    const x = clamp(event.clientX - rect.left, 0, rect.width);
    const timeMs = this._timeAtX(x, rect.width) * 1000;
    const toleranceMs = this._visibleDuration() * 1000 * (7 / Math.max(1, rect.width));
    let hit = null;
    let closestEdge = Infinity;

    this.getSegments().forEach((line, index) => {
      if (!Number.isFinite(line.start) || !Number.isFinite(line.end)) return;
      const startDistance = Math.abs(timeMs - line.start);
      const endDistance = Math.abs(timeMs - line.end);
      const inside = timeMs >= line.start - toleranceMs && timeMs <= line.end + toleranceMs;
      if (!inside) return;
      const edgeDistance = Math.min(startDistance, endDistance);
      if (!hit || edgeDistance < closestEdge) {
        hit = { index, line, startDistance, endDistance };
        closestEdge = edgeDistance;
      }
    });

    if (!hit) {
      this._selectionAnchor = -1;
      this.onSegmentSelection([], -1);
      this.onSeek(timeMs / 1000);
      return;
    }

    event.preventDefault();
    this.segmentCanvas.setPointerCapture?.(event.pointerId);
    const previousSelection = this.getSelectedIndices();
    let selection;
    let anchor = this._selectionAnchor;
    if (event.shiftKey) {
      if (anchor < 0) anchor = this.getSelectedIndex() >= 0 ? this.getSelectedIndex() : hit.index;
      const startIndex = Math.min(anchor, hit.index);
      const endIndex = Math.max(anchor, hit.index);
      selection = Array.from({ length: endIndex - startIndex + 1 }, (_, offset) => startIndex + offset);
    } else if (event.ctrlKey || event.metaKey) {
      selection = previousSelection.includes(hit.index)
        ? previousSelection.filter((index) => index !== hit.index)
        : [...previousSelection, hit.index];
      anchor = hit.index;
      this._selectionAnchor = anchor;
    } else if (previousSelection.length > 1 && previousSelection.includes(hit.index)) {
      selection = previousSelection;
    } else {
      selection = [hit.index];
      anchor = hit.index;
      this._selectionAnchor = hit.index;
    }
    this.onSegmentSelection(selection, anchor);
    if (!selection.includes(hit.index)) {
      this.segmentCanvas.releasePointerCapture?.(event.pointerId);
      this.segmentsDirty = true;
      this._draw();
      return;
    }

    // The 7 px hit tolerance can be wider than a short block on a fully zoomed-out
    // timeline. Limit the edge zone to a quarter of the block width so clicking
    // near the center always starts a move instead of resizing a short segment.
    const blockDurationMs = Math.max(1, hit.line.end - hit.line.start);
    const edgeToleranceMs = Math.min(toleranceMs, blockDurationMs * 0.25);
    const mode = Math.min(hit.startDistance, hit.endDistance) <= edgeToleranceMs
      ? hit.startDistance <= hit.endDistance ? 'start' : 'end'
      : 'move';
    const selectedSegments = this.getSegments();
    const entries = selection
      .map((index) => ({ index, start: selectedSegments[index]?.start, end: selectedSegments[index]?.end }))
      .filter(({ start, end }) => Number.isFinite(start) && Number.isFinite(end));
    if (!entries.some(({ index }) => index === hit.index)) return;
    const primary = entries.find(({ index }) => index === hit.index);
    this._dragSegment = {
      index: hit.index,
      mode,
      entries,
      initialStart: Number(primary.start),
      initialEnd: Number(primary.end),
      pointerX: event.clientX,
      currentStart: Number(primary.start),
      currentEnd: Number(primary.end),
      modifierSelection: event.ctrlKey || event.metaKey || event.shiftKey,
      moved: false,
    };
    this.segmentCanvas.style.cursor = mode === 'move' ? 'grabbing' : 'col-resize';
    this._draw();
  }

  /** @private */
  _updateSegmentHover(clientX) {
    const rect = this.segmentCanvas.getBoundingClientRect();
    const x = clamp(clientX - rect.left, 0, rect.width);
    const timeMs = this._timeAtX(x, rect.width) * 1000;
    const toleranceMs = this._visibleDuration() * 1000 * (7 / Math.max(1, rect.width));
    let nearest = null;
    let closest = Infinity;
    const segments = this.getSegments();
    segments.forEach((line, index) => {
      if (!Number.isFinite(line.start) || !Number.isFinite(line.end)) return;
      if (timeMs < line.start - toleranceMs || timeMs > line.end + toleranceMs) return;
      const distance = Math.min(Math.abs(timeMs - line.start), Math.abs(timeMs - line.end));
      if (!nearest || distance < closest) {
        nearest = { index, line };
        closest = distance;
      }
    });
    if (!nearest) {
      this.segmentCanvas.title = 'Click to seek on the timeline';
      this.segmentCanvas.style.cursor = 'pointer';
      return;
    }

    const line = nearest.line;
    const selected = this.getSelectedIndices().includes(nearest.index);
    const blockDurationMs = Math.max(1, line.end - line.start);
    const edgeToleranceMs = Math.min(toleranceMs, blockDurationMs * 0.25);
    const edge = Math.min(Math.abs(timeMs - line.start), Math.abs(timeMs - line.end)) <= edgeToleranceMs;
    const selectionCount = this.getSelectedIndices().length;
    this.segmentCanvas.title = `${formatSeconds(line.start / 1000)} → ${formatSeconds(line.end / 1000)} · ${line.text || `Line ${nearest.index + 1}`}${selected && selectionCount > 1 ? ` · ${selectionCount} blocks selected` : ''}`;
    this.segmentCanvas.style.cursor = edge ? 'col-resize' : 'grab';
  }

  /** @private */
  _moveSegmentPointer(event) {
    if (this._dragSegment) {
      this._dragSegment.pendingX = event.clientX;
      if (this._segmentDragFrame) return;
      this._segmentDragFrame = requestAnimationFrame(() => {
        this._segmentDragFrame = 0;
        this._applySegmentDrag();
      });
      return;
    }

    this._pendingHoverX = event.clientX;
    if (this._segmentHoverFrame) return;
    this._segmentHoverFrame = requestAnimationFrame(() => {
      this._segmentHoverFrame = 0;
      if (Number.isFinite(this._pendingHoverX)) this._updateSegmentHover(this._pendingHoverX);
    });
  }

  /** @private */
  _applySegmentDrag() {
    const drag = this._dragSegment;
    if (!drag || !Number.isFinite(drag.pendingX)) return;
    const rect = this.segmentCanvas.getBoundingClientRect();
    const delta = ((drag.pendingX - drag.pointerX) / Math.max(1, rect.width))
      * this._visibleDuration() * 1000;
    if (Math.abs(delta) < 1) return;
    drag.moved = true;
    const maxTime = this.duration * 1000;
    const threshold = Math.max(20, this._visibleDuration() * 1000 * (8 / Math.max(1, rect.width)));
    const excluded = new Set(drag.entries.map(({ index }) => index));
    let adjustedDelta = delta;
    if (drag.mode === 'move') {
      const candidates = [
        this._snapTime(drag.initialStart + delta, excluded, threshold) - (drag.initialStart + delta),
        this._snapTime(drag.initialEnd + delta, excluded, threshold) - (drag.initialEnd + delta),
      ];
      const snapShift = candidates.sort((a, b) => Math.abs(a) - Math.abs(b))[0];
      if (Math.abs(snapShift) <= threshold) adjustedDelta += snapShift;
      const minStart = Math.min(...drag.entries.map(({ start }) => start));
      const maxEnd = Math.max(...drag.entries.map(({ end }) => end));
      adjustedDelta = clamp(adjustedDelta, -minStart, maxTime - maxEnd);
    } else {
      const pivot = drag.mode === 'start' ? drag.initialStart : drag.initialEnd;
      const snappedPivot = this._snapTime(pivot + delta, excluded, threshold);
      if (Math.abs(snappedPivot - (pivot + delta)) <= threshold) adjustedDelta = snappedPivot - pivot;
      drag.entries.forEach((entry) => {
        if (drag.mode === 'start') adjustedDelta = Math.min(adjustedDelta, entry.end - 100 - entry.start);
        else adjustedDelta = Math.max(adjustedDelta, entry.start + 100 - entry.end);
      });
      if (drag.mode === 'start') adjustedDelta = Math.max(adjustedDelta, -Math.min(...drag.entries.map(({ start }) => start)));
      else adjustedDelta = Math.min(adjustedDelta, maxTime - Math.max(...drag.entries.map(({ end }) => end)));
    }

    drag.currentEntries = drag.entries.map((entry) => ({
      index: entry.index,
      start: Math.round(entry.start + (drag.mode === 'end' ? 0 : adjustedDelta)),
      end: Math.round(entry.end + (drag.mode === 'start' ? 0 : adjustedDelta)),
    }));
    const primaryCurrent = drag.currentEntries.find(({ index }) => index === drag.index);
    drag.currentStart = primaryCurrent.start;
    drag.currentEnd = primaryCurrent.end;
    const line = this.getSegments()[drag.index];
    this.segmentCanvas.title = `${formatSeconds(drag.currentStart / 1000)} → ${formatSeconds(drag.currentEnd / 1000)} · ${line?.text || `Line ${drag.index + 1}`}`;
    this._draw();
  }

  /**
   * Snaps a time to a nearby segment edge or prominent audio peak.
   * @param {number} timeMs
   * @param {number|Set<number>} excludedIndex
   * @param {number} thresholdMs
   * @returns {number}
   * @private
   */
  _snapTime(timeMs, excludedIndex, thresholdMs) {
    let closest = timeMs;
    let distance = thresholdMs;
    this.getSegments().forEach((line, index) => {
      if (excludedIndex instanceof Set ? excludedIndex.has(index) : index === excludedIndex) return;
      [line.start, line.end].forEach((boundary) => {
        if (!Number.isFinite(boundary)) return;
        const nextDistance = Math.abs(boundary - timeMs);
        if (nextDistance < distance) {
          closest = boundary;
          distance = nextDistance;
        }
      });
    });
    if (this.peaks && this.duration > 0) {
      const centerIndex = Math.round((timeMs / 1000 / this.duration) * (this.peaks.length - 1));
      const radius = Math.max(1, Math.ceil((thresholdMs / 1000 / this.duration) * this.peaks.length));
      const from = Math.max(0, centerIndex - radius);
      const to = Math.min(this.peaks.length - 1, centerIndex + radius);
      for (let index = from; index <= to; index += 1) {
        if (this.peaks[index] < 0.78) continue;
        const candidate = (index / (this.peaks.length - 1)) * this.duration * 1000;
        const nextDistance = Math.abs(candidate - timeMs);
        if (nextDistance < distance) {
          closest = candidate;
          distance = nextDistance;
        }
      }
    }
    return closest;
  }

  /** @private */
  _finishSegmentDrag(event) {
    const drag = this._dragSegment;
    if (!drag) return;
    if (this._segmentDragFrame) {
      cancelAnimationFrame(this._segmentDragFrame);
      this._segmentDragFrame = 0;
      this._applySegmentDrag();
    }
    this.segmentCanvas.releasePointerCapture?.(event.pointerId);
    this._dragSegment = null;
    this.segmentCanvas.style.cursor = 'pointer';
    if (drag.moved) this.onSegmentsEdit(drag.currentEntries || []);
    else if (drag.entries.length > 1 && !drag.modifierSelection) this.onSegmentSelection([drag.index], drag.index);
    if (!drag.moved) this.onSeek(drag.initialStart / 1000);
    this._draw();
  }

  /** @private */
  _handleTimelineWheel(event) {
    if (event.ctrlKey && this.duration > 0) {
      event.preventDefault();
      const rect = this.waveCanvas.getBoundingClientRect();
      const anchorX = clamp(event.clientX - rect.left, 0, rect.width);
      const anchorTime = this._timeAtX(anchorX, rect.width);
      const nextZoom = clamp(this._zoom * (event.deltaY < 0 ? 1.25 : 0.8), 1, 32);
      const nextVisibleDuration = this.duration / nextZoom;
      const anchorRatio = rect.width > 0 ? anchorX / rect.width : 0.5;
      this._zoom = nextZoom;
      this._viewStart = clamp(
        anchorTime - anchorRatio * nextVisibleDuration,
        0,
        Math.max(0, this.duration - nextVisibleDuration),
      );
      this._syncScrollRange();
      this.dirty = true;
      this.segmentsDirty = true;
      this._draw();
      return;
    }

    if (this._zoom > 1 && (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY))) {
      event.preventDefault();
      this._viewStart = clamp(
        this._viewStart + ((event.deltaX || event.deltaY) / 100) * this._visibleDuration() * 0.15,
        0,
        Math.max(0, this.duration - this._visibleDuration()),
      );
      this._syncScrollRange();
      this.dirty = true;
      this.segmentsDirty = true;
      this._draw();
    }
  }

  /** @private */
  _visibleDuration() {
    return this.duration > 0 ? this.duration / this._zoom : 0;
  }

  /** @private */
  _syncScrollRange() {
    const maxStart = Math.max(0, this.duration - this._visibleDuration());
    this.scrollRange.hidden = this._zoom <= 1 || maxStart <= 0;
    this.scrollRange.value = String(maxStart > 0 ? Math.round((this._viewStart / maxStart) * 1000) : 0);
  }

  /** @private */
  _timeAtX(x, width) {
    return this._viewStart + (width > 0 ? x / width : 0) * this._visibleDuration();
  }

  /** @private */
  _xAtTime(seconds, width) {
    const visible = this._visibleDuration();
    return visible > 0 ? ((seconds - this._viewStart) / visible) * width : 0;
  }

  /** @private */
  _initResize() {
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', () => this._resize());
      return;
    }
    this._resizeObserver = new ResizeObserver(() => this._resize());
    const target = this.waveCanvas.parentElement || this.waveCanvas;
    this._resizeObserver.observe(target);
  }

  /** @private */
  _resize() {
    const dpr = window.devicePixelRatio || 1;
    const waveRect = this.waveCanvas.getBoundingClientRect();
    const segmentRect = this.segmentCanvas.getBoundingClientRect();
    if (waveRect.width <= 0) return;
    this._setCanvasSize(this.waveCanvas, waveRect, dpr);
    this._setCanvasSize(this.segmentCanvas, segmentRect, dpr);
    this.dirty = true;
    this.segmentsDirty = true;
    this._draw();
  }

  /**
   * Resizes the canvas buffer to the CSS size and device pixel ratio.
   * @param {HTMLCanvasElement} canvas
   * @param {DOMRect} rect
   * @param {number} dpr
   */
  _setCanvasSize(canvas, rect, dpr) {
    const width = Math.max(1, Math.round(rect.width * dpr));
    const height = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
  }

  /**
   * Prepares the waveform when media loads.
   * @param {File} file
   * @param {number} duration
   * @param {boolean} isVideo
   * @returns {Promise<void>}
   */
  async load(file, duration, isVideo) {
    const token = ++this._token;
    this.duration = Number.isFinite(duration) ? duration : 0;
    this.peaks = null;
    this.dirty = true;
    this.mode = 'loading';
    this._showMessage(isVideo ? 'Preparing live waveform…' : 'Generating waveform…', false);
    this.onStatus('Preparing waveform…');
    this.lastTime = 0;
    this._draw();

    let audioContext = null;
    let shouldDecode = false;
    if (!isVideo && file.size <= 150 * 1024 * 1024) {
      try {
        audioContext = this._ensureAudioContext();
        const estimatedDecodedBytes = duration * (audioContext.sampleRate || 44100) * 8;
        shouldDecode = estimatedDecodedBytes <= 256 * 1024 * 1024;
      } catch (error) {
        shouldDecode = false;
      }
    }
    if (shouldDecode) {
      try {
        const arrayBuffer = await file.arrayBuffer();
        if (token !== this._token) return;
        const audioBuffer = await audioContext.decodeAudioData(arrayBuffer);
        if (token !== this._token) return;
        const peaks = await this._computePeaks(audioBuffer, token);
        if (token !== this._token || !peaks) return;
        this.peaks = peaks;
        this.mode = 'decoded';
        this._hideMessage();
        this.onStatus('Waveform decoded');
        this.dirty = true;
        this._draw();
        return;
      } catch (error) {
        if (token !== this._token) return;
        // Silently fall back to the live waveform.
      }
    }

    try {
      this._ensureLiveGraph();
      if (token !== this._token) return;
      this.mode = 'live';
      this._hideMessage();
      this.onStatus(isVideo ? 'Live waveform (video)' : 'Live waveform');
      this.dirty = true;
      this._draw();
    } catch (error) {
      if (token !== this._token) return;
      this.mode = 'error';
      this._showMessage('Could not generate the waveform. Use the seek bar.', true);
      this.onStatus('Waveform unavailable');
      this.dirty = true;
      this._draw();
    }
  }

  /**
   * Draws the waveform and segment lane.
   * @param {number} currentTime
   * @param {boolean} [force=false]
   */
  render(currentTime = 0, force = false) {
    const timeChanged = currentTime !== this.lastTime;
    this.lastTime = currentTime;
    if (!force && this.mode !== 'live' && !this.dirty && !timeChanged) return;
    this._draw();
  }

  /** Marks the waveform for redrawing on the next frame. */
  markDirty() {
    this.dirty = true;
    this.segmentsDirty = true;
  }

  /** Resets zoom and horizontal navigation so the full media duration is visible. */
  fitToScreen() {
    this._zoom = 1;
    this._viewStart = 0;
    this._syncScrollRange();
    this.dirty = true;
    this.segmentsDirty = true;
    this._draw();
  }

  /**
   * Clears the waveform.
   * @param {string} [message]
   */
  clear(message = 'Open audio or video to view the waveform') {
    this._token += 1;
    this.mode = 'empty';
    this.peaks = null;
    this.duration = 0;
    this.lastTime = 0;
    this.dirty = true;
    this.segmentsDirty = true;
    this._showMessage(message, false);
    this.onStatus('No media');
    this._draw();
  }

  /**
   * Updates the known duration in case it changes after metadata loads.
   * @param {number} duration
   */
  setDuration(duration) {
    this.duration = Number.isFinite(duration) ? duration : 0;
    this._zoom = 1;
    this._viewStart = 0;
    this._syncScrollRange();
    this.dirty = true;
    this.segmentsDirty = true;
  }

  /** Resumes the AudioContext if the browser suspended it. */
  resumeAudioContext() {
    if (this.audioContext && this.audioContext.state === 'suspended') {
      this.audioContext.resume().catch(() => {});
    }
  }

  /** Refreshes the palette after a theme change. */
  refreshTheme() {
    this._readThemeColors(true);
    this.dirty = true;
    this.segmentsDirty = true;
    this._draw();
  }

  /** @private */
  _ensureAudioContext() {
    if (this.audioContext) return this.audioContext;
    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) throw new Error('Web Audio API no disponible.');
    this.audioContext = new AudioCtor();
    return this.audioContext;
  }

  /** @private */
  _ensureLiveGraph() {
    const context = this._ensureAudioContext();
    if (!this.mediaSource) {
      this.mediaSource = context.createMediaElementSource(this.mediaElement);
      this.analyser = context.createAnalyser();
      this.analyser.fftSize = 2048;
      this.analyser.smoothingTimeConstant = 0.72;
      this._liveData = new Uint8Array(this.analyser.fftSize);
      this.mediaSource.connect(this.analyser);
      this.analyser.connect(context.destination);
    }
    if (context.state === 'suspended') {
      context.resume().catch(() => {});
    }
    return this.analyser;
  }

  /**
   * Calculates normalized peaks from an AudioBuffer.
   * @param {AudioBuffer} audioBuffer
   * @param {number} token
   * @returns {Promise<Float32Array|null>}
   * @private
   */
  async _computePeaks(audioBuffer, token) {
    const bucketCount = 1400;
    const rawPeaks = new Float32Array(bucketCount);
    const channel = audioBuffer.getChannelData(0);
    return new Promise((resolve) => {
      let offset = 0;
      const processChunk = () => {
        if (token !== this._token) {
          resolve(null);
          return;
        }
        const limit = Math.min(channel.length, offset + 120000);
        for (; offset < limit; offset += 1) {
          const bucket = Math.min(bucketCount - 1, Math.floor((offset / channel.length) * bucketCount));
          const value = Math.abs(channel[offset]);
          if (value > rawPeaks[bucket]) rawPeaks[bucket] = value;
        }
        if (offset < channel.length) {
          requestAnimationFrame(processChunk);
          return;
        }

        let maxPeak = 0;
        for (let i = 0; i < bucketCount; i += 1) {
          if (rawPeaks[i] > maxPeak) maxPeak = rawPeaks[i];
        }
        const peaks = new Float32Array(bucketCount);
        if (maxPeak > 0) {
          const denominator = Math.log(10);
          for (let i = 0; i < bucketCount; i += 1) {
            peaks[i] = Math.log1p((rawPeaks[i] / maxPeak) * 9) / denominator;
          }
        }
        resolve(peaks);
      };
      requestAnimationFrame(processChunk);
    });
  }

  /** @private */
  _readThemeColors(force = false) {
    const themeKey = `${document.documentElement.dataset.theme || 'dark'}-${window.devicePixelRatio || 1}`;
    if (!force && this._themeKey === themeKey) return;
    this._themeKey = themeKey;
    const styles = getComputedStyle(document.documentElement);
    const read = (name) => styles.getPropertyValue(name).trim();
    this._colors = {
      accent: read('--accent') || '#007acc',
      accentHover: read('--accent-hover') || '#1177bb',
      text: read('--text-primary') || '#d4d4d4',
      muted: read('--text-muted') || '#858585',
      grid: read('--wave-grid') || 'rgba(212,212,212,0.11)',
      unplayed: read('--wave-unplayed') || 'rgba(212,212,212,0.33)',
      laneBg: read('--bg-active') || '#37373d',
      selected: read('--selection') || '#264f78',
      error: read('--error') || '#f48771',
    };
  }

  /** @private */
  _draw() {
    this._readThemeColors();
    const dpr = window.devicePixelRatio || 1;
    const waveRect = this.waveCanvas.getBoundingClientRect();
    const segmentRect = this.segmentCanvas.getBoundingClientRect();
    if (waveRect.width <= 0) return;
    this._setCanvasSize(this.waveCanvas, waveRect, dpr);
    this._setCanvasSize(this.segmentCanvas, segmentRect, dpr);

    const w = waveRect.width;
    const h = waveRect.height;
    const ctx = this.waveCtx;
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    this._drawGrid(ctx, w, h);

    if (this.mode === 'decoded' && this.peaks) {
      this._drawDecodedWave(ctx, w, h);
    } else if (this.mode === 'live') {
      this._drawLiveWave(ctx, w, h);
    } else if (this.mode === 'empty' || this.mode === 'error') {
      this._drawFlatLine(ctx, w, h);
    }

    if (this.mode !== 'empty' && this.duration > 0) {
      this._drawPlayhead(ctx, w, h);
    }

    if (this.segmentsDirty || this._dragSegment) {
      this._drawSegments(segmentRect.width, segmentRect.height, dpr);
      this.segmentsDirty = false;
    }
    this.dirty = false;
  }

  /** @private */
  _drawGrid(ctx, w, h) {
    ctx.save();
    ctx.strokeStyle = this._colors.grid;
    ctx.lineWidth = 1;
    for (let i = 1; i < 10; i += 1) {
      const x = Math.round((w / 10) * i) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(0, h / 2 + 0.5);
    ctx.lineTo(w, h / 2 + 0.5);
    ctx.stroke();
    ctx.restore();
  }

  /** @private */
  _drawFlatLine(ctx, w, h) {
    ctx.save();
    ctx.strokeStyle = this._colors.unplayed;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();
    ctx.restore();
  }

  /** @private */
  _drawDecodedWave(ctx, w, h) {
    const peaks = this.peaks;
    const barWidth = Math.max(1.4, Math.min(2.2, w / 700));
    const gap = 1;
    const step = barWidth + gap;
    const center = h / 2;
    const maxAmplitude = h * 0.44;
    const progressX = this.duration > 0
      ? clamp((this.lastTime - this._viewStart) / this._visibleDuration(), 0, 1) * w
      : 0;

    ctx.save();
    for (let x = 0; x < w; x += step) {
      const time = this._timeAtX(x, w);
      const index = Math.min(peaks.length - 1, Math.max(0, Math.floor((time / this.duration) * peaks.length)));
      const amplitude = Math.max(0.045, peaks[index]) * maxAmplitude;
      ctx.fillStyle = x <= progressX ? this._colors.accent : this._colors.unplayed;
      ctx.fillRect(x, center - amplitude, barWidth, amplitude * 2);
    }
    ctx.restore();
  }

  /** @private */
  _drawLiveWave(ctx, w, h) {
    const analyser = this.analyser;
    const center = h / 2;
    const amplitude = h * 0.4;
    const progressX = this.duration > 0
      ? clamp((this.lastTime - this._viewStart) / this._visibleDuration(), 0, 1) * w
      : 0;

    ctx.save();
    if (analyser) {
      const data = this._liveData || new Uint8Array(analyser.fftSize);
      analyser.getByteTimeDomainData(data);

      const drawLine = (color, clipWidth) => {
        ctx.save();
        if (clipWidth !== null) {
          ctx.beginPath();
          ctx.rect(0, 0, clipWidth, h);
          ctx.clip();
        }
        ctx.beginPath();
        for (let i = 0; i < data.length; i += 1) {
          const x = (i / (data.length - 1)) * w;
          const value = (data[i] - 128) / 128;
          const y = center + value * amplitude;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.35;
        ctx.lineJoin = 'round';
        ctx.stroke();
        ctx.restore();
      };

      drawLine(this._colors.unplayed, null);
      if (progressX > 0) drawLine(this._colors.accent, progressX);
    } else {
      this._drawFlatLine(ctx, w, h);
    }
    ctx.restore();
  }

  /** @private */
  _drawPlayhead(ctx, w, h) {
    const ratio = this.duration > 0
      ? clamp((this.lastTime - this._viewStart) / this._visibleDuration(), 0, 1)
      : 0;
    const x = Math.round(ratio * w) + 0.5;
    ctx.save();
    ctx.strokeStyle = this._colors.accent;
    ctx.lineWidth = 1.2;
    ctx.shadowColor = this._colors.accent;
    ctx.shadowBlur = 4;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Draws segment blocks in the lower lane.
   * @param {number} w
   * @param {number} h
   * @param {number} dpr
   * @private
   */
  _drawSegments(w, h, dpr) {
    const ctx = this.segmentCtx;
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    ctx.save();
    ctx.fillStyle = this._colors.laneBg;
    ctx.globalAlpha = 0.55;
    this._roundRect(ctx, 0, 0, w, h, 3);
    ctx.fill();
    ctx.restore();

    if (this.duration <= 0) {
      ctx.save();
      ctx.fillStyle = this._colors.muted;
      ctx.font = '9px Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.globalAlpha = 0.7;
      ctx.fillText('Segments', w / 2, h / 2 + 0.5);
      ctx.restore();
      return;
    }

    const segments = this.getSegments();
    const selectedIndices = new Set(this.getSelectedIndices());
    segments.forEach((line, index) => {
      if (!Number.isFinite(line.start) || !Number.isFinite(line.end)) return;
      const drag = this._dragSegment?.currentEntries?.find((entry) => entry.index === index)
        || this._dragSegment?.entries?.find((entry) => entry.index === index);
      const start = drag ? drag.start : line.start;
      const end = drag ? drag.end : line.end;
      const x = this._xAtTime(start / 1000, w);
      const endX = this._xAtTime(end / 1000, w);
      if (endX < 0 || x > w) return;
      const visibleX = Math.max(0, x);
      const width = Math.max(2.5, Math.min(w, endX) - visibleX);
      const color = SEGMENT_COLORS[index % SEGMENT_COLORS.length];
      const isSelected = selectedIndices.has(index);

      ctx.save();
      ctx.fillStyle = color;
      ctx.globalAlpha = isSelected ? 0.98 : 0.78;
      this._roundRect(ctx, visibleX, 1.5, width, h - 3, 2);
      ctx.fill();

      if (isSelected) {
        ctx.globalAlpha = 1;
        ctx.strokeStyle = '#fff36a';
        ctx.lineWidth = 1.5;
        this._roundRect(ctx, visibleX + 0.75, 2, Math.max(1, width - 1.5), h - 4, 2);
        ctx.stroke();
      }

      if (width > 22 && h >= 20) {
        ctx.globalAlpha = 0.95;
        ctx.fillStyle = '#ffffff';
        ctx.font = '10px Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(index + 1), visibleX + width / 2, h / 2 + 0.5);
      }
      ctx.restore();
    });

    if (this.duration > 0) {
      const playheadX = Math.round(clamp((this.lastTime - this._viewStart) / this._visibleDuration(), 0, 1) * w) + 0.5;
      ctx.save();
      ctx.strokeStyle = this._colors.text;
      ctx.globalAlpha = 0.8;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(playheadX, 0);
      ctx.lineTo(playheadX, h);
      ctx.stroke();
      ctx.restore();
    }
  }

  /** @private */
  _roundRect(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }

  /** @private */
  _seekFromEvent(event, canvas) {
    if (!this.duration) return;
    this._seekFromClientX(event.clientX, canvas);
  }

  /** @private */
  _seekFromClientX(clientX, canvas) {
    if (!this.duration) return;
    const rect = canvas.getBoundingClientRect();
    const x = clamp(clientX - rect.left, 0, rect.width);
    this.onSeek(this._timeAtX(x, rect.width));
  }

  /** @private */
  _showMessage(message, isError) {
    this.messageEl.textContent = message;
    this.messageEl.classList.toggle('is-error', Boolean(isError));
    this.messageEl.hidden = false;
  }

  /** @private */
  _hideMessage() {
    this.messageEl.hidden = true;
  }

  /**
   * Accessible text for the current position.
   * @param {number} seconds
   * @returns {string}
   */
  static describeTime(seconds) {
    return formatSeconds(seconds);
  }
}
