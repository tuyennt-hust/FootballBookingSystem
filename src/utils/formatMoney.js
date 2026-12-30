module.exports = function formatMoney(value, locale = 'vi-VN', currency = 'VND') {
  const options = { style: 'currency', currency };
  if (currency === 'VND') options.maximumFractionDigits = 2;
  return new Intl.NumberFormat(locale, options).format(Number(value) || 0);
};
