/**
 * Rendering and actions for the lyrics line list.
 * Uses DocumentFragment to rebuild large lists without blocking the interface.
 */

import { formatSegment, formatTimestamp } from '../utils/time.js';
import { renderFormattedText } from '../utils/formatted-text.js';

export class LyricsView {
  /**
   * @param {{
   *   state: import('../core/state.js').AppState,
   *   engine: import('../audio/engine.js').MediaEngine,
   *   toast: import('./toasts.js').ToastManager,
   *   listEl: HTMLElement,
   *   emptyEl: HTMLElement,
   *   lyricsStatsEl: HTMLElement,
   *   syncStatsEl: HTMLElement,
   *   validationEl: HTMLElement
   * }} options
   */
  constructor(options) {
    this.state = options.state;
    this.engine = options.engine;
    this.toast = options.toast;
    this.listEl = options.listEl;
    this.emptyEl = options.emptyEl;
    this.lyricsStatsEl = options.lyricsStatsEl;
    this.syncStatsEl = options.syncStatsEl;
    this.validationEl = options.validationEl;

    this._lastSelected = -2;
    this._renderToken = 0;

    this._bindEvents();
    this.state.subscribe((detail) => {
      const relevant = ['lyrics', 'times', 'selection', 'recording', 'history', 'restore', 'track-cleared'];
      if (!relevant.includes(detail.reason)) return;
      if (detail.reason === 'selection') {
        this._updateSelection();
        return;
      }
      this.render();
    });
    this.render();
  }

  /** @private */
  _updateSelection() {
    const previous = this.listEl.querySelector('.line-row.is-selected');
    previous?.classList.remove('is-selected');
    previous?.setAttribute('aria-current', 'false');
    const selected = this.listEl.querySelector(`.line-row[data-index="${this.state.selectedIndex}"]`);
    selected?.classList.add('is-selected');
    selected?.setAttribute('aria-current', 'true');
    this._lastSelected = this.state.selectedIndex;
    this._scrollSelectedIntoView();
  }

