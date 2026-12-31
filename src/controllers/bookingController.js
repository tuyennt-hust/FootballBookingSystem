const { jsonHandler, moduleStatus } = require('../utils/httpHandlers');
const bookingService = require('../services/bookingService');
const { saveSession, setFlash } = require('../utils/session');

const { checkoutLinks } = require('../services/pitchService');
const { hasPitchImage } = require('../middlewares/uploadMiddleware');

function selectionError(error, input, res, next) {
  const pitchError = ['INVALID_PITCH_ID', 'PITCH_NOT_FOUND'].includes(error.code);
  const dateError = ['INVALID_BOOKING_DATE', 'BOOKING_DATE_OUT_OF_RANGE'].includes(error.code);
  if (!pitchError && !dateError && !['TIME_SLOT_UNAVAILABLE', 'INVALID_TIME_SLOT'].includes(error.code)) {
    return next(error);
  }
  const links = checkoutLinks({ ...input, date: dateError ? null : input.date, slotId: null });
  return res.status(error.status).render('booking/prepare', {
    title: 'Kiểm tra lại lịch sân',
    checkoutPage: true,
    issue: error.message,
    changeUrl: pitchError ? links.listingUrl : links.changeUrl,
    changeLabel: pitchError ? 'Chọn sân khác' : 'Chọn ca khác',
  });
}

module.exports = {
  status: moduleStatus('booking', bookingService),

  async preparePage(req, res, next) {
    try {
      const data = await bookingService.prepareBooking(req.query, req.session.user, hasPitchImage);
      res.render('booking/prepare', {
        title: 'Kiểm tra yêu cầu đặt sân',
        checkoutPage: true,
        issue: null,
        pageDescription: 'Kiểm tra sân, ngày và khung giờ trước khi xác nhận đặt sân.',
        ...data,
      });
    } catch (error) {
      return selectionError(error, req.query, res, next);
    }
  },

  async create(req, res, next) {
    try {
      const booking = await bookingService.createBooking(req.body, req.session.user);
      setFlash(req, 'success', `Đã gửi yêu cầu ${booking.ma_dat_san}. Đang chờ chủ sân xác nhận.`);
      await saveSession(req);
      return res.redirect(`/dat-san/${encodeURIComponent(booking.ma_dat_san)}`);
    } catch (error) {
      return selectionError(error, req.body, res, next);
    }
  },

  async historyPage(req, res, next) {
    try {
      const data = await bookingService.historyPage(req.query, req.session.user, hasPitchImage);
      return res.render('booking/history', {
        title: 'Lịch đặt của tôi',
        pageDescription: 'Theo dõi các đơn đặt sân của bạn.',
        ...data,
      });
    } catch (error) {
      return next(error);
    }
  },

  apiList: jsonHandler(req => bookingService.getBookingHistory(req.query, req.session.user)),

  apiCreate: jsonHandler(req => bookingService.createBooking(req.body, req.session.user), 201),

  apiDetail: jsonHandler(req => bookingService.getBookingDetail(req.params.bookingId, req.session.user)),

  apiCancel: jsonHandler(req => bookingService.cancelBooking(req.params.bookingId, req.session.user)),
};
