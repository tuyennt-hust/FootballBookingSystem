const { jsonHandler, moduleStatus } = require('../utils/httpHandlers');
const customerService = require('../services/customerService');

module.exports = {
  status: moduleStatus('customer', customerService),

  summary: jsonHandler(req => customerService.getSummary(req.session.user)),
};
