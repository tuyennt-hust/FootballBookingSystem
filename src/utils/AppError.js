class AppError extends Error {
  constructor(message, status = 500, code = 'APP_ERROR', details = null, options = {}) {
    const opts = options && typeof options === 'object' ? options : {};
    const hasCause = Object.prototype.hasOwnProperty.call(opts, 'cause') && opts.cause !== undefined;
    super(message, hasCause ? { cause: opts.cause } : undefined);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.expose = typeof opts.expose === 'boolean'
      ? opts.expose
      : status >= 400 && status < 500;
    Error.captureStackTrace?.(this, AppError);
  }
}

module.exports = AppError;
