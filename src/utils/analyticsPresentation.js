const axis = new Intl.NumberFormat('vi-VN', { notation: 'compact', maximumSignificantDigits: 3 });

function monthIndex(date) {
  return Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
}

function monthStart(index) {
  const year = String(Math.floor(index / 12)).padStart(4, '0');
  return year + '-' + String(index % 12 + 1).padStart(2, '0') + '-01';
}

// SQL returns at most twelve active months, newest first. Only fill gaps
// when the whole requested calendar interval fits inside that limit.
function timeline(monthly, { from, to }) {
  const start = from && monthIndex(from);
  const span = from && to ? monthIndex(to) - start + 1 : 0;
  const continuous = span > 0 && span <= 12;
  let rows;
  if (continuous) {
    const byMonth = new Map(monthly.map(row => [row.thang, row]));
    rows = Array.from({ length: span }, (_, offset) => {
      const thang = monthStart(start + offset);
      return byMonth.get(thang) || { thang, gap: true };
    });
  } else {
    rows = monthly.slice().reverse();
  }
  // Approximation is only for SVG coordinates and axis ticks. The table
  // always formats the original NUMERIC strings.
  const peak = Math.max(0, ...monthly.map(row => Number(row.tong_doanh_thu) || 0));
  const ticks = peak ? [peak, peak / 2, 0].map(n => axis.format(n)) : [];
  return { rows, continuous, peak, ticks };
}

function statusBands(distribution) {
  let start = 0;
  const bands = ['confirmed', 'pending', 'cancelled'].map(key => {
    const { count, rate } = distribution[key];
    const band = { key, start, count, rate };
    start += count;
    return band;
  });
  const count = distribution.total - start;
  if (count > 0) {
    bands.push({ key: 'unknown', start, count, rate: Math.round(count * 10000 / distribution.total) / 100 });
  }
  return bands;
}

module.exports = { timeline, statusBands };
