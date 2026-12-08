/**
 * Central modal manager: opening, closing, Escape, focus, and focus trapping.
 */

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

export class ModalManager {
  /**
   * @param {{onOpen?: (id: string) => void, onClose?: (id: string) => void}} [options]
   */
  constructor(options = {}) {
    /** @type {HTMLElement|null} */
    this.current = null;
    /** @type {HTMLElement|null} */
    this.previousFocus = null;
    this.onOpen = options.onOpen || (() => {});
    this.onClose = options.onClose || (() => {});
    this._bindEvents();
  }

  /** @private */
  _bindEvents() {
    document.addEventListener('click', (event) => {
      const target = /** @type {HTMLElement} */ (event.target);
      const closeTrigger = target.closest?.('[data-modal-close]');
      if (closeTrigger && this.current && this.current.contains(closeTrigger)) {
        event.preventDefault();
        this.close();
      }
    });

    document.addEventListener('keydown', (event) => {
      if (!this.current) return;
      if (event.key === 'Escape') {
        // This handler is skipped when a key-capture listener stops propagation.
        event.preventDefault();
        this.close();
        return;
      }
      if (event.key === 'Tab') {
        this._trapFocus(event);
      }
    });
  }

  /**
   * Opens a modal by ID.
   * @param {string} id
   * @returns {boolean}
   */
  open(id) {
    const modal = document.getElementById(id);
    if (!modal) return false;
    if (this.current === modal) return true;
    if (this.current) this._closeCurrent(false);

    this.previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.current = modal;
    modal.classList.add('is-open');
    modal.setAttribute('aria-hidden', 'false');
    document.body.classList.add('modal-open');
    this.onOpen(id);

    const initial = modal.querySelector('[autofocus]');
    const focusable = this._getFocusable(modal);
    const target = initial instanceof HTMLElement ? initial : focusable[0] || modal;
    if (target === modal && !modal.hasAttribute('tabindex')) {
      modal.setAttribute('tabindex', '-1');
    }
    requestAnimationFrame(() => target.focus({ preventScroll: true }));
    return true;
  }

  /**
   * Closes the active modal.
   * @returns {boolean}
   */
  close() {
    if (!this.current) return false;
    const id = this.current.id;
    this._closeCurrent(true);
    this.onClose(id);
    return true;
  }

  /**
   * Closes all modals.
   */
  closeAll() {
    if (this.current) this.close();
  }

  /** @returns {boolean} */
  get isOpen() {
    return Boolean(this.current);
  }

  /** @returns {string|null} */
  get currentId() {
    return this.current ? this.current.id : null;
  }

  /**
   * Closes the modal without restoring focus (internal use).
   * @param {boolean} restoreFocus
   * @private
   */
  _closeCurrent(restoreFocus) {
    if (!this.current) return;
    const modal = this.current;
    modal.classList.remove('is-open');
    modal.setAttribute('aria-hidden', 'true');
    this.current = null;
    document.body.classList.remove('modal-open');
    if (restoreFocus && this.previousFocus && this.previousFocus.isConnected) {
      this.previousFocus.focus({ preventScroll: true });
    }
    this.previousFocus = null;
  }

  /**
   * Keeps focus within the modal.
   * @param {KeyboardEvent} event
   * @private
   */
  _trapFocus(event) {
    if (!this.current) return;
    const focusable = this._getFocusable(this.current);
    if (focusable.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;

    if (!this.current.contains(active)) {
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

  /**
   * Visible focusable elements within a container.
   * @param {HTMLElement} container
   * @returns {HTMLElement[]}
   * @private
   */
  _getFocusable(container) {
    return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter((element) => {
      if (!(element instanceof HTMLElement)) return false;
      if (element.hasAttribute('hidden')) return false;
      if (element.getAttribute('aria-hidden') === 'true') return false;
      const style = getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      return element.getClientRects().length > 0;
    });
  }
}
