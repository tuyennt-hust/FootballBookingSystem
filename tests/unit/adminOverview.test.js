const test = require('node:test');
const assert = require('node:assert/strict');
const ejs = require('ejs');
const formatMoney = require('../../src/utils/formatMoney');

test('admin attention links retain booking identity even without an invoice', async () => {
  const html = await ejs.renderFile('views/admin/dashboard.ejs', {
    formatMoney, roleCounts: {}, recentBookings: [], recentPayments: [],
    stats: {
      totalAccounts: 12, lockedAccounts: 2, totalPitches: 5, activePitches: 4,
      totalBookings: 7, pendingBookings: 2, confirmedBookings: 4, cancelledBookings: 1,
      unpaidInvoices: 1, outstanding: '270000.00', paidRevenue: '452000.00',
      paidCount: 2, undatedCount: 2, financialExceptions: 1,
    },
    review: [{ ma_dat_san: 'DS803', financial_state: 'missing_invoice', ten_san: '<Sân>' }],
    revenueAreas: [],
  });
  assert.match(html, /href="\/admin\/don-dat-san\/DS803"/);
  assert.match(html, /Thiếu hóa đơn/);
  assert.match(html, /&lt;Sân&gt;/);
  assert.match(html, /href="\/admin\/hoa-don\?finance=unpaid"/);
  assert.match(html, /href="\/admin\/hoa-don\?finance=paid"/);
  assert.match(html, /href="\/admin\/hoa-don\?finance=undated"/);
  assert.match(html, /452\.000/);
  assert.doesNotMatch(html, /href="[^"]*undefined/);
});

test('statistics distinguish playing months from payment dates and empty datasets', async () => {
  const html = await ejs.renderFile('views/admin/statistics.ejs', {
    formatMoney, cancellation: { total: 0, cancelled: 0, rate: 0 },
    segmentCounts: {}, monthly: [], areas: [], pitches: [], services: [], topCustomers: [],
  });
  assert.match(html, /ngày đá/);
  assert.match(html, /ngày thanh toán/);
  assert.equal(html.match(/class="mg-empty"/g)?.length, 5);
  assert.doesNotMatch(html, /0[,.]00%|NaN|undefined/);
});
