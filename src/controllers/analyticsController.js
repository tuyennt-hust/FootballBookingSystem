const { asyncHandler } = require('../utils/httpHandlers');
const { getReport } = require('../services/analyticsService');

module.exports = asyncHandler(async (req, res) => {
  const report = await getReport(req.session.user, req.query);
  res.render('admin/statistics', {
    title: 'Báo cáo và thống kê',
    pageDescription: 'Doanh thu, dịch vụ và tình hình đặt sân theo kỳ.',
    ...report,
  });
});
