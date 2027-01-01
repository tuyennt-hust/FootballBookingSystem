// pg returns NUMERIC as text. Keep aggregate strings that cannot round-trip
// through a JS number at the database's two decimal places.
function amount(value) {
  if (!['string', 'number'].includes(typeof value) || !/^\d+(?:\.\d{1,2})?$/.test(String(value))) return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  const [whole, fraction = ''] = String(value).split('.');
  return number.toFixed(2) === `${whole}.${fraction.padEnd(2, '0')}` ? number : value;
}

// Reuse only the default locale/options. No formatted values are retained.
const vnd = new Intl.NumberFormat('vi-VN', {
  style: 'currency', currency: 'VND', maximumFractionDigits: 2,
});

module.exports = function formatMoney(value, locale = 'vi-VN', currency = 'VND') {
  if (amount(value) === null) return 'Cần kiểm tra';
  if (locale === 'vi-VN' && currency === 'VND') return vnd.format(value);
  const options = { style: 'currency', currency };
  if (currency === 'VND') options.maximumFractionDigits = 2;
  return new Intl.NumberFormat(locale, options).format(value);
};
module.exports.amount = amount;
