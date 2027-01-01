const { jsonHandler, moduleStatus } = require('../utils/httpHandlers');
const multer = require('multer');
const ownerService = require('../services/ownerService');
const { bookingOrigin, bookingUrl, lifecycle, options } = require('../utils/ownerBookings');
const {
  removePublicPitchImage,
  hasPitchImage,
  persistPitchUpload,
} = require('../middlewares/uploadMiddleware');
const { saveSession, setFlash } = require('../utils/session');

function uploadErrorMessage(error) {
  if (error instanceof multer.MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') return 'Chọn ảnh nhỏ hơn 5 MB.';
    if (error.code === 'LIMIT_UNEXPECTED_FILE' || error.code === 'LIMIT_FILE_COUNT') {
      return 'Chỉ được tải lên một ảnh sân.';
    }
    return 'Không thể xử lý ảnh tải lên. Vui lòng chọn ảnh khác.';
  }
  return error.message;
}

function formDataFromBody(body = {}, pitchId = '') {
  return {
    ma_san: pitchId,
    ten_san: String(body.name || '').trim(),
    dia_chi: String(body.address || '').trim(),
    loai_san: String(body.pitchType || '').trim(),
    gia_thue: String(body.price || '').trim(),
    ma_khu_vuc: String(body.areaId || '').trim(),
  };
}

async function renderPitchFormError(req, res, error, mode) {
  const pitchId = mode === 'edit' ? req.params.pitchId : null;
  const data = await ownerService.getPitchForm(pitchId, req.session.user, hasPitchImage);
  const existingPitch = data.pitch;
  const field = {
    INVALID_PITCH_NAME: 'name', INVALID_PITCH_ADDRESS: 'address', INVALID_PITCH_TYPE: 'pitchType',
    INVALID_AREA: 'areaId', AREA_NOT_FOUND: 'areaId', INVALID_PRICE: 'price',
    INVALID_IMAGE_CONTENT: 'image', INVALID_IMAGE_TYPE: 'image',
  }[error.code];

  return res.status(error.status || 422).render('owner/pitch-form', {
    title: mode === 'edit' ? 'Chỉnh sửa sân' : 'Thêm sân mới',
    pageDescription: 'Quản lý thông tin sân bóng thuộc tài khoản chủ sân.',
    mode,
    ...data,
    pitch: {
      ...(existingPitch || {}),
      ...formDataFromBody(req.body, existingPitch?.ma_san || ''),
      imageUrl: existingPitch?.imageUrl || '/images/pitch-default.svg',
    },
    formError: uploadErrorMessage(error),
    invalidField: error instanceof multer.MulterError ? 'image' : field,
    stale: existingPitch && req.body?.revision !== undefined && existingPitch.revision !== req.body.revision,
  });
}

async function renderPitchStatus(req, res, error = null) {
  const data = await ownerService.getPitchStatus(req.params.pitchId, req.session.user);
  return res.status(error?.status || 200).render('owner/pitch-status', {
    ...data, title: 'Đổi trạng thái sân', pageDescription: 'Kiểm tra lịch trước khi thay đổi trạng thái vận hành.',
    formError: error?.message, selected: req.body?.status, conflictId: error?.details?.bookingId,
  });
}

