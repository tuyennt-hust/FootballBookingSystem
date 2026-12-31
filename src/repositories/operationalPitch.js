// Correlated against san_bong sb, including in area counts and paginated totals.
// The write path checks the same conditions under shared row locks.
const OPERATIONAL_PITCH = `sb.trang_thai = 'Hoat dong' AND EXISTS (
  SELECT 1 FROM chu_san cs_active
  JOIN tai_khoan tk ON tk.ma_tai_khoan = cs_active.ma_tai_khoan
  WHERE cs_active.ma_chu_san = sb.ma_chu_san
    AND tk.vai_tro = 'Chu san' AND tk.trang_thai = 'Hoat dong'
)`;

module.exports = { OPERATIONAL_PITCH };
