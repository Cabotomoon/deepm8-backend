/**
 * Allowed browser origins (CORS for Express and Socket.IO, plus the WebSocket handshake).
 *
 * Fail-closed by design:
 *  - ALLOWED_ORIGINS (comma separated) is the ONLY source. There is no default list and no fallback to production.
 *  - A missing, empty or invalid configuration allows NO origin.
 *  - Matching is EXACT string equality on the normalized origin: no wildcards, no suffix/prefix/regex matching.
 *  - Entries must be a bare origin: https://host[:port]. http:// is accepted only for loopback hosts WITH an explicit port
 *    and only when NODE_ENV is 'development'. Credentials, paths, query, fragment and wildcards invalidate the whole config.
 *
 * Pure module: it reads nothing from process.env and logs nothing, so it can be tested in isolation.
 */

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Normalizes ONE configured entry to an origin string, or returns null when it is not acceptable. */
function parseEntry(raw, isDevelopment) {
  if (typeof raw !== 'string') return null;
  const entry = raw.trim();
  if (entry === '' || entry !== raw.trim() || /[\s*]/.test(entry)) return null; // wildcards and inner spaces
  if (/[?#@]/.test(entry)) return null; // query, fragment, credentials
  let url;
  try {
    url = new URL(entry);
  } catch {
    return null;
  }
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') return null;
  if (url.pathname !== '/') return null; // a trailing "/" is tolerated; any real path is not
  if (entry.endsWith('/') && entry.replace(/\/+$/, '') + '/' !== entry) return null; // "//" or longer
  const host = url.hostname.replace(/\.$/, '');
  if (host === '' || host.includes('*')) return null;
  if (url.protocol === 'https:') return `https://${host}${url.port ? ':' + url.port : ''}`;
  if (url.protocol === 'http:') {
    if (!isDevelopment) return null;
    if (!LOOPBACK_HOSTS.has(host)) return null;
    if (url.port === '') return null; // explicit port required
    return `http://${host}:${url.port}`;
  }
  return null;
}

/**
 * @param {{ ALLOWED_ORIGINS?: string, NODE_ENV?: string }} env
 * @returns {{ ok: boolean, origins: readonly string[], reason: string|null }}
 *   ok=false => `origins` is empty and every origin is denied.
 */
export function resolveAllowedOrigins(env) {
  const denied = (reason) => Object.freeze({ ok: false, origins: Object.freeze([]), reason });
  const raw = env && typeof env.ALLOWED_ORIGINS === 'string' ? env.ALLOWED_ORIGINS : '';
  if (raw.trim() === '') return denied('missing');
  const isDevelopment = !!env && env.NODE_ENV === 'development';
  const out = [];
  for (const part of raw.split(',')) {
    const origin = parseEntry(part, isDevelopment);
    if (origin === null) return denied('invalid'); // one bad entry invalidates everything (no partial lists)
    if (!out.includes(origin)) out.push(origin);
  }
  return Object.freeze({ ok: true, origins: Object.freeze(out), reason: null });
}

/**
 * Builds the single predicate shared by Express, Socket.IO cors.origin and allowRequest.
 * `origin` must be the raw value of the Origin header. Missing, empty, 'null' or malformed values are never allowed.
 */
export function createOriginChecker(allowed) {
  const set = new Set(allowed && Array.isArray(allowed.origins) ? allowed.origins : allowed instanceof Set ? [...allowed] : []);
  return function isAllowedOrigin(origin) {
    if (typeof origin !== 'string' || origin === '' || origin === 'null') return false;
    return set.has(origin); // exact string equality against the normalized allow-list
  };
}

/** Express/Node header values can be arrays; only a single string value is a valid Origin. */
export function readOrigin(headers) {
  const v = headers ? headers.origin : undefined;
  return typeof v === 'string' ? v : undefined;
}
