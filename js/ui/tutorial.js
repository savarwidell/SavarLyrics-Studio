/**
 * First-run guided tour and keyboard-accessible spotlight overlay.
 * Uses a single overlay node and requestAnimationFrame throttling so scrolling
 * and resizing never block the interface.
 */

const TUTORIAL_STORAGE_KEY = 'hasSeenTutorial';
const SPOTLIGHT_PADDING = 6;
const CARD_MARGIN = 12;

const TUTORIAL_STEPS = [
  {
    selector: '#openMediaBtn',
    title: 'Open your media',
    body: 'Load your song or video here. SavarLyrics Studio reads its duration and waveform so you can synchronize lyric lines precisely.',
    placement: 'bottom',
  },
  {
    selector: '#lyricsPanel',
    title: 'Paste your lyrics',
    body: 'Paste one lyric line per row in this panel, or use Import Lyrics and Search Lyrics to bring in timed lyrics from a file, LRCLIB, or Unison.',
    placement: 'bottom',
  },
  {
    selector: '#syncPanel',
    title: 'Synchronize the lines',
    body: 'Watch your lines advance here. Start Capture mode, then press your recording key to attach timings to each line while the song plays.',
    placement: 'bottom',
  },
  {
    selector: '#timelineWrap',
    title: 'Fine-tune the timeline',
    body: 'Drag blocks to move them, drag their edges to resize, and press C to cut the active block at the playhead. Use Ctrl+Z to undo any edit.',
    placement: 'top',
  },
  {
    selector: '#previewBtn',
    title: 'Review the preview',
    body: 'Open the full-screen preview to see your synchronized lyrics in action. Press Esc to close it, or Space / K to pause.',
    placement: 'bottom',
  },
];

export class TutorialController {
  /** @param {{onComplete?: () => void}} [options] */
  constructor(options = {}) {
    this.onComplete = options.onComplete || (() => {});

    this.overlay = /** @type {HTMLElement} */ (document.getElementById('tutorialOverlay'));
    this.spotlight = /** @type {HTMLElement} */ (document.getElementById('tutorialSpotlight'));
    this.card = /** @type {HTMLElement} */ (document.getElementById('tutorialCard'));
    this.stepCountEl = /** @type {HTMLElement} */ (document.getElementById('tutorialStepCount'));
    this.titleEl = /** @type {HTMLElement} */ (document.getElementById('tutorialTitle'));
    this.bodyEl = /** @type {HTMLElement} */ (document.getElementById('tutorialBody'));
    this.progressEl = /** @type {HTMLElement} */ (document.getElementById('tutorialProgress'));
    this.backBtn = /** @type {HTMLButtonElement} */ (document.getElementById('tutorialBackBtn'));
    this.nextBtn = /** @type {HTMLButtonElement} */ (document.getElementById('tutorialNextBtn'));
    this.skipBtn = /** @type {HTMLButtonElement} */ (document.getElementById('tutorialSkipBtn'));

    this._open = false;
    this._stepIndex = 0;
    this._previousFocus = null;
    this._positionFrame = 0;
    this._progressDots = [];
    this._prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    this.card.setAttribute('tabindex', '-1');
    this._bindEvents();
  }

  /** @returns {boolean} */
  get isOpen() {
    return this._open;
  }

  /** @private */
  _bindEvents() {
    this.nextBtn.addEventListener('click', () => this.next());
    this.backBtn.addEventListener('click', () => this.back());
    this.skipBtn.addEventListener('click', () => this.finish());

    document.addEventListener('keydown', (event) => {
      if (!this._open) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.finish();
        return;
      }
      if (event.key === 'ArrowRight' || event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        this.next();
        return;
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        event.stopPropagation();
        this.back();
        return;
      }
      if (event.key === 'Tab') {
        this._trapFocus(event);
      }
    }, true);

