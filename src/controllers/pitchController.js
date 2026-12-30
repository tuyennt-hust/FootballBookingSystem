const { jsonHandler, moduleStatus } = require('../utils/httpHandlers');
const pitchService = require('../services/pitchService');
const { hasPitchImage } = require('../middlewares/uploadMiddleware');

module.exports = {
  status: moduleStatus('pitch', pitchService),

  async listPage(req, res, next) {
    try {
      const data = await pitchService.getPublicPitchList(req.query, hasPitchImage);
      res.render('pitch/list', {
        title: 'Danh sách sân bóng',
        pageDescription: 'Danh sách sân bóng đang hoạt động trong hệ thống.',
        ...data,
      });
    } catch (error) {
      next(error);
    }
  },

  async detailPage(req, res, next) {
    try {
      const data = await pitchService.getPublicPitchDetail(req.params.pitchId, req.query);
      res.render('pitch/detail', {
        title: data.pitch.ten_san,
        pageDescription: `Xem thông tin và lịch trống của ${data.pitch.ten_san}.`,
        ...data,
      });
    } catch (error) {
      next(error);
    }
  },

  availability: jsonHandler(req => pitchService.getPublicAvailability(req.params.pitchId, req.query)),
};
