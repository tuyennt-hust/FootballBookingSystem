const express = require('express');
const authController = require('../controllers/authController');
const { requireAuth, requireGuest, requireRole } = require('../middlewares/authMiddleware');

const router = express.Router();

router.get('/dang-nhap', requireGuest, authController.showLogin);
router.post('/dang-nhap', requireGuest, authController.login);
router.get('/dang-ky', requireGuest, authController.showRegister);
router.post('/dang-ky', requireGuest, authController.register);
router.get('/tai-khoan', requireAuth, authController.profile);
router.get('/tai-khoan/chinh-sua', requireRole('Khach hang'), authController.edit);
router.post('/tai-khoan/chinh-sua', requireRole('Khach hang'), authController.updateProfile);
router.get('/tai-khoan/bao-mat', requireRole('Khach hang'), authController.security);
router.post('/tai-khoan/bao-mat', requireRole('Khach hang'), authController.changePassword);
router.post('/dang-xuat', requireAuth, authController.logout);

module.exports = router;
