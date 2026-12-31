const bookingService = require('../services/bookingService');
const paymentService = require('../services/paymentService');
const { hasPitchImage } = require('../middlewares/uploadMiddleware');
const { setFlash, saveSession } = require('../utils/session');
const { transactionState, money, readReview } = require('../utils/transaction');
const { historyContext, bookingTime } = require('../utils/customerHistory');
const AppError = require('../utils/AppError');

async function render(req, res, isInvoice, operation = '', failure = null) {
  const user = req.session.user;
  const now = new Date();
  const data = await paymentService.getTransactionData(req.params.bookingId, user, hasPitchImage, now);
  const { booking, invoice } = data;
  if (isInvoice && !invoice) throw new AppError('Không tìm thấy hóa đơn.', 404, 'INVOICE_NOT_FOUND');
  Object.assign(booking, bookingTime(booking, now));
  const state = transactionState(booking, invoice);
  if (booking.timeKey === 'expired' && !state.needsReview) {
    state.description = booking.timeHeading + '. Chủ sân không thể xác nhận đơn này nữa.';
  }
  const rebookUrl = booking.trang_thai === 'Hoat dong' && ['past', 'expired', 'cancelled'].includes(booking.timeKey)
    ? '/san-bong/' + encodeURIComponent(booking.ma_san) : '';
  const unavailable = operation === 'pay' ? !state.canPay : operation === 'cancel' && !state.canCancel;
  const notice = failure?.message || (unavailable ? 'Trạng thái đơn đã thay đổi. Vui lòng kiểm tra lại.' : '');
  res.set('Cache-Control', 'private, no-store');
  return res.status(failure?.status || (unavailable ? 409 : 200)).render(isInvoice ? 'payment/invoice' : 'booking/detail', {
    rebookUrl, historyReturnUrl: historyContext(req.query).historyUrl(),
    ...data, state, money, isInvoice, transactionPage: true, notice,
    confirmation: unavailable || failure ? '' : operation,
    customerName: user.fullName || user.username,
    title: (isInvoice ? 'Hóa đơn ' : 'Đơn đặt sân ') + booking.ma_dat_san,
    pageDescription: 'Thông tin đặt sân và chi phí của bạn.',
  });
}

function transaction(operation) {
  return async (req, res, next) => {
    const source = req.method === 'POST' ? req.body.source : req.query.source;
    const isInvoice = operation === 'pay' || (operation === 'cancel' && source === 'invoice');
    try {
      if (req.method !== 'POST') return await render(req, res, isInvoice, operation);
      const id = req.params.bookingId;
      try {
        const review = readReview(req.body);
        const apply = operation === 'pay' ? paymentService.pay : bookingService.cancelBooking;
        await apply(id, req.session.user, review);
      } catch (error) {
        if (error.status === 409) return await render(req, res, isInvoice, '', error);
        throw error;
      }
      setFlash(req, 'success', operation === 'pay'
        ? `Đã ghi nhận thanh toán cho đơn ${id} trong hệ thống.`
        : `Đã hủy đơn ${id}. Khung giờ đã được mở lại.`);
      await saveSession(req);
      return res.redirect('/dat-san/' + encodeURIComponent(id) + (isInvoice ? '/hoa-don' : ''));
    } catch (error) {
      return next(error);
    }
  };
}

module.exports = {
  detail: (req, res, next) => render(req, res, false).catch(next),
  invoice: (req, res, next) => render(req, res, true).catch(next),
  pay: transaction('pay'),
  cancel: transaction('cancel'),
};
