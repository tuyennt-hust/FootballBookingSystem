const db = require('../config/database');

const ACCOUNT_SELECT = `
  SELECT
    tk.ma_tai_khoan,
    tk.ten_dang_nhap,
    tk.mat_khau,
    tk.vai_tro,
    tk.trang_thai,
    kh.ma_khach_hang,
    cs.ma_chu_san,
    COALESCE(kh.ho_va_ten, cs.ho_va_ten, 'Quản trị viên') AS ho_va_ten,
    COALESCE(kh.sdt, cs.sdt) AS sdt
  FROM tai_khoan tk
  LEFT JOIN khach_hang kh
    ON kh.ma_tai_khoan = tk.ma_tai_khoan
  LEFT JOIN chu_san cs
    ON cs.ma_tai_khoan = tk.ma_tai_khoan
`;

async function findAccountByUsername(username, executor = db) {
  const result = await executor.query(
    `${ACCOUNT_SELECT}
     WHERE LOWER(tk.ten_dang_nhap) = LOWER($1)
     LIMIT 1`,
    [username],
  );

  return result.rows[0] || null;
}

async function findAccountById(accountId, executor = db) {
  const result = await executor.query(
    `${ACCOUNT_SELECT}
     WHERE tk.ma_tai_khoan = $1
     LIMIT 1`,
    [accountId],
  );

  return result.rows[0] || null;
}

async function usernameExists(username) {
  const result = await db.query(
    `SELECT EXISTS (
       SELECT 1
       FROM tai_khoan
       WHERE LOWER(ten_dang_nhap) = LOWER($1)
     ) AS exists`,
    [username],
  );

  return result.rows[0].exists;
}

async function registerCustomer({ username, passwordHash, fullName, phone }) {
  return db.withTransaction(async (client) => {
    const functionResult = await client.query(
      'SELECT fn_dang_ky_khach_hang($1, $2, $3, $4) AS result',
      [username, passwordHash, fullName, phone],
    );

    const message = functionResult.rows[0]?.result || '';
    if (!message.startsWith('Dang ky khach hang thanh cong:')) {
      const error = new Error(message || 'Không thể đăng ký tài khoản');
      error.code = 'REGISTER_FUNCTION_FAILED';
      throw error;
    }

    const account = await findAccountByUsername(username, client);
    return account;
  });
}

async function upgradePassword(accountId, passwordHash, previous) {
  await db.query(
    `UPDATE tai_khoan
     SET mat_khau = $2
     WHERE ma_tai_khoan = $1 AND mat_khau = $3 AND trang_thai = 'Hoat dong'`,
    [accountId, passwordHash, previous],
  );
}

async function withActiveAccountLock(accountId, callback) {
  return db.withTransaction(async (client) => {
    const result = await client.query(
      `${ACCOUNT_SELECT}
       WHERE tk.ma_tai_khoan = $1
       FOR SHARE OF tk`,
      [accountId],
    );
    const account = result.rows[0] || null;
    return callback(account, client);
  });
}

async function saveProfile(user, fullName, phone, matchesCredential) {
  return withActiveAccountLock(user.accountId, async (account, client) => {
    if (account?.trang_thai !== 'Hoat dong' || account.vai_tro !== 'Khach hang'
      || !matchesCredential(account)) return false;
    const result = await client.query(
      `UPDATE khach_hang SET ho_va_ten = $3, sdt = $4
       WHERE ma_tai_khoan = $1 AND ma_khach_hang = $2
         AND ho_va_ten = $5 AND NULLIF(sdt, '') IS NOT DISTINCT FROM $6::varchar`,
      [user.accountId, user.customerId, fullName, phone, user.fullName, user.phone],
    );
    return result.rowCount === 1;
  });
}

async function changePasswordAndRevoke(user, previous, nextHash) {
  return db.withTransaction(async client => {
    const locked = await client.query(
      `SELECT 1 FROM tai_khoan tk JOIN khach_hang kh USING (ma_tai_khoan)
       WHERE tk.ma_tai_khoan = $1 AND kh.ma_khach_hang = $2
         AND tk.trang_thai = 'Hoat dong' AND tk.vai_tro = 'Khach hang'
         AND tk.mat_khau = $3
       FOR UPDATE OF tk, kh`,
      [user.accountId, user.customerId, previous],
    );
    if (!locked.rowCount) return false;
    await client.query('UPDATE tai_khoan SET mat_khau = $2 WHERE ma_tai_khoan = $1',
      [user.accountId, nextHash]);
    await client.query("DELETE FROM web_session WHERE sess->'user'->>'accountId' = $1", [user.accountId]);
    return true;
  });
}

module.exports = {
  changePasswordAndRevoke,
  saveProfile,
  findAccountById,
  findAccountByUsername,
  healthCheck: db.healthCheck,
  registerCustomer,
  upgradePassword,
  usernameExists,
  withActiveAccountLock,
};
