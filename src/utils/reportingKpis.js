// Counts come from the same authorized period, before any detail status filter.
// Unknown statuses still contribute to the denominator. Round percentages once.
function bookingDistribution({ total, confirmed, pending, cancelled }) {
  function share(count) {
    return { count, rate: total === 0 ? null : Math.round(count * 10000 / total) / 100 };
  }
  return { total, confirmed: share(confirmed), pending: share(pending), cancelled: share(cancelled) };
}

module.exports = { bookingDistribution };
