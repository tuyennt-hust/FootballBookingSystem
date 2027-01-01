const express = require('express');
const ownerController = require('../controllers/ownerController');
const { requireRole } = require('../middlewares/authMiddleware');
const { multipartCsrfProtection } = require('../middlewares/csrfMiddleware');
const {
  cleanupUncommittedUpload,
  pitchImageUpload,
  removeUploadedFile,
  validatePitchImageSignature,
} = require('../middlewares/uploadMiddleware');

const router = express.Router();

function handlePitchUpload(req, res, next) {
  pitchImageUpload.single('image')(req, res, (error) => {
    if (error) {
      if (req.file) {
        removeUploadedFile(req.file, 'upload_error');
        req.file = null;
      }
      return next(error);
    }
    return next();
  });
}

function verifyMultipartCsrf(req, res, next) {
  return multipartCsrfProtection(req, res, (error) => {
    if (error) {
      removeUploadedFile(req.file, 'invalid_csrf');
      req.file = null;
    }
    return next(error);
  });
}

// Register cleanup before parsing. Multipart CSRF needs the parsed form fields.
const pitchUpload = [
  cleanupUncommittedUpload,
  handlePitchUpload,
  verifyMultipartCsrf,
  validatePitchImageSignature,
  ownerController.pitchImageError,
];

router.use('/chu-san', requireRole('Chu san'));

router.get('/chu-san/bao-cao', require('../controllers/analyticsController'));
router.get('/chu-san', ownerController.dashboardPage);
router.get('/chu-san/lich-san', ownerController.schedulePage);
router.get('/chu-san/san-bong', ownerController.pitchListPage);
router.get('/chu-san/san-bong/them', ownerController.newPitchPage);
router.post('/chu-san/san-bong', ...pitchUpload, ownerController.createPitch);
router.get('/chu-san/san-bong/:pitchId/chinh-sua', ownerController.editPitchPage);
router.post('/chu-san/san-bong/:pitchId/chinh-sua', ...pitchUpload, ownerController.updatePitch);
router.get('/chu-san/san-bong/:pitchId/trang-thai', ownerController.pitchStatusPage);
router.post('/chu-san/san-bong/:pitchId/trang-thai', ownerController.updatePitchStatus);

router.get('/chu-san/don-dat-san', ownerController.bookingListPage);
router.get('/chu-san/don-dat-san/:bookingId', ownerController.bookingDetailPage);
router.post('/chu-san/don-dat-san/:bookingId/xac-nhan', ownerController.confirmBooking);

module.exports = router;