    const schedulePosition = () => {
      if (!this._open || this._positionFrame) return;
      this._positionFrame = requestAnimationFrame(() => {
        this._positionFrame = 0;
        this._position();
      });
    };
    window.addEventListener('resize', schedulePosition);
    window.addEventListener('scroll', schedulePosition, true);
  }

  /**
   * Starts the tour only when the visitor has not completed it before.
   * @returns {boolean}
   */
  startIfNeeded() {
    try {
      if (localStorage.getItem(TUTORIAL_STORAGE_KEY) === 'true') return false;
    } catch (error) {
      // Storage may be unavailable; still show the helpful tour.
    }
    return this.start();
  }

  /**
   * Starts (or restarts) the tour from the first step.
   * @returns {boolean}
   */
  start() {
    if (this._open) return true;
    this._open = true;
    this._stepIndex = 0;
    this._previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.overlay.hidden = false;
    this.overlay.setAttribute('aria-hidden', 'false');
    document.body.classList.add('tutorial-open');
    this._buildProgress();
    this._renderStep();
    this.card.focus({ preventScroll: true });
    return true;
  }

  /** Advances to the next step or finishes the tour. */
  next() {
    if (!this._open) return;
    if (this._stepIndex >= TUTORIAL_STEPS.length - 1) {
      this.finish();
      return;
    }
    this._stepIndex += 1;
    this._renderStep();
  }

  /** Returns to the previous step. */
  back() {
    if (!this._open || this._stepIndex === 0) return;
    this._stepIndex -= 1;
    this._renderStep();
  }

  /** Completes or dismisses the tour and remembers the choice. */
  finish() {
    if (!this._open) return;
    this._open = false;
    if (this._positionFrame) {
      cancelAnimationFrame(this._positionFrame);
      this._positionFrame = 0;
    }
    this.overlay.hidden = true;
    this.overlay.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('tutorial-open');
    this.progressEl.replaceChildren();
    this._progressDots = [];

    try {
      localStorage.setItem(TUTORIAL_STORAGE_KEY, 'true');
    } catch (error) {
      // The tour can appear again next time when storage is blocked.
    }

    if (this._previousFocus && this._previousFocus.isConnected) {
      this._previousFocus.focus({ preventScroll: true });
    }
    this._previousFocus = null;
    this.onComplete();
  }

  /** @private */
  _buildProgress() {
    this.progressEl.replaceChildren();
    this._progressDots = TUTORIAL_STEPS.map((step, index) => {
      const dot = document.createElement('span');
      dot.title = `Step ${index + 1}: ${step.title}`;
      this.progressEl.append(dot);
      return dot;
    });
  }

  /** @private */
  _renderStep() {
    const step = TUTORIAL_STEPS[this._stepIndex];
    if (!step) return;

    this.stepCountEl.textContent = `Step ${this._stepIndex + 1} of ${TUTORIAL_STEPS.length}`;
    this.titleEl.textContent = step.title;
    this.bodyEl.innerHTML = step.body;
    this.backBtn.disabled = this._stepIndex === 0;
    this.nextBtn.textContent = this._stepIndex === TUTORIAL_STEPS.length - 1 ? 'Finish' : 'Next';

    this._progressDots.forEach((dot, index) => {
      dot.classList.toggle('is-current', index === this._stepIndex);
      dot.classList.toggle('is-complete', index < this._stepIndex);
    });

    const target = document.querySelector(step.selector);
    if (target instanceof HTMLElement) {
      const rect = target.getBoundingClientRect();
      const needsScroll = rect.top < 8 || rect.bottom > window.innerHeight - 8;
      if (needsScroll) {
        target.scrollIntoView({
          block: 'center',
          inline: 'nearest',
          behavior: this._prefersReducedMotion ? 'auto' : 'smooth',
        });
      }
    }

    // Wait one frame so a smooth scroll and layout settle before measuring.
    if (this._positionFrame) cancelAnimationFrame(this._positionFrame);
    this._positionFrame = requestAnimationFrame(() => {
      this._positionFrame = 0;
      this._position();
    });
  }

  /** @private */
  _position() {
    if (!this._open) return;
    const step = TUTORIAL_STEPS[this._stepIndex];
    const target = step ? document.querySelector(step.selector) : null;
    if (!(target instanceof HTMLElement)) return;

    const rect = target.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const spotLeft = Math.max(4, rect.left - SPOTLIGHT_PADDING);
    const spotTop = Math.max(4, rect.top - SPOTLIGHT_PADDING);
    const spotWidth = Math.max(8, Math.min(viewportWidth - 8, rect.width + SPOTLIGHT_PADDING * 2));
    const spotHeight = Math.max(8, Math.min(viewportHeight - 8, rect.height + SPOTLIGHT_PADDING * 2));

    this.spotlight.style.left = `${spotLeft}px`;
    this.spotlight.style.top = `${spotTop}px`;
    this.spotlight.style.width = `${spotWidth}px`;
    this.spotlight.style.height = `${spotHeight}px`;

    const cardRect = this.card.getBoundingClientRect();
    const cardWidth = cardRect.width || 360;
    const cardHeight = cardRect.height || 220;
    const maxLeft = Math.max(8, viewportWidth - cardWidth - 8);
    const centeredLeft = Math.min(
      maxLeft,
      Math.max(8, spotLeft + spotWidth / 2 - cardWidth / 2),
    );

    let top = 0;
    let left = centeredLeft;
    const spaceBelow = viewportHeight - (spotTop + spotHeight);
    const spaceAbove = spotTop;
    const isLargeTarget = spotHeight > viewportHeight * 0.42;

    if (isLargeTarget) {
      // Large panels: dock the card inside the lower-right corner of the screen.
      left = Math.max(8, viewportWidth - cardWidth - 16);
      top = Math.max(8, viewportHeight - cardHeight - 16);
    } else if (spaceBelow >= cardHeight + CARD_MARGIN) {
      top = spotTop + spotHeight + CARD_MARGIN;
    } else if (spaceAbove >= cardHeight + CARD_MARGIN) {
      top = spotTop - cardHeight - CARD_MARGIN;
    } else {
      top = Math.max(8, viewportHeight - cardHeight - 16);
    }

    top = Math.min(Math.max(8, top), Math.max(8, viewportHeight - cardHeight - 8));
    this.card.style.left = `${Math.round(left)}px`;
    this.card.style.top = `${Math.round(top)}px`;

    // Keep the keyboard focus inside the tour card while it is open.
    this.backBtn.tabIndex = 0;
    this.nextBtn.tabIndex = 0;
    this.skipBtn.tabIndex = 0;
  }

  /**
   * Keeps Tab focus inside the tour card.
   * @param {KeyboardEvent} event
   * @private
   */
  _trapFocus(event) {
    const focusable = [this.skipBtn, this.backBtn, this.nextBtn].filter(
      (element) => !element.disabled && element.getClientRects().length > 0,
    );
    if (focusable.length === 0) {
      event.preventDefault();
      this.card.focus({ preventScroll: true });
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;

    if (!this.card.contains(active)) {
      event.preventDefault();
      first.focus({ preventScroll: true });
      return;
    }
    if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus({ preventScroll: true });
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus({ preventScroll: true });
    }
  }
}
