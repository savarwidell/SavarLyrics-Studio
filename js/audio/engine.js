/**
 * HTMLMediaElement-based playback engine.
 * Controls loading, transport, speed, volume, and position.
 */

import { clamp } from '../utils/time.js';
import { getMediaKind, isSupportedMediaFile } from '../config.js';

export class MediaEngine {
  /**
   * @param {HTMLVideoElement} mediaElement Element used for both audio and video.
   */
  constructor(mediaElement) {
    this.media = mediaElement;
    this.file = null;
    this.fileName = '';
    this.kind = 'audio';
    this.objectUrl = '';
    this.ready = false;
    this._loadToken = 0;
  }

  /** @returns {number} */
  get duration() {
    const value = this.media.duration;
    return Number.isFinite(value) && value > 0 ? value : 0;
  }

  /** @returns {number} */
  get currentTime() {
    return Number.isFinite(this.media.currentTime) ? this.media.currentTime : 0;
  }

  /** @returns {boolean} */
  get hasMedia() {
    return this.ready && Boolean(this.media.currentSrc || this.media.src);
  }

  /**
   * Captures the current time in integer milliseconds.
   * @returns {number}
   */
  getCurrentTimeMs() {
    return Math.round(this.currentTime * 1000);
  }

  /**
   * Loads an audio or video file.
   * @param {File} file
   * @returns {Promise<{duration: number, kind: 'audio'|'video'}>}
   */
  async load(file) {
    if (!file) throw new Error('No file was selected.');
    if (!isSupportedMediaFile(file)) {
      throw new Error('The file does not appear to be a supported audio or video format.');
    }

    const token = ++this._loadToken;
    this.pause();
    this.ready = false;
    this.file = file;
    this.fileName = file.name || 'media';
    this.kind = getMediaKind(file);

    const previousUrl = this.objectUrl;
    this.objectUrl = URL.createObjectURL(file);
    this.media.src = this.objectUrl;
    this.media.load();

    try {
      await new Promise((resolve, reject) => {
        let timeoutId = null;

        const cleanup = () => {
          this.media.removeEventListener('loadedmetadata', onLoaded);
          this.media.removeEventListener('error', onError);
          if (timeoutId) clearTimeout(timeoutId);
        };

        const onLoaded = () => {
          cleanup();
          resolve();
        };

        const onError = () => {
          cleanup();
          const code = this.media.error ? ` (code ${this.media.error.code})` : '';
          reject(new Error(`Could not decode the file${code}.`));
        };

        this.media.addEventListener('loadedmetadata', onLoaded, { once: true });
        this.media.addEventListener('error', onError, { once: true });
        timeoutId = setTimeout(() => {
          cleanup();
          reject(new Error('Media loading took too long. Check the file.'));
        }, 25000);
      });

      if (token !== this._loadToken) {
        throw new Error('Loading was cancelled by another file.');
      }

      this.ready = true;
      // Revoke the previous URL only after the new source has loaded.
      if (previousUrl) URL.revokeObjectURL(previousUrl);
      return { duration: this.duration, kind: this.kind };
    } catch (error) {
      if (token === this._loadToken) {
        this.ready = false;
        this.media.removeAttribute('src');
        this.media.load();
        URL.revokeObjectURL(this.objectUrl);
        this.objectUrl = '';
      }
      throw error;
    }
  }

  /**
   * Starts playback.
   * @returns {Promise<void>}
   */
  async play() {
    if (!this.hasMedia) throw new Error('Open an audio or video file first.');
    await this.media.play();
  }

  /** Pauses playback. */
  pause() {
    if (!this.media.paused) this.media.pause();
  }

  /**
   * Toggles playback.
   * @returns {Promise<boolean>} Whether playback is active afterward.
   */
  async togglePlay() {
    if (this.media.paused) {
      await this.play();
      return true;
    }
    this.pause();
    return false;
  }

  /** Stops playback and returns to the beginning. */
  stop() {
    this.pause();
    try {
      this.media.currentTime = 0;
    } catch (error) {
      // Some browsers reject currentTime before metadata is available.
    }
  }

  /**
   * Seeks to a time in seconds.
   * @param {number} seconds
   * @returns {boolean}
   */
  seekTo(seconds) {
    if (!this.hasMedia) return false;
    const duration = this.duration;
    const target = clamp(Number(seconds) || 0, 0, duration || 0);
    try {
      this.media.currentTime = target;
      return true;
    } catch (error) {
      return false;
    }
  }

  /**
   * Seeks relative to the current position in seconds.
   * @param {number} deltaSeconds
   * @returns {boolean}
   */
  seekBy(deltaSeconds) {
    return this.seekTo(this.currentTime + deltaSeconds);
  }

  /**
   * Changes playback speed.
   * @param {number} rate
   */
  setRate(rate) {
    const safeRate = clamp(Number(rate) || 1, 0.25, 4);
    this.media.playbackRate = safeRate;
    this.media.defaultPlaybackRate = safeRate;
  }

  /**
   * Changes the volume (0 to 1).
   * @param {number} volume
   */
  setVolume(volume) {
    this.media.volume = clamp(Number(volume) || 0, 0, 1);
  }

  /** Releases the current object URL. */
  release() {
    this.pause();
    try {
      this.media.removeAttribute('src');
      this.media.load();
    } catch (error) {
      // Ignore cleanup errors.
    }
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = '';
    }
    this.ready = false;
    this.file = null;
  }
}
