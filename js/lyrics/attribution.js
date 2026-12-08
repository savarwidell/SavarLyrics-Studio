/**
 * Attribution metadata for third-party lyrics providers.
 * Values are sanitized before they are stored or rendered as links.
 */

const MAX_TEXT_LENGTH = 160;
const MAX_URL_LENGTH = 600;

/**
 * Returns a normalized HTTP(S) URL, or an empty string when unsafe.
 * @param {unknown} value
 * @returns {string}
 */
export function sanitizeHttpUrl(value) {
  const text = String(value ?? '').trim();
  if (!text || text.length > MAX_URL_LENGTH) return '';
  try {
    const url = new URL(text);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : '';
  } catch {
    return '';
  }
}

/**
 * Normalizes attribution metadata so only known, safe fields are persisted.
 * @param {unknown} value
 * @returns {{
 *   provider: string,
 *   serviceName: string,
 *   serviceUrl: string,
 *   songUrl: string,
 *   submitterName: string,
 *   submitterUrl: string
 * } | null}
 */
export function sanitizeAttribution(value) {
  if (!value || typeof value !== 'object') return null;
  const source = /** @type {Record<string, unknown>} */ (value);
  const provider = String(source.provider ?? '').trim().slice(0, 40);
  if (!provider) return null;
  return {
    provider,
    serviceName: String(source.serviceName ?? '').trim().slice(0, MAX_TEXT_LENGTH) || provider,
    serviceUrl: sanitizeHttpUrl(source.serviceUrl),
    songUrl: sanitizeHttpUrl(source.songUrl),
    submitterName: String(source.submitterName ?? '').trim().slice(0, MAX_TEXT_LENGTH),
    submitterUrl: sanitizeHttpUrl(source.submitterUrl),
  };
}
