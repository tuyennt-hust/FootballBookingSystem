function regenerateSession(req) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

function saveSession(req) {
  return new Promise((resolve, reject) => {
    req.session.save((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

function destroySession(req) {
  return new Promise((resolve, reject) => {
    req.session.destroy((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

function setFlash(req, type, message) {
  req.session.flash = { type, message };
}

function safeRedirectPath(rawPath, fallback = '/') {
  if (typeof rawPath !== 'string') return fallback;

  const path = rawPath.trim();
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) {
    return fallback;
  }

  return path;
}

function getSessionCookieOptions(config) {
  return {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: config.nodeEnv === 'production',
  };
}

function clearSessionCookie(req, res, config) {
  const cookieName = req.app?.get('sessionCookieName') || config.session.cookieName || 'football.sid';
  res.clearCookie(cookieName, getSessionCookieOptions(config));
}

module.exports = {
  clearSessionCookie,
  destroySession,
  getSessionCookieOptions,
  regenerateSession,
  safeRedirectPath,
  saveSession,
  setFlash,
};
