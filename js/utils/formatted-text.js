/**
 * Renders only the supported subtitle formatting tags as DOM elements.
 * @param {HTMLElement} container
 * @param {string} value
 */
export function renderFormattedText(container, value) {
  const tokenPattern = /<\/?[bi]>/gi;
  const stack = [container];
  let cursor = 0;
  for (const match of value.matchAll(tokenPattern)) {
    const index = match.index ?? 0;
    if (index > cursor) stack[stack.length - 1].append(document.createTextNode(value.slice(cursor, index)));
    const tag = match[0].toLowerCase();
    if (tag === '<b>' || tag === '<i>') {
      const element = document.createElement(tag === '<b>' ? 'strong' : 'em');
      stack[stack.length - 1].append(element);
      stack.push(element);
    } else if (stack.length > 1) {
      stack.pop();
    } else {
      stack[stack.length - 1].append(document.createTextNode(match[0]));
    }
    cursor = index + match[0].length;
  }
  if (cursor < value.length) stack[stack.length - 1].append(document.createTextNode(value.slice(cursor)));
}

/**
 * Toggles one supported formatting tag without duplicating or nesting it.
 * @param {string} text
 * @param {'b'|'i'} tag
 * @returns {string}
 */
export function toggleFormattingTag(text, tag) {
  const normalized = normalizeFormattingTags(text.trim());
  const alreadyWrapped = isWrappedWithTag(normalized, tag);
  const clean = normalizeFormattingTags(normalized.replace(new RegExp(`<\\/?${tag}>`, 'gi'), ''));
  return alreadyWrapped ? clean : normalizeFormattingTags(`<${tag}>${clean}</${tag}>`);
}

function isWrappedWithTag(text, tag) {
  const openTag = `<${tag}>`;
  if (!text.toLowerCase().startsWith(openTag)) return false;
  const pattern = new RegExp(`<\\/?${tag}>`, 'gi');
  let depth = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    depth += match[0][1] === '/' ? -1 : 1;
    if (depth === 0) return index + match[0].length === text.length;
  }
  return false;
}

function normalizeFormattingTags(text) {
  const tokenPattern = /<\/?([bi])>/gi;
  const stack = [];
  let output = '';
  let cursor = 0;
  for (const match of text.matchAll(tokenPattern)) {
    const index = match.index ?? 0;
    output += text.slice(cursor, index);
    const tag = match[1].toLowerCase();
    if (match[0][1] !== '/') {
      if (!stack.some((entry) => entry.tag === tag)) {
        output += `<${tag}>`;
        stack.push({ tag, suppressed: false });
      } else {
        stack.push({ tag, suppressed: true });
      }
    } else {
      const stackIndex = stack.findLastIndex((entry) => entry.tag === tag);
      if (stackIndex === -1) {
        output += match[0];
      } else {
        while (stack.length - 1 > stackIndex) {
          const entry = stack.pop();
          if (!entry.suppressed) output += `</${entry.tag}>`;
        }
        const entry = stack.pop();
        if (!entry.suppressed) output += `</${tag}>`;
      }
    }
    cursor = index + match[0].length;
  }
  output += text.slice(cursor);
  while (stack.length) {
    const entry = stack.pop();
    if (!entry.suppressed) output += `</${entry.tag}>`;
  }
  return output;
}
