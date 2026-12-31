const AppError = require('./AppError');
const formatMoney = require('./formatMoney');
const { bookingStatusMeta, paymentStatusMeta } = require('./booking');
const { paymentActionState } = require('./payment');

function validAmount(value) {
  return (typeof value === 'number' || typeof value === 'string')
    && /^\d{1,10}(?:\.\d{1,2})?$/.test(String(value));
}

function money(value) {
  return validAmount(value) ? formatMoney(value) : 'Cần kiểm tra';
}

function readReview(body) {
  if (body?.confirmed !== '1' || !validAmount(body.expectedTotal)
    || typeof body.expectedVersion !== 'string' || !/^\d{1,10}$/.test(body.expectedVersion)) {
    throw new AppError('Vui lòng kiểm tra lại thông tin và xác nhận thao tác.', 409, 'REVIEW_REQUIRED');
  }
  return { total: Number(body.expectedTotal), version: body.expectedVersion };
}

function transactionState(booking, invoice) {
  const status = bookingStatusMeta(booking.trang_thai_dat);
  const state = {
    booking: status.label, payment: 'Cần kiểm tra', totalLabel: 'Tổng đã ghi',
    description: 'Thông tin đơn hoặc số tiền cần được kiểm tra. Vui lòng liên hệ chủ sân.',
    canPay: false, canEdit: false, canCancel: false, paid: false, cancelled: false, needsReview: true,
  };
  if (!invoice?.ma_thanh_toan) {
    return { ...state, description: 'Không tìm thấy hóa đơn. Vui lòng liên hệ chủ sân để kiểm tra.' };
  }
  const paid = invoice.trang_thai_thanh_toan === 'Da thanh toan';
  if (!paid && invoice.trang_thai_thanh_toan !== 'Chua thanh toan') {
    return { ...state, description: 'Không xác định được trạng thái thanh toán. Vui lòng liên hệ chủ sân.' };
  }
  const amounts = [invoice.tong_tien_san, invoice.tong_tien_dich_vu, invoice.tong_tien];
  if (!amounts.every(validAmount)) return state;
  if (status.key === 'cancelled' && !paid && amounts.every(value => Number(value) === 0)) {
    return { ...state, needsReview: false, cancelled: true, payment: 'Không cần thanh toán',
      totalLabel: 'Tổng sau hủy', description: 'Đơn đã hủy. Các dịch vụ trước khi hủy chỉ được giữ để đối chiếu.' };
  }
  if (!invoice.totalsValid || !['confirmed', 'pending'].includes(status.key)) return state;
  if (status.key === 'pending') {
    return paid ? state : { ...state, needsReview: false, canCancel: booking.canCancel,
      payment: 'Chưa thể thanh toán', totalLabel: 'Tổng hiện tại',
      description: 'Bạn có thể thêm dịch vụ và thanh toán sau khi chủ sân xác nhận.' };
  }
  if (paid) {
    return { ...state, needsReview: false, paid: true, payment: 'Đã thanh toán',
      totalLabel: 'Đã thanh toán', description: 'Thanh toán đã được ghi nhận trong hệ thống. Không chuyển tiền thật.' };
  }
  const actions = paymentActionState({ ...invoice, trang_thai_dat: booking.trang_thai_dat });
  return { ...state, needsReview: false, canPay: actions.canPay, canEdit: actions.canEditServices,
    canCancel: booking.canCancel, payment: 'Chưa thanh toán', totalLabel: 'Tổng thanh toán',
    description: 'Chỉ ghi nhận thanh toán trong hệ thống. Không chuyển tiền thật.' };
}

function invoiceStatus(row) {
  // Management reads the reconciled SQL state. Customer history verifies
  // invoice lines only after pagination, via the existing transaction state.
  const result = row.financial_state;
  const state = result ? null : transactionState(row, row);
  const raw = paymentStatusMeta(row.trang_thai_thanh_toan);
  if (state?.cancelled || result === 'not_required') {
    return { key: 'cancelled', className: 'payment-unknown', tone: 'muted', label: 'Không cần thanh toán' };
  }
  if (state ? state.needsReview : !['paid', 'unpaid', 'not_eligible'].includes(result)) {
    return { key: 'unknown', className: 'payment-unknown', tone: 'danger',
      label: row.ma_thanh_toan ? 'Cần kiểm tra' : 'Chưa có hóa đơn' };
  }
  const label = result === 'not_eligible' ? 'Chưa thể thanh toán' : state?.payment || raw.label;
  return { ...raw, label, tone: raw.key === 'paid' ? 'success' : 'warning' };
}

module.exports = { transactionState, money, readReview, invoiceStatus };
