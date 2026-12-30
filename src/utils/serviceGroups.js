// Rows arrive ordered by service name, code, then historical unit price.
module.exports = function groupServices(lines) {
  const groups = new Map();
  for (const line of lines) {
    const id = line.ma_dich_vu;
    if (!groups.has(id)) {
      groups.set(id, { id, name: line.ten_dv, quantity: 0, amount: 0, lines: [] });
    }
    const group = groups.get(id);
    group.quantity += Number(line.so_luong);
    // Sum the stored NUMERIC(12,2) line amounts in integer hundredths.
    group.amount += Math.round(Number(line.thanh_tien) * 100);
    group.lines.push(line);
  }
  return Array.from(groups.values(), group => ({ ...group, amount: group.amount / 100 }));
};
