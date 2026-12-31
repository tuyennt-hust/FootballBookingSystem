const db = require('../config/database');

async function getSummary(customerId) {
  const result = await db.query(`
    SELECT
      COUNT(ds.ma_dat_san)::INTEGER AS tong_don,
      COUNT(ds.ma_dat_san) FILTER (WHERE ds.trang_thai_dat = 'Cho xac nhan')::INTEGER AS cho_xac_nhan,
      COUNT(ds.ma_dat_san) FILTER (WHERE ds.trang_thai_dat = 'Da xac nhan')::INTEGER AS da_xac_nhan,
      COUNT(ds.ma_dat_san) FILTER (WHERE ds.trang_thai_dat = 'Da huy')::INTEGER AS da_huy,
      COUNT(ds.ma_thanh_toan) FILTER (WHERE ds.financial_state = 'paid')::INTEGER AS hoa_don_da_thanh_toan,
      COALESCE(SUM(ds.tong_tien) FILTER (WHERE ds.financial_state = 'paid'), 0) AS tong_da_chi
    FROM v_doi_soat_hoa_don ds
    WHERE ds.ma_khach_hang = $1
  `, [customerId]);
  return result.rows[0];
}

module.exports = { healthCheck: db.healthCheck, getSummary };
