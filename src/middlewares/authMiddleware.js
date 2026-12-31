const config = require('../config/env');
const authService = require('../services/authService');
const AppError = require('../utils/AppError');
const { logError } = require('../utils/logger');
const {
  clearSessionCookie,
  destroySession,
  safeRedirectPath,
  setFlash,
} = require('../utils/session');

function isApiRequest(req) {
  const url = String(req.originalUrl || req.url || '');
  return /^\/api(?:\/|\?|$)/i.test(url);
}

async function invalidateSessionAndRespond(req, res, { apiStatus = 401, apiCode, apiMessage, redirectQuery = '' }) {
  try {
    await destroySession(req);
  } catch (error) {
    logError('[SESSION] Khong the xoa session khi thu hoi phien', error, req);
  }
  clearSessionCookie(req, res, config);

  if (isApiRequest(req)) {
    return res.status(apiStatus).json({
      success: false,
      message: apiMessage,
      code: apiCode,
    });
  }

  return res.redirect(`/dang-nhap${redirectQuery}`);
}

async function resolveActiveUser(req, res, next) {
  if (req._sessionUserVerified && req.user) {
    return req.user;
  }

  const sessionUser = req.session?.user;
  if (!sessionUser?.accountId) {
    if (isApiRequest(req)) {
      res.status(401).json({
        success: false,
        message: 'Bạn cần đăng nhập để sử dụng chức năng này.',
        code: 'UNAUTHORIZED',
      });
      return null;
    }

    const nextPath = safeRedirectPath(req.originalUrl, '/');
    setFlash(req, 'warning', 'Vui lòng đăng nhập để tiếp tục.');
    res.redirect(`/dang-nhap?next=${encodeURIComponent(nextPath)}`);
    return null;
  }

  try {
    const state = await authService.getSessionState(sessionUser.accountId);
    if (!state || state.credentialVersion !== req.session.credentialVersion) {
      await invalidateSessionAndRespond(req, res, {
        apiStatus: 401,
        apiCode: 'UNAUTHORIZED',
        apiMessage: 'Phiên đăng nhập không còn hợp lệ.',
        redirectQuery: '?sessionExpired=1',
      });
      return null;
    }

    if (state.isLocked) {
      await invalidateSessionAndRespond(req, res, {
        apiStatus: 403,
        apiCode: 'ACCOUNT_LOCKED',
        apiMessage: 'Tài khoản đã bị khóa. Vui lòng liên hệ quản trị viên.',
        redirectQuery: '?locked=1',
      });
      return null;
    }

    req.session.user = state.user;
    req.user = state.user;
    req._sessionUserVerified = true;
    res.locals.currentUser = state.user;
    return state.user;
  } catch (error) {
    next(error);
    return null;
  }
}

async function requireAuth(req, res, next) {
  const user = await resolveActiveUser(req, res, next);
  if (!user) return undefined;
  return next();
}

function requireGuest(req, res, next) {
  if (!req.session?.user?.accountId) return next();

  if (isApiRequest(req)) {
    return res.status(409).json({
      success: false,
      message: 'Bạn đã đăng nhập.',
      code: 'ALREADY_AUTHENTICATED',
    });
  }

  return res.redirect('/tai-khoan');
}

function requireRole(...allowedRoles) {
  return async (req, res, next) => {
    const user = await resolveActiveUser(req, res, next);
    if (!user) return undefined;

    if (allowedRoles.includes(user.role)) {
      return next();
    }

    if (isApiRequest(req)) {
      return res.status(403).json({
        success: false,
        message: 'Bạn không có quyền sử dụng chức năng này.',
        code: 'FORBIDDEN',
      });
    }

    return next(new AppError('Bạn không có quyền truy cập trang này.', 403, 'FORBIDDEN'));
  };
}

module.exports = {
  requireAuth,
  requireGuest,
  requireRole,
  _private: {
    isApiRequest,
    resolveActiveUser,
  },
};
