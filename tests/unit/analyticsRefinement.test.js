const test = require('node:test');
const assert = require('node:assert/strict');
const ejs = require('ejs');
const formatMoney = require('../../src/utils/formatMoney');
const { filters } = require('../../src/services/analyticsService');
const { timeline, statusBands } = require('../../src/utils/analyticsPresentation');

test('open calendar filters and exact inclusive day cap', () => {
  for (const range of [{}, { from: '2024-02-29' }, { to: '9999-12-31' }, { from: '0100-01-01' }]) {
    assert.equal(filters(range).from, range.from || '');
    assert.equal(filters(range).to, range.to || '');
  }
  const from = '2024-01-01';
  for (const to of ['2026-12-30', '2026-12-31']) assert.equal(filters({ from, to }).to, to);
  for (const to of ['2027-01-01', '2024-02-30', '0000-01-01', '10000-01-01', ['2025-01-01']]) {
    assert.throws(() => filters({ from, to }), { status: 400 });
  }
});

const month = (key, value) => ({ thang: key+'-01', tong_doanh_thu: value, so_luot_dat: '1' });
test('calendar gaps never become revenue or known zero', () => {
  const data = [month('2027-01', '0.00'), month('2026-06', '9007199254740993.01')];
  const chart = timeline(data, { from: '2026-06-30', to: '2027-05-01' });
  assert.equal(chart.rows.length, 12);
  assert.equal(chart.rows[0].tong_doanh_thu, '9007199254740993.01');
  assert.equal(chart.rows[1].gap, true);
  assert.equal(chart.rows[7].tong_doanh_thu, '0.00');
  assert.equal(chart.rows.at(-1).thang, '2027-05-01');
  assert.equal(timeline(data, {}).rows.length, 2);
  assert.equal(timeline(data, {from:'2026-01-01',to:'2027-01-01'}).continuous, false);
  assert.equal(timeline([], {from:'2024-02-29',to:'2024-02-29'}).rows.length, 1);
});

test('segments use counts with no rounding gap and include unknown status', () => {
  const stages = statusBands({total: 20001, confirmed:{count:19999}, pending:{count:0}, cancelled:{count:1}});
  assert.deepEqual(stages.map(s => [s.start,s.count]), [[0,19999],[19999,0],[19999,1],[20000,1]]);
  assert.equal(stages.at(-1).key, 'unknown');
});

test('formatter reuse preserves decimal, alternate locale, zero and missing semantics', () => {
  assert.match(formatMoney('9007199254740993.01'), /9\.007\.199\.254\.740\.993,01/);
  assert.equal(formatMoney('0.00'), formatMoney(0));
  assert.equal(formatMoney(null), 'Cần kiểm tra');
  assert.equal(formatMoney('124.50','en-US','USD'), '$124.50');
});

async function render(query, undated, monthly = []) {
  return ejs.renderFile('views/admin/statistics.ejs', {
    formatMoney, period: filters(query), undated, owner: false, monthly,
    timeline: timeline(monthly, query), cancellation:{total:0, cancelled:0, rate:null},
    segmentCounts:{}, areas:[], pitches:[], services:[], topCustomers:[],
  });
}

test('payment warning depends on coverage, not the selected month', async () => {
  const html = await render({basis:'paid', from:'2026-06-01', pitch:'S01'}, 69);
  assert.match(html, /Dữ liệu ngày thanh toán chưa đầy đủ/);
  assert.match(html, /69 hóa đơn/);
  assert.match(html, /pitch=S01&amp;from=2026-06-01&amp;detail=paid/);
  assert.doesNotMatch(html, /id="cancellation"/);
  assert.doesNotMatch(await render({basis:'paid'}, 0), /an-warning/);
  assert.doesNotMatch(await render({}, 69), /an-warning/);
});

test('month chart represents empty, unknown and zero without artificial heights', async () => {
  const html = await render({from:'2026-01-01',to:'2026-03-31'}, 0,
    [month('2026-03', null),month('2026-01','0.00')]);
  assert.match(html, /Chưa rõ/);
  assert.match(html, /Không phát sinh/);
  assert.doesNotMatch(html, /NaN|Infinity|undefined/);
  assert.match(html, /height="0"/);
});
