const adminService = require('../services/adminService');
const { asyncHandler, jsonHandler, moduleStatus } = require('../utils/httpHandlers');
const { saveSession, setFlash } = require('../utils/session');

function adminPage(view, title, pageDescription, load) {
  return asyncHandler(async (req, res) => {
    const data = await load(req);
    return res.render(view, { title, pageDescription, ...data });
  });
}

function flashRedirect(action, successMessage, redirectTo) {
  return asyncHandler(async (req, res) => {
    try {
      const value = await action(req);
      setFlash(req, 'success', successMessage(value));
    } catch (error) {
      if (!error.status || error.status >= 500) throw error;
      setFlash(req, 'warning', error.message);
    }
    await saveSession(req);
    return res.redirect(redirectTo);
  });
}

function getDashboard(req) {
  return adminService.getDashboard(req.session.user);
}

function getAccounts(req) {
  return adminService.getAccounts(req.query, req.session.user);
}

function setAccountStatus(req) {
  return adminService.setAccountStatus(req.params.accountId, req.body.status, req.session.user);
}

function getAreas(req) {
  return adminService.getAreas(req.session.user);
}

function createArea(req) {
  return adminService.createArea(req.body, req.session.user);
}

function updateArea(req) {
  return adminService.updateArea(req.params.areaId, req.body, req.session.user);
}

function deleteArea(req) {
  return adminService.deleteArea(req.params.areaId, req.session.user);
}

function getPitches(req) {
  return adminService.getPitches(req.query, req.session.user);
}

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
  lockPreview: adminPage(
    'admin/lock-preview', 'Xác nhận khóa tài khoản', 'Kiểm tra ảnh hưởng trước khi khóa.',
    req => adminService.lockPreview(req.params.accountId, req.query, req.session.user),
  ),
  setAccountStatus: flashRedirect(
    setAccountStatus, account => `Đã chuyển ${account.ten_dang_nhap} sang ${account.statusMeta.label}.`,
    '/admin/tai-khoan',
  ),
  areasPage: adminPage(
    'admin/areas', 'Quản lý khu vực',
    'Quản lý danh mục khu vực sân bóng.', getAreas,
  ),
  createArea: flashRedirect(
    createArea, area => `Đã thêm khu vực ${area.ten_khu_vuc} (${area.ma_khu_vuc}).`,
    '/admin/khu-vuc',
  ),
  updateArea: flashRedirect(
    updateArea, area => `Đã cập nhật khu vực ${area.ten_khu_vuc}.`,
    '/admin/khu-vuc',
  ),
  deleteArea: flashRedirect(
    deleteArea, area => `Đã xóa khu vực ${area.ten_khu_vuc}.`,
    '/admin/khu-vuc',
  ),
  pitchesPage: adminPage(
    'admin/pitches', 'Toàn bộ sân bóng',
    'Theo dõi sân bóng của tất cả chủ sân.', getPitches,
  ),
  bookingsPage: adminPage(
    'admin/bookings', 'Toàn bộ đơn đặt sân',
    'Theo dõi trạng thái đặt sân trên toàn hệ thống.', getBookings,
  ),
  invoicesPage: adminPage(
    'admin/invoices', 'Toàn bộ hóa đơn',
    'Theo dõi hóa đơn và tình trạng thanh toán.', getInvoices,
  ),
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
