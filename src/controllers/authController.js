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

const errorFields = {
  INVALID_FULL_NAME: 'fullName',
  INVALID_PHONE: 'phone',
  WRONG_PASSWORD: 'currentPassword',
  INVALID_PASSWORD: 'newPassword',
  PASSWORD_REUSED: 'newPassword',
  PASSWORD_MISMATCH: 'confirmPassword',
};

function renderAccount(req, res, section, error) {
  const user = req.user;
  if (section !== 'profile') authService.requireCustomer(user);
  const formData = {
    fullName: user.fullName, phone: user.phone || '', profileVersion: authService.profileVersion(user),
  };
  if (error && section === 'edit' && error.code !== 'STALE_PROFILE') {
    for (const key of Object.keys(formData)) {
      formData[key] = typeof req.body?.[key] === 'string' ? req.body[key] : '';
    }
  }
  return res.status(error?.status || 200).render('auth/profile', {
    title: section === 'security' ? 'Bảo mật' : 'Thông tin cá nhân',
    pageDescription: 'Quản lý tài khoản đang đăng nhập.',
    user, section, formData,
    errors: error ? { [errorFields[error.code] || 'form']: error.message } : {},
  });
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

      const outcome = await authService.withActiveAccountLock(user, async (lockedAccount) => {
        if (!lockedAccount) {
          return { ok: false, reason: 'missing' };
        }
        if (lockedAccount.trang_thai !== 'Hoat dong') {
          return { ok: false, reason: 'locked' };
        }

        const freshUser = authService._private.toSessionUser(lockedAccount);
        req.session.csrfToken = createCsrfToken();
        req.session.user = freshUser;
        req.session.credentialVersion = user.credentialVersion;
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

  profile: (req, res) => renderAccount(req, res, 'profile'),
  edit: (req, res) => renderAccount(req, res, 'edit'),
  security: (req, res) => renderAccount(req, res, 'security'),

  async updateProfile(req, res, next) {
    try {
      const result = await authService.updateProfile(req.user, req.session.credentialVersion, req.body || {});
      req.session.user = result.user;
      setFlash(req, 'success', result.changed ? 'Đã cập nhật thông tin cá nhân.' : 'Thông tin không thay đổi.');
      await saveSession(req);
      return res.redirect('/tai-khoan');
    } catch (error) {
      if (error.expose && [409, 422].includes(error.status)) return renderAccount(req, res, 'edit', error);
      return next(error);
    }
  },

  async changePassword(req, res, next) {
    try {
      await authService.changePassword(req.user, req.session.credentialVersion, req.body || {});
      await regenerateSession(req);
      setFlash(req, 'success', 'Đổi mật khẩu thành công. Vui lòng đăng nhập lại bằng mật khẩu mới.');
      await saveSession(req);
      return res.redirect('/dang-nhap?passwordChanged=1');
    } catch (error) {
      if (error.expose && [409, 422, 429].includes(error.status)) return renderAccount(req, res, 'security', error);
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
