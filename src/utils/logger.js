const SENSITIVE_KEY_PATTERN = /^(?:password|passwd|pwd|mat_khau|old_?password|new_?password|confirm_?password|token|access_?token|refresh_?token|csrf|csrf_?token|_csrf|x-csrf-token|secret|session_?secret|cookie|set-cookie|sid|session|session_?id|api_?key|apikey|authorization|auth)$/i;
const SENSITIVE_QUERY_PART_PATTERN = /password|passwd|pwd|mat_khau|token|csrf|secret|cookie|session|\bsid\b|api_?key|authorization|\bauth\b/i;

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildCookieNameAlternation() {
  const names = ['football.sid', 'connect.sid'];
  const custom = process.env.SESSION_COOKIE_NAME;
  if (custom && typeof custom === 'string' && custom.trim()) {
    const trimmed = custom.trim();
    if (!names.includes(trimmed)) names.push(trimmed);
  }
  return names.map(escapeRegex).join('|');
}

function redactText(value) {
  if (typeof value !== 'string') return value;

  const cookieNames = buildCookieNameAlternation();
  const keyAlternation = [
    '(?:old_?|current_?|new_?|confirm_?)?password',
    'passwd',
    'pwd',
    'mat_khau',
    '(?:session_?)?secret',
    'api_?key',
    '(?:access_?|refresh_?|csrf_?|x-csrf-)?token',
    'accessToken',
    'refreshToken',
    'csrfToken',
    '_?csrf',
    'session_?id',
    'session',
    'sid',
    'authorization',
    'auth',
    '(?:set-)?cookie',
    cookieNames,
  ].join('|');

  const keyValuePattern = new RegExp(
    `(^|[\\s;&,?#{("'])(${keyAlternation})(["']?\\s*[:=]\\s*)(?:"[^"]*"|'[^']*'|[^\\s;&,#}\\])]+)`,
    'gi',
  );

  return value
    // URL DSNs with embedded credentials (postgres://, mysql://, redis://, https://, etc.)
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)([^:\s/@]+):([^@\s/]+)@/gi, '$1[REDACTED]:[REDACTED]@')
    // Header lines containing cookies or CSRF tokens
    .replace(/\b((?:Set-)?Cookie|X-CSRF-Token|Authorization)\s*:\s*[^\r\n]+/gi, '$1: [REDACTED]')
    // Bearer / Basic auth tokens
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*/gi, '$1 [REDACTED]')
    // Key=value / JSON "key": "value" / quoted secrets
    .replace(keyValuePattern, '$1$2$3[REDACTED]')
    // bcrypt hashes ($2a$, $2b$, $2y$)
    .replace(/\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}/g, '[REDACTED_HASH]');
}

function redactUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return '';

  const queryIndex = rawUrl.indexOf('?');
  if (queryIndex === -1) return redactText(rawUrl);

  const pathPart = rawUrl.slice(0, queryIndex);
  const hashIndex = rawUrl.indexOf('#', queryIndex);
  const queryPart = hashIndex === -1
    ? rawUrl.slice(queryIndex + 1)
    : rawUrl.slice(queryIndex + 1, hashIndex);
  const hashPart = hashIndex === -1 ? '' : rawUrl.slice(hashIndex);

  const params = new URLSearchParams(queryPart);
  const customCookie = (process.env.SESSION_COOKIE_NAME || '').trim().toLowerCase();
  const redactedPairs = [];
  for (const [key, val] of params.entries()) {
    const isSensitive = SENSITIVE_KEY_PATTERN.test(key)
      || /^(phone|sdt|so_dien_thoai)$/i.test(key)
      || (/^q$/i.test(key) && /^\/(admin|chu-san|api\/(admin|owners))(\/|$)/i.test(pathPart))
      || SENSITIVE_QUERY_PART_PATTERN.test(key)
      || (customCookie && key.toLowerCase() === customCookie);
    if (isSensitive) {
      redactedPairs.push(`${encodeURIComponent(key)}=[REDACTED]`);
    } else {
      const safeVal = redactText(val);
      redactedPairs.push(
        `${encodeURIComponent(key)}=${safeVal.includes('[REDACTED]') ? safeVal : encodeURIComponent(safeVal)}`,
      );
    }
  }

  const rebuilt = redactedPairs.length ? `?${redactedPairs.join('&')}` : '';
  return `${redactText(pathPart)}${rebuilt}${redactText(hashPart)}`;
}

function sanitizeCause(error, seen, depth) {
  if (depth <= 0) return { message: '[Truncated cause depth]' };
  if (error === null || typeof error !== 'object') {
    return { message: redactText(String(error ?? '')) };
  }
  if (seen.has(error)) {
    return { message: '[Circular cause]' };
  }
  seen.add(error);

  const sanitized = {
    name: redactText(String(error.name || 'Error')),
    message: redactText(String(error.message || '')),
  };

  const status = error.status ?? error.statusCode;
  if (status !== undefined) sanitized.status = status;
  if (error.code !== undefined) sanitized.code = redactText(String(error.code));
  if (error.constraint !== undefined) sanitized.constraint = redactText(String(error.constraint));
  if (error.type !== undefined) sanitized.type = redactText(String(error.type));

  if (typeof error.stack === 'string' && depth === MAX_CAUSE_DEPTH) {
    sanitized.stack = redactText(error.stack);
  }

  if ('cause' in error && error.cause !== undefined) {
    sanitized.cause = sanitizeCause(error.cause, seen, depth - 1);
  }

  return sanitized;
}

const MAX_CAUSE_DEPTH = 4;

function sanitizeErrorForLog(error) {
  if (!error || typeof error !== 'object') {
    return { message: redactText(String(error ?? 'Unknown error')) };
  }

  return sanitizeCause(error, new WeakSet(), MAX_CAUSE_DEPTH);
}

function logError(label, error, req = null) {
  const safeLabel = redactText(String(label || '[ERROR]'));
  const details = sanitizeErrorForLog(error);

  if (req) {
    const method = String(req.method || 'UNKNOWN').toUpperCase();
    const safeUrl = redactUrl(req.originalUrl || req.url || '');
    console.error(`${safeLabel} ${method} ${safeUrl}:`, details);
    return details;
  }

  console.error(`${safeLabel}:`, details);
  return details;
}

module.exports = {
  logError,
  redactText,
  redactUrl,
  sanitizeErrorForLog,
  _private: {
    SENSITIVE_KEY_PATTERN,
    SENSITIVE_QUERY_PART_PATTERN,
  },
};
