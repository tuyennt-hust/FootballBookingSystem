const adminService = require('../services/adminService');
const records = require('../services/adminRecordsService');
const { hasPitchImage } = require('../middlewares/uploadMiddleware');
const { asyncHandler, jsonHandler, moduleStatus } = require('../utils/httpHandlers');
const { saveSession, setFlash } = require('../utils/session');

function adminPage(view, title, pageDescription, load) {
  return asyncHandler(async (req, res) => {
    const data = await load(req);
    return res.render(view, { title, pageDescription, ...data });
  });
}

const accountList = '/admin/tai-khoan';
const areaList = '/admin/khu-vuc';

// Only carry list filters. Never use a submitted URL as a redirect target.
function directoryBack(path, back) {
  if (typeof back !== 'string' || back.length > 1600) return path;
  const keys = path === areaList ? ['q','usage','sort','page'] : ['q','role','status','sort','page'];
  const source = new URLSearchParams(back);
  const params = new URLSearchParams();
  for (const key of keys) if (source.get(key)) params.set(key, source.get(key));
  return params.size ? path + '?' + params : path;
}

function areaForm(req, res, error) {
  const id = req.params.areaId;
  const title = id ? 'Chỉnh sửa khu vực' : 'Thêm khu vực';
  const field = { INVALID_AREA_NAME: 'name', INVALID_DISTRICT: 'district' }[error?.code];
  return res.status(error?.status || 200).render('admin/area-form', {
    title, pageDescription: title, id, field, message: error?.message,
    back: directoryBack(areaList, req.body.back), stale: error?.code === 'AREA_CHANGED',
    area: { ten_khu_vuc: req.body.name, quan_huyen: req.body.district, revision: req.body.revision },
  });
}

function previewStatus(unlock) {
  return adminPage('admin/lock-preview', unlock ? 'Xác nhận mở khóa' : 'Xác nhận khóa tài khoản',
    'Kiểm tra ảnh hưởng trước khi thay đổi.', async req => ({
      ...await adminService.lockPreview(req.params.accountId, req.query, req.session.user, unlock),
      back: directoryBack(accountList, req.query.back),
    }));
}

function flashRedirect(action, successMessage, redirectTo, editForm = false) {
  return asyncHandler(async (req, res) => {
    try {
      const value = await action(req, true);
      setFlash(req, 'success', successMessage(value));
    } catch (error) {
      if (!error.status || error.status >= 500) throw error;
      if (editForm && [409, 422].includes(error.status)) return areaForm(req, res, error);
      if (redirectTo === accountList) throw error;
      setFlash(req, 'warning', error.message);
    }
    await saveSession(req);
    return res.redirect(directoryBack(redirectTo, req.body.back));
  });
}

function getDashboard(req) {
  return adminService.getDashboard(req.session.user);
}

function getAccounts(req) {
  return adminService.getAccounts(req.query, req.session.user);
}

function setAccountStatus(req, web = false) {
  return adminService.setAccountStatus(req.params.accountId, req.body.status, req.session.user, web ? req.body : undefined);
}

function getAreas(req) {
  return adminService.getAreas(req.session.user);
}

function createArea(req) {
  return adminService.createArea(req.body, req.session.user);
}

function updateArea(req, web = false) {
  return adminService.updateArea(req.params.areaId, req.body, req.session.user, web ? req.body.revision || '' : undefined);
}

function deleteArea(req, web = false) {
  return adminService.deleteArea(req.params.areaId, req.session.user, web ? req.body : undefined);
}

function getPitches(req) {
  return adminService.getPitches(req.query, req.session.user);
}

// Inspection pages use reconciled booking keys. Keep the existing JSON list contracts.
function recordPages(section, title, detailTitle) {
  return {
    list: adminPage('admin/' + section, title, title,
      req => records.getList(section, req.query, req.session.user, hasPitchImage)),
    detail: adminPage(section === 'pitches' ? 'admin/pitch-detail' : 'admin/transaction-detail',
      detailTitle, detailTitle, req => records.getDetail(
        section, req.params.id, req.query, req.session.user, hasPitchImage,
      )),
  };
}

