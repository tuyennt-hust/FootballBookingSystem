function normalizeText(value, maxLength) {
  return String(value || '').trim().replace(/\s+/g, ' ').slice(0, maxLength);
}

function isCustomer(user) {
  return Boolean(user && user.role === 'Khach hang' && user.customerId);
}

module.exports = { normalizeText, isCustomer };
