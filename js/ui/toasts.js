/**
 * Non-blocking toast notifications.
 */

const ICONS = {
  info: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 11v5M12 8h.01" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  success: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="m8 12.5 2.6 2.6L16.5 9" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  warning: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5 21 20H3L12 3.5Z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M12 9v5M12 16.8h.01" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  error: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="m9 9 6 6m0-6-6 6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
};

const MAX_TOASTS = 4;

export class ToastManager {
  /** @param {HTMLElement} container */
  constructor(container) {
    this.container = container;
    /** @type {HTMLElement[]} */
    this.toasts = [];
  }

  /**
   * Displays a toast.
   * @param {string} message
   * @param {'info'|'success'|'warning'|'error'} [type='info']
   * @param {number} [duration=4200] Duration in milliseconds; 0 disables auto-dismiss.
   * @param {Array<{label: string, onClick: () => void}>} [actions]
   * @returns {() => void} Function that closes the toast.
   */
  show(message, type = 'info', duration = 4200, actions = []) {
    const toast = document.createElement('div');
    const safeType = ICONS[type] ? type : 'info';
    toast.className = `toast toast-${safeType}`;
    toast.setAttribute('role', safeType === 'error' ? 'alert' : 'status');

    const icon = document.createElement('span');
    icon.className = 'toast-icon';
    icon.innerHTML = ICONS[safeType];

    const text = document.createElement('span');
    text.className = 'toast-message';
    text.textContent = String(message ?? '');

    const content = document.createElement('div');
    content.className = 'toast-content';
    content.append(text);
    if (actions.length > 0) {
      const actionGroup = document.createElement('div');
      actionGroup.className = 'toast-actions';
      actions.forEach((action) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'toast-action';
        button.textContent = action.label;
        button.addEventListener('click', () => {
          this.dismiss(toast);
          action.onClick();
        });
        actionGroup.append(button);
      });
      content.append(actionGroup);
    }

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'toast-close';
    close.setAttribute('aria-label', 'Close notification');
    close.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

    toast.append(icon, content, close);
    this.container.append(toast);
    this.toasts.push(toast);

    // Remove the oldest toasts synchronously. Dismissing them only schedules a
    // 160 ms removal, so calling dismiss() in this loop would never shrink the
    // array and would freeze the main thread when a fifth toast appears.
    while (this.toasts.length > MAX_TOASTS) {
      const oldest = this.toasts.shift();
      if (!oldest) break;
      oldest.classList.add('is-leaving');
      window.setTimeout(() => oldest.remove(), 160);
    }

    let timer = null;
    const startTimer = () => {
      if (duration > 0) {
        timer = setTimeout(() => this.dismiss(toast), duration);
      }
    };
    const stopTimer = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };

    toast.addEventListener('mouseenter', stopTimer);
    toast.addEventListener('mouseleave', startTimer);
    close.addEventListener('click', () => this.dismiss(toast));
    startTimer();

    return () => this.dismiss(toast);
  }

  /**
   * Displays a toast with persistent action buttons.
   * @param {string} message
   * @param {Array<{label: string, onClick: () => void}>} actions
   * @param {'info'|'success'|'warning'|'error'} [type='info']
   * @returns {() => void} Function that closes the toast.
   */
  showWithActions(message, actions, type = 'info') {
    return this.show(message, type, 0, actions);
  }

  /**
   * Closes a toast with a short animation.
   * @param {HTMLElement} toast
   */
  dismiss(toast) {
    if (!toast || !toast.isConnected || toast.classList.contains('is-leaving')) return;
    toast.classList.add('is-leaving');
    const remove = () => {
      toast.remove();
      this.toasts = this.toasts.filter((item) => item !== toast);
    };
    setTimeout(remove, 160);
  }

  /** @param {string} message */
  info(message) {
    return this.show(message, 'info');
  }

  /** @param {string} message */
  success(message) {
    return this.show(message, 'success');
  }

  /** @param {string} message */
  warning(message) {
    return this.show(message, 'warning');
  }

  /** @param {string} message */
  error(message) {
    return this.show(message, 'error', 6000);
  }
}
