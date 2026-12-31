const test = require('node:test');
const assert = require('node:assert/strict');
const AppError = require('../../src/utils/AppError');
const { errorHandler, notFoundHandler, _private } = require('../../src/middlewares/errorMiddleware');
const { logError, redactText, redactUrl, sanitizeErrorForLog } = require('../../src/utils/logger');

const { GENERIC_SERVER_ERROR, resolvePublicError } = _private;

function createMockReq({
  method = 'GET',
  originalUrl = '/api/test',
  accept = 'application/json',
} = {}) {
  return {
    method,
    originalUrl,
    url: originalUrl,
    accepts(types) {
      if (accept.includes('text/html') && types.includes('html')) return 'html';
      return 'json';
    },
  };
}

function createMockRes() {
  return {
    headersSent: false,
    statusCode: 200,
    jsonPayload: null,
    rendered: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.jsonPayload = payload;
      return this;
    },
    render(view, locals) {
      this.rendered = { view, locals };
      return this;
    },
  };
}

function withEnv(vars, fn) {
  const previous = {};
  for (const [k, v] of Object.entries(vars)) {
    previous[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

function captureConsoleError(fn) {
  const original = console.error;
  const calls = [];
  console.error = (...args) => calls.push(args);
  try {
    const result = fn();
    return { result, calls };
  } finally {
    console.error = original;
  }
}

test('AppError sets expose=true only for 4xx unless overridden and guards null options', () => {
  assert.equal(new AppError('Invalid input', 422, 'INVALID_INPUT').expose, true);
  assert.equal(new AppError('Conflict', 409, 'TIME_SLOT_UNAVAILABLE').expose, true);
  assert.equal(new AppError('Internal boom', 500, 'INTERNAL').expose, false);
  assert.equal(new AppError('DB down', 503, 'DATABASE_UNAVAILABLE', null, { expose: true }).expose, true);
  assert.equal(new AppError('Hidden 400', 400, 'SECRET_DETAIL', null, { expose: false }).expose, false);
  assert.equal(new AppError('Null opts', 400, 'NULL_OPTS', null, null).expose, true);
  assert.equal(new AppError('Zero cause', 500, 'ZERO', null, { cause: 0 }).cause, 0);
});

test('resolvePublicError preserves legitimate business and framework errors', () => {
  assert.deepEqual(
    resolvePublicError(new AppError('Slot unavailable', 409, 'TIME_SLOT_UNAVAILABLE')),
    { status: 409, message: 'Slot unavailable', code: 'TIME_SLOT_UNAVAILABLE' },
  );

  assert.deepEqual(
    resolvePublicError(Object.assign(new Error('File too large'), { name: 'MulterError', code: 'LIMIT_FILE_SIZE' })),
    { status: 422, message: 'Ảnh sân không được vượt quá 5 MB.', code: 'LIMIT_FILE_SIZE' },
  );

  assert.deepEqual(
    resolvePublicError(Object.assign(new Error('Unexpected field'), { name: 'MulterError', code: 'LIMIT_UNEXPECTED_FILE' })),
    { status: 422, message: 'Chỉ được tải lên một ảnh sân.', code: 'LIMIT_UNEXPECTED_FILE' },
  );

  assert.deepEqual(
    resolvePublicError(Object.assign(new Error('Too many files'), { name: 'MulterError', code: 'LIMIT_FILE_COUNT' })),
    { status: 422, message: 'Chỉ được tải lên một ảnh sân.', code: 'LIMIT_FILE_COUNT' },
  );

  assert.deepEqual(
    resolvePublicError(Object.assign(new SyntaxError('Unexpected token } in JSON at position 4'), { type: 'entity.parse.failed' })),
    { status: 400, message: 'Dữ liệu JSON gửi lên không hợp lệ.', code: 'INVALID_JSON' },
  );

  assert.deepEqual(
    resolvePublicError(Object.assign(new Error('request entity too large'), { type: 'entity.too.large' })),
    { status: 413, message: 'Dữ liệu gửi lên vượt quá giới hạn cho phép.', code: 'PAYLOAD_TOO_LARGE' },
  );

  assert.deepEqual(
    resolvePublicError(Object.assign(new Error('too many parameters'), { type: 'parameters.too.many' })),
    { status: 413, message: 'Dữ liệu gửi lên vượt quá giới hạn cho phép.', code: 'TOO_MANY_PARAMETERS' },
  );

  assert.deepEqual(
    resolvePublicError(Object.assign(new Error('verify failed'), { type: 'entity.verify.failed' })),
    { status: 400, message: 'Không thể xác thực dữ liệu yêu cầu.', code: 'INVALID_REQUEST_BODY' },
  );

  assert.deepEqual(
    resolvePublicError(Object.assign(new Error('unsupported encoding'), { type: 'encoding.unsupported' })),
    { status: 415, message: 'Định dạng dữ liệu yêu cầu không được hỗ trợ.', code: 'UNSUPPORTED_MEDIA_TYPE' },
  );

  assert.deepEqual(
    resolvePublicError(Object.assign(new URIError('Failed to decode param'), { status: 400 })),
    { status: 400, message: 'Đường dẫn yêu cầu không hợp lệ.', code: 'INVALID_URL' },
  );

  assert.deepEqual(
    resolvePublicError(Object.assign(new Error('Explicit 400'), { statusCode: 400, expose: true, code: 'CUSTOM_400' })),
    { status: 400, message: 'Explicit 400', code: 'CUSTOM_400' },
  );

  assert.deepEqual(
    resolvePublicError(new AppError('Khong the ket noi den PostgreSQL', 503, 'DATABASE_UNAVAILABLE', null, { expose: true })),
    { status: 503, message: 'Khong the ket noi den PostgreSQL', code: 'DATABASE_UNAVAILABLE' },
  );
});

test('resolvePublicError hides unexpected DB, runtime, and unexposed 4xx/5xx errors', () => {
  const dbError = Object.assign(new Error('relation "secret_table" does not exist; password=supersecret'), {
    code: '42P01',
    detail: 'Key (email)=(user@example.com) already exists',
  });
  assert.deepEqual(resolvePublicError(dbError), GENERIC_SERVER_ERROR);

  assert.deepEqual(
    resolvePublicError(Object.assign(new Error('internal parser path /srv/app/secret.js'), { status: 400, code: 'INTERNAL_BAD_STATE' })),
    GENERIC_SERVER_ERROR,
  );
  assert.deepEqual(
    resolvePublicError(Object.assign(new Error('exposed 500 blocked'), { status: 500, expose: true })),
    GENERIC_SERVER_ERROR,
  );
  assert.deepEqual(resolvePublicError(new AppError('secret failure', 500, 'SQL_CRASH')), GENERIC_SERVER_ERROR);
  assert.deepEqual(resolvePublicError(new AppError('hidden 400', 400, 'HIDDEN', null, { expose: false })), GENERIC_SERVER_ERROR);
  assert.deepEqual(resolvePublicError(Object.assign(new Error('bad status'), { status: 999 })), GENERIC_SERVER_ERROR);
  assert.deepEqual(resolvePublicError('string thrown'), GENERIC_SERVER_ERROR);
  assert.deepEqual(resolvePublicError(null), GENERIC_SERVER_ERROR);
});

test('errorHandler returns generic redacted JSON/HTML in production and details only in development', () => {
  const secretMsg = 'connect ECONNREFUSED postgres://admin:s3cr3t@10.0.0.5:5432/prod_db';
  const err = Object.assign(new Error(secretMsg), {
    code: 'ECONNREFUSED',
    password: 'body-password',
    parameters: ['secret-param'],
  });

  withEnv({ NODE_ENV: 'production' }, () => {
    const apiRes = createMockRes();
    const { calls: apiLogs } = captureConsoleError(() => {
      errorHandler(err, createMockReq({ originalUrl: '/API/bookings?token=abc123&page=2', accept: 'text/html' }), apiRes, () => {});
    });
    assert.equal(apiRes.statusCode, 500);
    assert.deepEqual(apiRes.jsonPayload, {
      success: false,
      message: GENERIC_SERVER_ERROR.message,
      code: 'INTERNAL_SERVER_ERROR',
    });
    assert.equal('details' in apiRes.jsonPayload, false);

    const logText = JSON.stringify(apiLogs);
    assert(!logText.includes('s3cr3t'));
    assert(!logText.includes('abc123'));
    assert(!logText.includes('body-password'));
    assert(!logText.includes('secret-param'));
    assert(logText.includes('ECONNREFUSED'));
    assert(logText.includes('page=2'));

    const htmlRes = createMockRes();
    captureConsoleError(() => {
      errorHandler(err, createMockReq({ originalUrl: '/chu-san?password=pw123', accept: 'text/html' }), htmlRes, () => {});
    });
    assert.equal(htmlRes.statusCode, 500);
    assert.equal(htmlRes.rendered.view, 'error/500');
    assert.equal(htmlRes.rendered.locals.message, GENERIC_SERVER_ERROR.message);
    assert.equal(htmlRes.rendered.locals.stack, null);
  });

  withEnv({ NODE_ENV: 'development' }, () => {
    const devRes = createMockRes();
    captureConsoleError(() => {
      errorHandler(err, createMockReq({ originalUrl: '/api/bookings' }), devRes, () => {});
    });
    assert.equal(devRes.statusCode, 500);
    assert.equal(devRes.jsonPayload.message, GENERIC_SERVER_ERROR.message);
    assert.equal(typeof devRes.jsonPayload.details, 'string');
  });

  withEnv({ NODE_ENV: undefined }, () => {
    const unsetRes = createMockRes();
    captureConsoleError(() => {
      errorHandler(err, createMockReq({ originalUrl: '/api/bookings' }), unsetRes, () => {});
    });
    assert.equal('details' in unsetRes.jsonPayload, false);
  });
});

test('errorHandler preserves 4xx HTML views and delegates when headersSent', () => {
  const res401 = createMockRes();
  captureConsoleError(() => {
    errorHandler(new AppError('Cần đăng nhập.', 401, 'UNAUTHORIZED'), createMockReq({ originalUrl: '/tai-khoan', accept: 'text/html' }), res401, () => {});
  });
  assert.equal(res401.statusCode, 401);
  assert.equal(res401.rendered.view, 'error/400');
  assert.equal(res401.rendered.locals.title, 'Cần đăng nhập');

  const res403 = createMockRes();
  captureConsoleError(() => {
    errorHandler(new AppError('Không có quyền.', 403, 'FORBIDDEN'), createMockReq({ originalUrl: '/admin', accept: 'text/html' }), res403, () => {});
  });
  assert.equal(res403.statusCode, 403);
  assert.equal(res403.rendered.view, 'error/403');

  const res404 = createMockRes();
  captureConsoleError(() => {
    errorHandler(new AppError('Không tìm thấy.', 404, 'NOT_FOUND'), createMockReq({ originalUrl: '/san-bong/missing', accept: 'text/html' }), res404, () => {});
  });
  assert.equal(res404.statusCode, 404);
  assert.equal(res404.rendered.view, 'error/404');

  let delegated = null;
  const sentinel = new Error('late failure');
  const sentRes = createMockRes();
  sentRes.headersSent = true;
  errorHandler(sentinel, createMockReq(), sentRes, (e) => { delegated = e; });
  assert.equal(delegated, sentinel);
});

test('notFoundHandler handles API JSON and HTML responses', () => {
  const apiRes = createMockRes();
  notFoundHandler(createMockReq({ originalUrl: '/api/missing' }), apiRes);
  assert.equal(apiRes.statusCode, 404);
  assert.deepEqual(apiRes.jsonPayload, {
    success: false,
    message: 'Không tìm thấy tài nguyên.',
    code: 'NOT_FOUND',
  });

  const htmlRes = createMockRes();
  notFoundHandler(createMockReq({ originalUrl: '/missing-page', accept: 'text/html' }), htmlRes);
  assert.equal(htmlRes.statusCode, 404);
  assert.equal(htmlRes.rendered.view, 'error/404');
});

test('logger redacts sensitive URL params, fragments, quoted values, headers, DSNs, custom cookies, and hashes', () => {
  assert.equal(
    redactUrl('/api/auth?username=khach01&password=secret123&_csrf=tok999&session_id=sid1&page=3#access_token=fragTok'),
    '/api/auth?username=khach01&password=[REDACTED]&_csrf=[REDACTED]&session_id=[REDACTED]&page=3#access_token=[REDACTED]',
  );

  withEnv({ SESSION_COOKIE_NAME: 'my_custom.sid' }, () => {
    const hash2b = '$2b$12$' + 'b'.repeat(53);
    const cleaned = redactText([
      'redis://admin:redisPw@cache:6379/0',
      'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9',
      'Set-Cookie: my_custom.sid=s%3AcustomVal; HttpOnly',
      'my_custom.sid=s%3AstandaloneVal',
      'X-CSRF-Token: 0123456789abcdef',
      'csrf=bareCsrfVal',
      'secret=bareSecretVal',
      'password="quoted secret"',
      "old_password='single quoted'",
      '{"apiKey": "k-12345", "accessToken": "tok-abc"}',
      `hash=${hash2b}`,
    ].join('\n'));
    for (const secret of [
      'redisPw', 'eyJhbGciOiJIUzI1NiJ9', 's%3AcustomVal', 's%3AstandaloneVal',
      '0123456789abcdef', 'bareCsrfVal', 'bareSecretVal', 'quoted secret',
      'single quoted', 'k-12345', 'tok-abc', hash2b,
    ]) {
      assert(!cleaned.includes(secret), `expected secret redacted: ${secret}`);
    }
  });

  const a = new Error('cycle a');
  const b = new Error('cycle b', { cause: a });
  a.cause = b;
  const cyclic = sanitizeErrorForLog(a);
  assert.equal(cyclic.cause.cause.message, '[Circular cause]');

  const primitiveCause = sanitizeErrorForLog(new Error('outer', { cause: 'postgres://u:pwInner@h/db' }));
  assert(!primitiveCause.cause.message.includes('pwInner'));
  assert(primitiveCause.cause.message.includes('[REDACTED]'));

  const err = Object.assign(new Error('DB fail'), {
    code: '23505',
    constraint: 'uq_dat_san_active_slot',
    cookie: 'football.sid=secret',
    cause: Object.assign(new Error('password=innersecret'), { code: '28P01' }),
  });
  Object.defineProperty(err, 'secretNonEnum', { value: 'hidden-secret', enumerable: false });
  const sanitized = sanitizeErrorForLog(err);
  assert.equal(sanitized.code, '23505');
  assert.equal(sanitized.constraint, 'uq_dat_san_active_slot');
  assert.equal('cookie' in sanitized, false);
  assert.equal('secretNonEnum' in sanitized, false);
  assert.equal(sanitized.cause.code, '28P01');
  assert(!sanitized.cause.message.includes('innersecret'));

  assert.equal(sanitizeErrorForLog('password=rawstr').message, 'password=[REDACTED]');
  assert.equal(redactText(12345), 12345);

  const { calls } = captureConsoleError(() => logError('[TEST]', err));
  assert.equal(calls.length, 1);
});
test('management searches and contact fields are removed from log URLs', () => {
  for (const path of ['/admin', '/api/admin', '/chu-san', '/api/owners']) {
    assert.equal(redactUrl(path + '/list?q=sample&phone=123&sdt=456&so_dien_thoai=789&page=2'),
      path + '/list?q=[REDACTED]&phone=[REDACTED]&sdt=[REDACTED]&so_dien_thoai=[REDACTED]&page=2');
  }
});
