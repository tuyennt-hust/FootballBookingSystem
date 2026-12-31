const { moduleStatus } = require('../utils/httpHandlers');
const config = require('../config/env');
const authService = require('../services/authService');
const { _private: { createToken: createCsrfToken } } = require('../middlewares/csrfMiddleware');
const {
  clearSessionCookie,
  destroySession,
  regenerateSession,
  safeRedirectPath,
  saveSession,
  setFlash,
} = require('../utils/session');

function loginViewData(req, overrides = {}) {
  return {
    title: 'Đăng nhập',
    pageDescription: 'Đăng nhập vào hệ thống đặt sân bóng.',
    formData: {
      username: '',
      next: safeRedirectPath(req.query.next || req.body?.next, ''),
      ...overrides.formData,
    },
    formError: overrides.formError || null,
    formNotice: overrides.formNotice || (
      req.query.loggedOut
        ? 'Bạn đã đăng xuất khỏi hệ thống.'
        : req.query.locked
          ? 'Tài khoản đã bị khóa. Vui lòng liên hệ quản trị viên.'
          : req.query.sessionExpired
            ? 'Phiên đăng nhập không còn hợp lệ. Vui lòng đăng nhập lại.'
            : null
    ),
  };
}

function registerViewData(overrides = {}) {
  return {
    formErrorCode: overrides.formErrorCode,
    title: 'Đăng ký',
    pageDescription: 'Tạo tài khoản khách hàng để đặt sân trực tuyến.',
    formData: {
      fullName: '',
      phone: '',
      username: '',
      ...overrides.formData,
    },
    formError: overrides.formError || null,
  };
}

module.exports = {
  showLogin(req, res) {
    return res.render('auth/login', loginViewData(req));
  },

  async login(req, res, next) {
    const formData = {
      username: String(req.body.username || '').trim(),
      next: safeRedirectPath(req.body.next, ''),
    };

    try {
      const user = await authService.authenticate(req.body);
      await regenerateSession(req);

      const outcome = await authService.withActiveAccountLock(user.accountId, async (lockedAccount) => {
        if (!lockedAccount) {
          return { ok: false, reason: 'missing' };
        }
        if (lockedAccount.trang_thai === 'Bi khoa') {
          return { ok: false, reason: 'locked' };
        }

        const freshUser = authService._private.toSessionUser(lockedAccount);
        req.session.csrfToken = createCsrfToken();
        req.session.user = freshUser;
        setFlash(req, 'success', `Đăng nhập thành công. Xin chào ${freshUser.fullName}!`);
        await saveSession(req);
        return { ok: true, user: freshUser };
      });

      if (!outcome.ok) {
        await destroySession(req).catch(() => {});
        clearSessionCookie(req, res, config);
        return res.redirect(outcome.reason === 'locked' ? '/dang-nhap?locked=1' : '/dang-nhap?sessionExpired=1');
      }

      const destination = safeRedirectPath(formData.next, '/tai-khoan');
      return res.redirect(destination);
    } catch (error) {
      if (error.status && error.status < 500) {
        return res.status(error.status).render('auth/login', loginViewData(req, {
          formData,
          formError: error.message,
        }));
      }

      return next(error);
    }
  },

  showRegister(req, res) {
    return res.render('auth/register', registerViewData({
      formData: { next: safeRedirectPath(req.query.next, '') },
    }));
  },

  async register(req, res, next) {
    const formData = {
      next: safeRedirectPath(req.body.next, ''),
      fullName: String(req.body.fullName || '').trim(),
      phone: String(req.body.phone || '').trim(),
      username: String(req.body.username || '').trim(),
    };

    try {
      await authService.registerCustomer(req.body);
      setFlash(req, 'success', 'Đăng ký thành công. Bạn có thể đăng nhập ngay bây giờ.');
      await saveSession(req);
      return res.redirect(formData.next ? '/dang-nhap?next=' + encodeURIComponent(formData.next) : '/dang-nhap');
    } catch (error) {
      if (error.status && error.status < 500) {
        return res.status(error.status).render('auth/register', registerViewData({
          formData,
          formErrorCode: error.code,
          formError: error.message,
        }));
      }

      return next(error);
    }
  },

  async profile(req, res, next) {
    try {
      const user = req._sessionUserVerified && req.user
        ? req.user
        : await authService.getCurrentUser(req.session.user.accountId);

      if (!user) {
        await destroySession(req);
        clearSessionCookie(req, res, config);
        return res.redirect('/dang-nhap?sessionExpired=1');
      }

      req.session.user = user;

      return res.render('auth/profile', {
        title: 'Tài khoản của tôi',
        pageDescription: 'Thông tin tài khoản đang đăng nhập.',
        user,
      });
    } catch (error) {
      return next(error);
    }
  },

  async logout(req, res, next) {
    try {
      await destroySession(req);
      clearSessionCookie(req, res, config);
      return res.redirect('/dang-nhap?loggedOut=1');
    } catch (error) {
      return next(error);
    }
  },

  status: moduleStatus('auth', authService),

  me(req, res) {
    return res.json({ success: true, data: req.session.user });
  },

  csrf(req, res) {
    return res.json({ success: true, data: { csrfToken: req.session.csrfToken } });
  },
};
