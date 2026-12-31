const AppError = require('../utils/AppError');
const { logError } = require('../utils/logger');

const GENERIC_SERVER_ERROR = {
  status: 500,
  message: 'Đã xảy ra lỗi hệ thống. Vui lòng thử lại sau.',
  code: 'INTERNAL_SERVER_ERROR',
};

function wantsHtml(req) {
  const url = String(req.originalUrl || req.url || '');
  return req.accepts(['html', 'json']) === 'html' && !/^\/api(?:\/|\?|$)/i.test(url);
}

function resolvePublicError(error) {
  if (!error || typeof error !== 'object') {
    return { ...GENERIC_SERVER_ERROR };
  }

  const rawStatus = Number(error.status ?? error.statusCode);
  const status = Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus <= 599
    ? rawStatus
    : 500;

  if (error instanceof AppError && error.expose) {
    return {
      status,
      message: error.message || GENERIC_SERVER_ERROR.message,
      code: error.code || (status >= 500 ? GENERIC_SERVER_ERROR.code : 'APP_ERROR'),
    };
  }

  if (error.name === 'MulterError') {
    const message = error.code === 'LIMIT_FILE_SIZE'
      ? 'Ảnh sân không được vượt quá 5 MB.'
      : error.code === 'LIMIT_UNEXPECTED_FILE' || error.code === 'LIMIT_FILE_COUNT'
        ? 'Chỉ được tải lên một ảnh sân.'
        : 'Không thể xử lý ảnh tải lên. Vui lòng chọn ảnh khác.';
    return {
      status: 422,
      message,
      code: error.code || 'UPLOAD_ERROR',
    };
  }

  if (error.type === 'entity.parse.failed') {
    return {
      status: 400,
      message: 'Dữ liệu JSON gửi lên không hợp lệ.',
      code: 'INVALID_JSON',
    };
  }

  if (error.type === 'entity.too.large' || error.type === 'parameters.too.many') {
    return {
      status: 413,
      message: 'Dữ liệu gửi lên vượt quá giới hạn cho phép.',
      code: error.type === 'parameters.too.many' ? 'TOO_MANY_PARAMETERS' : 'PAYLOAD_TOO_LARGE',
    };
  }

  if (error instanceof URIError && status === 400) {
    return {
      status: 400,
      message: 'Đường dẫn yêu cầu không hợp lệ.',
      code: 'INVALID_URL',
    };
  }

  if (error.type === 'entity.verify.failed') {
    return {
      status: 400,
      message: 'Không thể xác thực dữ liệu yêu cầu.',
      code: 'INVALID_REQUEST_BODY',
    };
  }

  if (error.type === 'charset.unsupported' || error.type === 'encoding.unsupported') {
    return {
      status: 415,
      message: 'Định dạng dữ liệu yêu cầu không được hỗ trợ.',
      code: 'UNSUPPORTED_MEDIA_TYPE',
    };
  }

  if (error.expose === true && status >= 400 && status < 500) {
    return {
      status,
      message: error.message || 'Yêu cầu chưa hợp lệ.',
      code: error.code || 'REQUEST_ERROR',
    };
  }

  return { ...GENERIC_SERVER_ERROR };
}

function notFoundHandler(req, res) {
  const status = 404;
  const message = 'Không tìm thấy tài nguyên.';

  if (wantsHtml(req)) {
    return res.status(status).render('error/404', {
      status,
      message,
      title: 'Không tìm thấy trang',
      pageDescription: message,
    });
  }

  return res.status(status).json({
    success: false,
    message,
    code: 'NOT_FOUND',
  });
}

function errorHandler(error, req, res, next) {
  if (res.headersSent) {
    return next(error);
  }

  const publicError = resolvePublicError(error);
  const { status, message, code } = publicError;
  const isDev = process.env.NODE_ENV === 'development';

  logError('[ERROR]', error, req);

  if (wantsHtml(req)) {
    let view = 'error/500';
    let title = 'Lỗi hệ thống';

    if (status === 403) {
      view = 'error/403';
      title = 'Không có quyền truy cập';
    } else if (status === 404) {
      view = 'error/404';
      title = 'Không tìm thấy trang';
    } else if (status >= 400 && status < 500) {
      view = 'error/400';
      title = status === 401 ? 'Cần đăng nhập' : 'Yêu cầu chưa hợp lệ';
    }

    return res.status(status).render(view, {
      status,
      message,
      expiredForm: code === 'INVALID_CSRF_TOKEN',
      loginRequired: code === 'INVALID_CSRF_TOKEN' && !req.session?.user,
      stack: isDev && error?.stack ? error.stack : null,
      title,
      pageDescription: message,
    });
  }

  const payload = {
    success: false,
    message,
    code,
  };

  if (isDev && error?.stack) {
    payload.details = error.stack;
  }

  return res.status(status).json(payload);
}

module.exports = {
  notFoundHandler,
  errorHandler,
  _private: {
    GENERIC_SERVER_ERROR,
    resolvePublicError,
    wantsHtml,
  },
};
