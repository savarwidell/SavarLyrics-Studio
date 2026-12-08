/**
 * Lightweight DOM utilities.
 */

/**
 * Shortcut for `document.querySelector`.
 * @template {Element} T
 * @param {string} selector
 * @param {ParentNode} [scope=document]
 * @returns {T|null}
 */
export function $(selector, scope = document) {
  return /** @type {T|null} */ (scope.querySelector(selector));
}

/**
 * Shortcut for `document.querySelectorAll`.
 * @template {Element} T
 * @param {string} selector
 * @param {ParentNode} [scope=document]
 * @returns {T[]}
 */
export function $$(selector, scope = document) {
  return Array.from(scope.querySelectorAll(selector));
}

/**
 * Creates an element with attributes and content.
 * @param {string} tag
 * @param {Record<string, string|number|boolean|null|undefined>} [attributes]
 * @param {string|Node|Array<string|Node>} [children]
 * @returns {HTMLElement}
 */
export function createElement(tag, attributes = {}, children = []) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === null || value === undefined || value === false) continue;
    if (name === 'className') element.className = String(value);
    else if (name === 'textContent') element.textContent = String(value);
    else if (name === 'dataset' && typeof value === 'object') {
      Object.assign(element.dataset, value);
    } else if (value === true) {
      element.setAttribute(name, '');
    } else {
      element.setAttribute(name, String(value));
    }
  }

  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child === null || child === undefined) continue;
    element.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return element;
}

/**
 * Indicates whether focus is in a text-entry control.
 * @param {EventTarget|null} target
 * @returns {boolean}
 */
export function isEditableTarget(target) {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT' || target.isContentEditable;
}

/**
 * Standard debounce helper.
 * @template {(...args: any[]) => void} T
 * @param {T} callback
 * @param {number} delay
 * @returns {((...args: Parameters<T>) => void) & {cancel: () => void, flush: () => void}}
 */
export function debounce(callback, delay) {
  let timer = null;
  let lastArgs = null;

  const run = () => {
    timer = null;
    if (lastArgs) {
      const args = lastArgs;
      lastArgs = null;
      callback(...args);
    }
  };

  const debounced = (...args) => {
    lastArgs = args;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(run, delay);
  };

  debounced.cancel = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    lastArgs = null;
  };

  debounced.flush = () => {
    if (timer !== null) {
      clearTimeout(timer);
      run();
    }
  };

  return debounced;
}

/**
 * Forces a Blob download through a temporary link.
 * @param {Blob} blob
 * @param {string} filename
 */
export function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/**
 * Waits for the next animation frame.
 * @returns {Promise<void>}
 */
export function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}
