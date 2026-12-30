const express = require('express');
const paymentController = require('../controllers/paymentController');
const transaction = require('../controllers/transactionController');
const { requireRole } = require('../middlewares/authMiddleware');

const router = express.Router();
const customerOnly = requireRole('Khach hang');

router.get('/dat-san/:bookingId/hoa-don', customerOnly, transaction.invoice);
router.get('/dat-san/:bookingId/dich-vu', customerOnly, paymentController.servicesPage);
router.get('/dat-san/:bookingId/dich-vu/:serviceId/xoa', customerOnly, paymentController.servicesPage);
router.post('/dat-san/:bookingId/dich-vu', customerOnly, paymentController.addService);
router.post('/dat-san/:bookingId/dich-vu/:serviceId/xoa', customerOnly, paymentController.removeService);
router.get('/dat-san/:bookingId/thanh-toan', customerOnly, transaction.pay);
router.post('/dat-san/:bookingId/thanh-toan', customerOnly, transaction.pay);

module.exports = router;