const pitchPages = recordPages('pitches', 'Quản lý sân bóng', 'Chi tiết sân bóng');
const bookingPages = recordPages('bookings', 'Đơn đặt sân', 'Chi tiết đơn đặt sân');
const invoicePages = recordPages('invoices', 'Hóa đơn và đối soát', 'Chi tiết đối soát');

function getBookings(req) {
  return adminService.getBookings(req.query, req.session.user);
}

function getInvoices(req) {
  return adminService.getInvoices(req.query, req.session.user);
}

function getStatistics(req) {
  return adminService.getStatistics(req.session.user);
}

module.exports = {
  status: moduleStatus('admin', adminService),

  dashboardPage: adminPage(
    'admin/dashboard', 'Dashboard quản trị',
    'Tổng quan toàn hệ thống Football Booking.', getDashboard,
  ),
  accountsPage: adminPage(
    'admin/accounts', 'Quản lý tài khoản',
    'Khóa, mở khóa và theo dõi tài khoản hệ thống.', getAccounts,
  ),
  accountDetail: adminPage(
    'admin/account-detail', 'Chi tiết tài khoản', 'Thông tin và phạm vi tài khoản.',
    async req => ({
      ...await adminService.getAccountDetail(req.params.accountId, req.session.user),
      back: directoryBack(accountList, req.query.back),
    }),
  ),
  lockPreview: previewStatus(false),
  unlockPreview: previewStatus(true),
  setAccountStatus: flashRedirect(
    setAccountStatus, account => `Đã chuyển ${account.ten_dang_nhap} sang ${account.statusMeta.label}.`,
    '/admin/tai-khoan',
  ),
  areasPage: adminPage(
    'admin/areas', 'Quản lý khu vực',
    'Quản lý danh mục khu vực sân bóng.', req => adminService.getAreaPage(req.query, req.session.user),
  ),
  newArea: adminPage('admin/area-form', 'Thêm khu vực', 'Thêm khu vực sân bóng.', req => ({
    id: null, area: {}, back: directoryBack(areaList, req.query.back),
  })),
  editArea: adminPage('admin/area-form', 'Chỉnh sửa khu vực', 'Sửa khu vực sân bóng.', async req => ({
    id: req.params.areaId, area: await adminService.getArea(req.params.areaId, req.session.user),
    back: directoryBack(areaList, req.query.back),
  })),
  deleteAreaPreview: adminPage('admin/area-delete', 'Xóa khu vực', 'Kiểm tra trước khi xóa.', async req => ({
    area: await adminService.getArea(req.params.areaId, req.session.user),
    back: directoryBack(areaList, req.query.back),
  })),
  createArea: flashRedirect(
    createArea, area => `Đã thêm khu vực ${area.ten_khu_vuc} (${area.ma_khu_vuc}).`,
    areaList, true,
  ),
  updateArea: flashRedirect(
    updateArea, area => `Đã cập nhật khu vực ${area.ten_khu_vuc}.`,
    areaList, true,
  ),
  deleteArea: flashRedirect(
    deleteArea, area => `Đã xóa khu vực ${area.ten_khu_vuc}.`,
    '/admin/khu-vuc',
  ),
  pitchesPage: pitchPages.list,
  pitchDetailPage: pitchPages.detail,
  bookingsPage: bookingPages.list,
  bookingDetailPage: bookingPages.detail,
  invoicesPage: invoicePages.list,
  invoiceDetailPage: invoicePages.detail,
  statisticsPage: adminPage(
    'admin/statistics', 'Báo cáo và thống kê',
    'Các chỉ số doanh thu và hành vi sử dụng hệ thống.', getStatistics,
  ),

  apiDashboard: jsonHandler(getDashboard),
  apiAccounts: jsonHandler(getAccounts),
  apiSetAccountStatus: jsonHandler(setAccountStatus),
  apiAreas: jsonHandler(getAreas),
  apiCreateArea: jsonHandler(createArea, 201),
  apiUpdateArea: jsonHandler(updateArea),
  apiDeleteArea: jsonHandler(deleteArea),
  apiPitches: jsonHandler(getPitches),
  apiBookings: jsonHandler(getBookings),
  apiInvoices: jsonHandler(getInvoices),
  apiStatistics: jsonHandler(getStatistics),
};