  /** @private */
  _bindEvents() {
    this.listEl.addEventListener('click', (event) => {
      const target = /** @type {HTMLElement} */ (event.target);
      const row = target.closest('.line-row');
      if (!row) return;
      const index = Number(row.dataset.index);
      if (!Number.isInteger(index)) return;

      if (this.state.recordingIndex !== -1) {
        this.toast.warning('Finish recording before changing lines.');
        return;
      }

      const actionButton = target.closest('[data-action]');
      if (actionButton) {
        event.preventDefault();
        this.state.select(index);
        this._handleAction(/** @type {HTMLElement} */ (actionButton), index);
        return;
      }

      this.state.select(index);
      const line = this.state.lines[index];
      if (line && Number.isFinite(line.start)) {
        this.engine.seekTo(line.start / 1000);
      }
    });

    this.listEl.addEventListener('keydown', (event) => {
      const row = /** @type {HTMLElement} */ (event.target).closest?.('.line-row');
      if (!row) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        row.click();
      }
    });
  }

  /**
   * Runs an inline button action.
   * @param {HTMLElement} button
   * @param {number} index
   * @private
   */
  _handleAction(button, index) {
    const action = button.dataset.action;
    const line = this.state.lines[index];
    if (!line || this.state.recordingIndex !== -1) return;

    if (action === 'seek') {
      if (Number.isFinite(line.start)) this.engine.seekTo(line.start / 1000);
      return;
    }

    if (action === 'delete') {
      if (this.state.deleteTimes(index)) {
        this.toast.info('Timing deleted. Press Ctrl+Z to undo.');
      }
      return;
    }

    if (action === 'adjust') {
      const field = button.dataset.field === 'end' ? 'end' : 'start';
      const delta = Number(button.dataset.delta) || 0;
      if (!this.state.nudgeTime(index, field, delta)) {
        this.toast.warning('The adjustment did not change the timing (limit reached).');
      }
    }
  }

  /**
   * Renders the entire list.
   */
  render() {
    const lines = this.state.lines;
    const analysis = this.state.analyze();
    const focusInfo = this._captureFocus();
    const renderToken = ++this._renderToken;
    this.listEl.replaceChildren();
    this.emptyEl.hidden = lines.length > 0;
    this.listEl.hidden = lines.length === 0;
    this._updateStats(analysis);
    this._renderValidation(analysis);
    const chunkSize = 80;
    let index = 0;
    const renderChunk = () => {
      if (renderToken !== this._renderToken) return;
      const fragment = document.createDocumentFragment();
      const chunkEnd = Math.min(lines.length, index + chunkSize);
      for (; index < chunkEnd; index += 1) {
        fragment.append(this._createLineRow(lines[index], index, analysis));
      }
      this.listEl.append(fragment);
      if (index < lines.length) {
        requestAnimationFrame(renderChunk);
        return;
      }
      this._restoreFocus(focusInfo);
      if (this._lastSelected !== this.state.selectedIndex) this._scrollSelectedIntoView();
      this._lastSelected = this.state.selectedIndex;
    };
    renderChunk();
  }

  /**
   * Builds a row for one lyric line.
   * @param {{text: string, start: number|null, end: number|null}} line
   * @param {number} index
   * @param {ReturnType<import('../core/state.js').AppState['analyze']>} analysis
   * @returns {HTMLLIElement}
   * @private
   */
  _createLineRow(line, index, analysis) {
    const timed = Number.isFinite(line.start) && Number.isFinite(line.end);
    const isRecording = this.state.recordingIndex === index;
    const isSelected = this.state.selectedIndex === index;
    const classes = ['line-row'];
    if (isSelected) classes.push('is-selected');
    if (isRecording) classes.push('is-recording');
    if (!timed) classes.push('is-pending');
    if (analysis.overlapIndices.has(index)) classes.push('is-overlap');
    if (analysis.shortIndices.has(index)) classes.push('is-short');

    const row = document.createElement('li');
    row.className = classes.join(' ');
    row.dataset.index = String(index);
    row.tabIndex = -1;
    row.setAttribute('aria-current', isSelected ? 'true' : 'false');
    row.title = timed ? 'Click to select and seek to the start' : 'Click to select this line';

    const indexEl = document.createElement('span');
    indexEl.className = 'line-index';
    indexEl.textContent = String(index + 1).padStart(2, '0');

    const content = document.createElement('div');
    content.className = 'line-content';
    const textEl = document.createElement('div');
    textEl.className = 'line-text';
    renderFormattedText(textEl, line.text);
    textEl.classList.toggle('is-long', line.text.replace(/<\/?[bi]>/gi, '').length > 50);
    const translation = this.state.tracks[1]?.lines[index]?.text;
    if (translation) {
      const translationEl = document.createElement('div');
      translationEl.className = 'line-translation';
      renderFormattedText(translationEl, translation);
      textEl.append(translationEl);
    }

    const meta = document.createElement('div');
    meta.className = 'line-meta';
    const timeEl = document.createElement('span');
    timeEl.className = 'line-time';
    timeEl.textContent = timed ? `${formatTimestamp(line.start)} → ${formatTimestamp(line.end)}` : 'untimed';
    const status = document.createElement('span');
    const statusState = isRecording ? 'recording' : timed ? 'ready' : 'pending';
    status.className = `line-status is-${statusState}`;
    const dot = document.createElement('span');
    dot.className = 'status-dot';
    dot.setAttribute('aria-hidden', 'true');
    status.append(dot, document.createTextNode(isRecording ? 'Recording' : timed ? 'Ready' : 'Untimed'));
    meta.append(timeEl, status);
    content.append(textEl, meta);

    const actions = document.createElement('div');
    actions.className = 'line-actions';
    actions.setAttribute('role', 'group');
    actions.setAttribute('aria-label', `Actions for line ${index + 1}`);
    actions.append(
      this._createActionButton({
        action: 'seek',
        label: 'Seek to segment start',
        title: 'Seek to segment start',
        icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5v14M18 6l-8 6 8 6V6Z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>',
        disabled: !timed || isRecording,
      }),
      this._createAdjustButton('start', -100, 'S−', 'Start −100 ms', isRecording),
      this._createAdjustButton('start', 100, 'S+', 'Start +100 ms', isRecording),
      this._createAdjustButton('end', -100, 'E−', 'End −100 ms', isRecording),
      this._createAdjustButton('end', 100, 'E+', 'End +100 ms', isRecording),
      this._createDeleteButton(isRecording),
    );
    row.append(indexEl, content, actions);
    return row;
  }

  /**
   * Creates an action button.
   * @param {{action: string, label: string, title: string, icon: string, disabled: boolean}} config
   * @returns {HTMLButtonElement}
   * @private
   */
  _createActionButton(config) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `line-action${config.action === 'delete' ? ' is-delete' : ''}`;
    button.dataset.action = config.action;
    button.setAttribute('aria-label', config.label);
    button.title = config.title;
    button.disabled = config.disabled;
    button.innerHTML = config.icon;
    return button;
  }

  /**
   * @param {'start'|'end'} field
   * @param {number} delta
   * @param {string} label
   * @param {string} accessibleLabel
   * @param {boolean} disabled
   * @returns {HTMLButtonElement}
   * @private
   */
  _createAdjustButton(field, delta, label, accessibleLabel, disabled) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'line-action adj';
    button.dataset.action = 'adjust';
    button.dataset.field = field;
    button.dataset.delta = String(delta);
    button.setAttribute('aria-label', accessibleLabel);
    button.title = accessibleLabel;
    button.disabled = disabled;

    const sign = document.createElement('span');
    sign.className = 'adj-sign';
    sign.textContent = label[0];
    button.append(sign, document.createTextNode(label.slice(1)));
    return button;
  }

  /**
   * @param {boolean} disabled
   * @returns {HTMLButtonElement}
   * @private
   */
  _createDeleteButton(disabled) {
    return this._createActionButton({
      action: 'delete',
      label: 'Delete line timing',
      title: 'Delete timing',
      icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
      disabled,
    });
  }

  /**
   * Saves focus within the list so it can be restored after rerendering.
   * @returns {{index: number, action: string|null, field: string|null, delta: string|null}|null}
   * @private
   */
  _captureFocus() {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !this.listEl.contains(active)) return null;
    const row = active.closest('.line-row');
    if (!row) return null;
    return {
      index: Number(row.dataset.index),
      action: active.dataset?.action || null,
      field: active.dataset?.field || null,
      delta: active.dataset?.delta || null,
    };
  }

  /**
   * @param {{index: number, action: string|null, field: string|null, delta: string|null}|null} focusInfo
   * @private
   */
  _restoreFocus(focusInfo) {
    if (!focusInfo || !Number.isInteger(focusInfo.index)) return;
    const row = this.listEl.querySelector(`.line-row[data-index="${focusInfo.index}"]`);
    if (!(row instanceof HTMLElement)) return;
    let target = null;
    if (focusInfo.action) {
      target = row.querySelector(
        `[data-action="${focusInfo.action}"]${focusInfo.field ? `[data-field="${focusInfo.field}"]` : ''}${focusInfo.delta ? `[data-delta="${focusInfo.delta}"]` : ''}`,
      );
    }
    if (!(target instanceof HTMLElement) || target.hasAttribute('disabled')) {
      target = row;
    }
    target.focus({ preventScroll: true });
  }

  /** @private */
  _scrollSelectedIntoView() {
    const selected = this.listEl.querySelector('.line-row.is-selected');
    if (!(selected instanceof HTMLElement)) return;
    requestAnimationFrame(() => {
      selected.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  }

  /**
   * Updates header counters.
   * @param {ReturnType<import('../core/state.js').AppState['analyze']>} analysis
   * @private
   */
  _updateStats(analysis) {
    const total = analysis.total;
    this.lyricsStatsEl.textContent = `${total} ${total === 1 ? 'line' : 'lines'}`;
    this.syncStatsEl.textContent = `${analysis.timedCount}/${total} synced`;
  }

  /**
   * Displays the validation summary.
   * @param {ReturnType<import('../core/state.js').AppState['analyze']>} analysis
   * @private
   */
  _renderValidation(analysis) {
    this.validationEl.replaceChildren();
    if (analysis.total === 0) {
      const hint = document.createElement('span');
      hint.textContent = 'Overlap and pending-line validation will appear here.';
      this.validationEl.append(hint);
      return;
    }

    const addBadge = (text, kind) => {
      const badge = document.createElement('span');
      badge.className = `validation-badge badge-${kind}`;
      badge.textContent = text;
      this.validationEl.append(badge);
    };

    addBadge(`${analysis.timedCount} timed`, analysis.timedCount > 0 ? 'ready' : 'pending');
    if (analysis.pendingCount > 0) {
      addBadge(`${analysis.pendingCount} untimed`, 'pending');
    }
    if (analysis.overlapCount > 0) {
      addBadge(`${analysis.overlapCount} overlapping`, 'error');
    }
    if (analysis.shortCount > 0) {
      addBadge(`${analysis.shortCount} too short`, 'error');
    }
    if (analysis.outOfOrder) {
      addBadge('non-chronological order', 'warning');
    }

    if (
      analysis.timedCount > 0 &&
      analysis.pendingCount === 0 &&
      analysis.overlapCount === 0 &&
      analysis.shortCount === 0 &&
      !analysis.outOfOrder
    ) {
      const ok = document.createElement('span');
      ok.className = 'ok';
      ok.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="m8 12.5 2.6 2.6L16.5 9" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      ok.append(document.createTextNode('All lines synchronized with no overlaps'));
      this.validationEl.replaceChildren(ok);
    }
  }
}
