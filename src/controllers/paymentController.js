const { jsonHandler, moduleStatus } = require('../utils/httpHandlers');
const paymentService = require('../services/paymentService');
const serviceGroups = require('../utils/serviceGroups');
const { transactionState, money } = require('../utils/transaction');
const { saveSession, setFlash } = require('../utils/session');

async function flashAndRedirect(req, res, message, type) {
  setFlash(req, type, message);
  await saveSession(req);
  return res.redirect(servicesPath(req));
}

function servicesPath(req) {
  return `/dat-san/${encodeURIComponent(req.params.bookingId)}/dich-vu`;
}

async function renderServices(req, res, next, error = null) {
  try {
    const data = await paymentService.getInvoiceData(req.params.bookingId, req.session.user);
    const groups = serviceGroups(data.selectedServices);
    const invalid = error?.code === 'INVALID_SERVICE_QUANTITY';
    const removeId = error ? '' : req.params.serviceId;
    const missing = removeId && !groups.some(group => group.id === removeId);
    return res.status(error?.status || (missing ? 404 : 200)).render('payment/services', {
      ...data, groups, removeId, servicesPage: true,
      formatMoney: money,
      cancelled: transactionState(data.invoice, data.invoice).cancelled,
      editable: data.actionState.canEditServices && data.invoice.totalsValid,
      title: 'Dịch vụ tại sân',
      pageDescription: 'Kiểm tra dịch vụ và chi phí cho đơn đặt sân.',
      selectedId: req.body?.serviceId || data.serviceCatalog[0]?.ma_dich_vu,
      quantity: typeof req.body?.quantity === 'string' ? req.body.quantity : '1',
      quantityError: invalid ? 'Nhập số nguyên từ 1 đến 20.' : '',
      notice: missing ? 'Dịch vụ không có trong đơn.' : invalid ? '' : error?.message,
    });
  } catch (failure) {
    return next(failure);
  }
}

function amount(value) {
  return typeof value === 'string' && /^\d+(?:\.\d{1,2})?$/.test(value) ? Number(value) : NaN;
}

function additionReview(body) {
  let prices;
  try {
    prices = JSON.parse(body.expectedPrices);
  } catch {
    // A missing or expired preview must be reviewed before committing.
    prices = null;
  }
  return { total: amount(body.expectedTotal), price: prices?.[body.serviceId] };
}

module.exports = {
  status: moduleStatus('payment', paymentService),
  servicesPage: renderServices,

  async addService(req, res, next) {
    try {
      await paymentService.addService(req.params.bookingId, req.body, req.session.user, additionReview(req.body));
      return await flashAndRedirect(req, res, 'Đã thêm dịch vụ vào hóa đơn.', 'success');
    } catch (error) {
      if (error.status && error.status < 500) {
        if (error.code === 'INVALID_SERVICE_QUANTITY' && !req.body.expectedPrices) {
          return flashAndRedirect(req, res, error.message, 'warning').catch(next);
        }
        return renderServices(req, res, next, error);
      }
      return next(error);
    }
  },

  async removeService(req, res, next) {
    try {
      await paymentService.removeService(
        req.params.bookingId,
        req.params.serviceId,
        req.session.user,
        {
          total: amount(req.body.expectedTotal),
          version: req.body.expectedVersion,
          amount: amount(req.body.expectedAmount),
          quantity: req.body.confirmed === '1' ? amount(req.body.expectedQuantity) : NaN,
        },
      );
      return await flashAndRedirect(req, res, 'Đã xóa dịch vụ khỏi hóa đơn.', 'success');
    } catch (error) {
      if (error.status && error.status < 500) {
        return renderServices(req, res, next, error);
      }
      return next(error);
    }
  },

  apiInvoice: jsonHandler(req => paymentService.getInvoiceData(req.params.bookingId, req.session.user)),

  apiAddService: jsonHandler(async req => {
    const bundle = await paymentService.addService(req.params.bookingId, req.body, req.session.user);
    return paymentService.presentInvoice(bundle);
  }),

  apiRemoveService: jsonHandler(async req => {
    const bundle = await paymentService.removeService(req.params.bookingId, req.params.serviceId, req.session.user);
    return paymentService.presentInvoice(bundle);
  }),

  apiPay: jsonHandler(async req => {
    const bundle = await paymentService.pay(req.params.bookingId, req.session.user);
    return paymentService.presentInvoice(bundle);
  }),
};
