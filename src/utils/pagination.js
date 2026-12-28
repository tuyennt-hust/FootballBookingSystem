function normalizePage(value) {
  const page = Number.parseInt(value, 10);
  return Number.isInteger(page) && page > 0 ? page : 1;
}

function pageBounds(page, pageSize) {
  return { limit: pageSize, offset: (page - 1) * pageSize };
}

function pageMetadata(page, pageSize, totalItems) {
  return { page, pageSize, totalItems, totalPages: Math.max(1, Math.ceil(totalItems / pageSize)) };
}

module.exports = { normalizePage, pageBounds, pageMetadata };