module.exports = {
  pitchImageError(error, req, res, next) {
    const invalidImage = error instanceof multer.MulterError
      || ['INVALID_IMAGE_CONTENT', 'INVALID_IMAGE_TYPE'].includes(error.code);
    if (!invalidImage || !req.accepts('html')) return next(error);
    // Multer can reject before the normal deferred CSRF check runs.
    const { multipartCsrfProtection } = require('../middlewares/csrfMiddleware');
    return multipartCsrfProtection(req, res, csrfError => {
      if (csrfError) return next(csrfError);
      return renderPitchFormError(req, res, error, req.params.pitchId ? 'edit' : 'create').catch(next);
    });
  },

  status: moduleStatus('owner', ownerService),

  async dashboardPage(req, res, next) {
    try {
      const data = await ownerService.getOverview(req.session.user);
      return res.render('owner/dashboard', {
        title: 'Vận hành hôm nay',
        pageDescription: 'Tổng quan sân bóng và đơn đặt sân cần xử lý.',
        ...data,
      });
    } catch (error) {
      return next(error);
    }
  },

  async schedulePage(req, res, next) {
    try {
      const data = await ownerService.getSchedule(req.query, req.session.user);
      return res.render('owner/schedule', {
        title: 'Lịch sân',
        pageDescription: 'Theo dõi từng ca đá và xác nhận đơn đặt sân.',
        ...data,
      });
    } catch (error) {
      return next(error);
    }
  },

  async pitchListPage(req, res, next) {
    try {
      const data = await ownerService.getPitchPage(req.query, req.session.user, hasPitchImage);
      return res.render('owner/pitch-list', {
        title: 'Quản lý sân bóng',
        pageDescription: 'Danh sách sân thuộc tài khoản chủ sân đang đăng nhập.',
        ...data,
      });
    } catch (error) {
      return next(error);
    }
  },

  async newPitchPage(req, res, next) {
    try {
      const data = await ownerService.getPitchForm(null, req.session.user);
      return res.render('owner/pitch-form', {
        title: 'Thêm sân mới',
        pageDescription: 'Thêm sân bóng mới vào hệ thống.',
        mode: 'create',
        ...data,
        pitch: null,
        formError: null,
      });
    } catch (error) {
      return next(error);
    }
  },

  async createPitch(req, res, next) {
    const imageUrl = req.file ? `/uploads/pitches/${req.file.filename}` : null;

    try {
      const pitch = await persistPitchUpload(req, res, () =>
        ownerService.createPitch(req.body, req.session.user, imageUrl));
      if (!pitch) return undefined;
      setFlash(req, 'success', `Đã thêm sân ${pitch.ten_san} (${pitch.ma_san}).`);
      await saveSession(req);
      return res.redirect('/chu-san/san-bong');
    } catch (error) {
      if (error.status && error.status < 500) {
        try {
          return await renderPitchFormError(req, res, error, 'create');
        } catch (renderError) {
          return next(renderError);
        }
      }
      return next(error);
    }
  },

  async editPitchPage(req, res, next) {
    try {
      const data = await ownerService.getPitchForm(req.params.pitchId, req.session.user, hasPitchImage);
      return res.render('owner/pitch-form', {
        title: `Chỉnh sửa ${data.pitch.ten_san}`,
        pageDescription: 'Cập nhật thông tin sân bóng.',
        mode: 'edit',
        ...data,
        formError: null,
      });
    } catch (error) {
      return next(error);
    }
  },

  async updatePitch(req, res, next) {
    const imageUrl = req.file ? `/uploads/pitches/${req.file.filename}` : null;

    try {
      const result = await persistPitchUpload(req, res, () =>
        ownerService.updatePitch(req.params.pitchId, req.body, req.session.user, imageUrl));
      if (!result) return undefined;

      if (imageUrl && result.previousImageUrl !== imageUrl) {
        removePublicPitchImage(result.previousImageUrl, 'replaced');
      }

      setFlash(req, 'success', `Đã cập nhật sân ${result.pitch.ten_san}.`);
      await saveSession(req);
      return res.redirect('/chu-san/san-bong');
    } catch (error) {
      if (error.status && error.status < 500) {
        try {
          return await renderPitchFormError(req, res, error, 'edit');
        } catch (renderError) {
          return next(renderError);
        }
      }
      return next(error);
    }
  },

  async pitchStatusPage(req, res, next) {
    try {
      return await renderPitchStatus(req, res);
    } catch (error) {
      return next(error);
    }
  },

  async updatePitchStatus(req, res, next) {
    try {
      const pitch = await ownerService.changePitchStatus(
        req.params.pitchId,
        req.body,
        req.session.user,
      );
      setFlash(req, 'success', `Đã chuyển ${pitch.ten_san} sang trạng thái ${pitch.statusMeta.label}.`);
      await saveSession(req);
      return res.redirect('/chu-san/san-bong');
    } catch (error) {
      if ([409, 422].includes(error.status)) return renderPitchStatus(req, res, error).catch(next);
      return next(error);
    }
  },

  async bookingListPage(req, res, next) {
    try {
      const data = await ownerService.getBookingList(req.query, req.session.user);
      return res.render('owner/booking-list', {
        title: 'Đơn đặt sân',
        bookingUrl, options,
        pageDescription: 'Xem và xác nhận các đơn đặt sân thuộc hệ thống sân của bạn.',
        ...data,
      });
    } catch (error) {
      return next(error);
    }
  },

  async bookingDetailPage(req, res, next) {
    try {
      const booking = await ownerService.getBookingDetail(req.params.bookingId, req.session.user);
      return res.render('owner/booking-detail', {
        title: `Đơn ${booking.ma_dat_san}`,
        ...(req.get('X-Booking-Panel') === '1' ? { layout: false } : {}),
        back: bookingOrigin(req.query.back),
        events: lifecycle(booking),
        pageDescription: 'Chi tiết đơn đặt sân dành cho chủ sân.',
        booking,
      });
    } catch (error) {
      return next(error);
    }
  },

  async confirmBooking(req, res, next) {
    const back = bookingOrigin(req.body?.back);
    try {
      const booking = await ownerService.confirmBooking(req.params.bookingId, req.session.user);
      setFlash(req, 'success', `Đã xác nhận đơn ${booking.ma_dat_san}.`);
      await saveSession(req);
      return res.redirect(back || `/chu-san/don-dat-san/${encodeURIComponent(booking.ma_dat_san)}`);
    } catch (error) {
      if (error.status && error.status < 500) {
        setFlash(req, 'warning', error.message);
        await saveSession(req);
        return res.redirect(back || `/chu-san/don-dat-san/${encodeURIComponent(req.params.bookingId)}`);
      }
      return next(error);
    }
  },

  apiDashboard: jsonHandler(req => ownerService.getDashboard(req.session.user)),

  apiPitches: jsonHandler(req => ownerService.getPitchList(req.session.user)),

  apiBookings: jsonHandler(req => ownerService.getBookingList(req.query, req.session.user)),

  apiConfirmBooking: jsonHandler(req => ownerService.confirmBooking(req.params.bookingId, req.session.user)),
};
