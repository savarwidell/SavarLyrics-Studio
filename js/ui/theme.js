/**
 * Dark/light theme management with localStorage persistence.
 */

import { STORAGE_KEYS } from '../config.js';

export class ThemeManager {
  /**
   * @param {{button?: HTMLButtonElement, onChange?: (theme: 'dark'|'light') => void}} [options]
   */
  constructor(options = {}) {
    this.root = document.documentElement;
    this.button = options.button || null;
    this.onChange = options.onChange || (() => {});
    this.current = 'dark';
  }

  /** Initializes the theme from localStorage or the value already applied. */
  init() {
    let saved = null;
    try {
      saved = localStorage.getItem(STORAGE_KEYS.theme);
    } catch (error) {
      saved = null;
    }
    const initial = saved === 'light' || saved === 'dark'
      ? saved
      : this.root.dataset.theme === 'light'
        ? 'light'
        : 'dark';
    this.apply(initial, { persist: false, notify: false });
  }

  /**
   * Applies a theme.
   * @param {'dark'|'light'} theme
   * @param {{persist?: boolean, notify?: boolean}} [options]
   */
  apply(theme, options = {}) {
    const normalized = theme === 'light' ? 'light' : 'dark';
    const { persist = true, notify = true } = options;
    this.root.dataset.theme = normalized;
    this.current = normalized;

    if (persist) {
      try {
        localStorage.setItem(STORAGE_KEYS.theme, normalized);
      } catch (error) {
        // The visual preference remains available for this session.
      }
    }

    if (this.button) {
      this.button.setAttribute(
        'aria-label',
        normalized === 'dark' ? 'Switch to light theme' : 'Switch to dark theme',
      );
      this.button.setAttribute(
        'title',
        normalized === 'dark'
          ? 'Switch to light theme (Ctrl+Alt+T)'
          : 'Switch to dark theme (Ctrl+Alt+T)',
      );
    }

    if (notify) this.onChange(normalized);
  }

  /**
   * Toggles between dark and light themes.
   * @returns {'dark'|'light'}
   */
  toggle() {
    const next = this.current === 'dark' ? 'light' : 'dark';
    this.apply(next);
    return next;
  }
}
