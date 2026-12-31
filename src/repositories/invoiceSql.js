const TOTALS_VALID = `(ds.tien_san BETWEEN 0.01 AND 9999999999.99
      AND tt.tong_tien BETWEEN 0.01 AND 9999999999.99
      AND tt.tong_tien_san = ds.tien_san
      AND tt.tong_tien = tt.tong_tien_san + tt.tong_tien_dich_vu
      AND tt.tong_tien_dich_vu = (
        SELECT CASE WHEN bool_or(thanh_tien IS DISTINCT FROM so_luong * don_gia)
          THEN NULL ELSE COALESCE(sum(thanh_tien), 0) END
        FROM chi_tiet_dich_vu WHERE ma_dat_san = ds.ma_dat_san
      )) IS TRUE AS "totalsValid"`;

const INVOICE_FIELDS = `
  SELECT
    ds.ma_dat_san,
    ds.ngay_dat,
    ds.trang_thai_dat,
    ds.ma_khach_hang,
    ds.ma_san,
    sb.ten_san,
    sb.dia_chi,
    sb.loai_san,
    sb.image_url,
    TO_CHAR(kg.gio_bat_dau, 'HH24:MI') AS gio_bat_dau,
    TO_CHAR(kg.gio_ket_thuc, 'HH24:MI') AS gio_ket_thuc,
    tt.ma_thanh_toan, tt.xmin::text AS version,
    tt.tong_tien_san,
    tt.tong_tien_dich_vu,
    tt.tong_tien,
    tt.trang_thai_thanh_toan,
    ${TOTALS_VALID}
`;
const BOOKING_FROM = `
  FROM dat_san ds
  JOIN san_bong sb ON sb.ma_san = ds.ma_san
  JOIN khung_gio kg ON kg.ma_khung_gio = ds.ma_khung_gio
`;

module.exports = { TOTALS_VALID, INVOICE_FIELDS, BOOKING_FROM };
