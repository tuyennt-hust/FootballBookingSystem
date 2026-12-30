const assert = require('node:assert/strict');
const pitchService = require('../../src/services/pitchService');

// Generate from vowel shapes and tone marks independently of the SQL mapping.
async function checkAlphabet(db) {
  const matrix = [['đ', 'd'], ['Đ', 'd']];
  for (const shape of 'aăâeêioôơuưy') {
    for (const tone of ['', '\u0300', '\u0301', '\u0303', '\u0309', '\u0323']) {
      const letter = (shape + tone).normalize('NFC');
      const base = shape.normalize('NFD')[0];
      matrix.push([letter, base], [letter.toUpperCase(), base]);
    }
  }
  assert.equal(new Set(matrix.map(([letter]) => letter)).size, 146);
  const cases = matrix.flatMap(([letter, base]) => [
    [letter, base], [letter.normalize('NFD'), base],
  ]);
  cases.push([null, null], ["  ĐỖ\t  10-B.C_%\\O'Brien ", "do 10-b.c_%\\o'brien"],
    ['Khánh\u00a0\u202fHòa', 'khanh hoa'], ['ñ 日本語', 'ñ 日本語']);
  const { rows } = await db.query(
    `SELECT public.fn_pitch_search(value) AS folded, public.fn_pitch_search(value COLLATE "C") AS portable
     FROM unnest($1::text[]) WITH ORDINALITY AS t(value, n) ORDER BY n`,
    [cases.map(([input]) => input)],
  );
  assert.deepEqual(rows.map(row => row.folded), cases.map(([, expected]) => expected));
  assert.deepEqual(rows.slice(0, matrix.length * 2).map(row => row.portable),
    cases.slice(0, matrix.length * 2).map(([, expected]) => expected));
  console.log('PASS pitch search 146 distinct letters, NFC and NFD, NULL, spacing and punctuation');
}

async function checkPages(query, expected) {
  const totalPages = Math.max(1, Math.ceil(expected.length / 9));
  for (let page = 1; page <= totalPages; page++) {
    const result = await pitchService.getPublicPitchList({ ...query, page });
    assert.deepEqual(result.pagination, { page, pageSize: 9, totalItems: expected.length, totalPages });
    assert.deepEqual(result.pitches.map(p => p.ma_san), expected.slice((page - 1) * 9, page * 9), query.q);
  }
}

// Only called after pagination.js verifies the disposable demo database.
async function checkSearchWrites(db) {
  const expect = async (q, visible = true) => checkPages({ q }, visible ? ['TEST006'] : []);
  await db.query("INSERT INTO khu_vuc(ma_khu_vuc, ten_khu_vuc, quan_huyen) VALUES ('KV006','Vùng006','Quận006')");
  await db.query(`
    INSERT INTO san_bong(ma_san, ten_san, dia_chi, loai_san, gia_thue, trang_thai, ma_chu_san, ma_khu_vuc)
    SELECT 'TEST006','Đầm  006',NULL,loai_san,gia_thue,'Hoat dong',ma_chu_san,ma_khu_vuc
    FROM san_bong WHERE ma_san='S01'`);
  await expect('Đầm 006');
  await expect('dam 006');
  await expect('vung006', false);
  await db.query("UPDATE san_bong SET ten_san='Đồi006' WHERE ma_san='TEST006'");
  await expect('dam 006', false);
  await expect('doi006');
  await db.query("UPDATE san_bong SET dia_chi=$1, ma_khu_vuc='KV006' WHERE ma_san='TEST006'", ["Ngõ%_\\O'Brien"]);
  await expect("ngo%_\\o'brien");
  await expect('vung006');
  await expect('quan006');
  await db.query("UPDATE khu_vuc SET ten_khu_vuc='Bãi006', quan_huyen='Huyện006' WHERE ma_khu_vuc='KV006'");
  await expect('vung006', false);
  await expect('quan006', false);
  await expect('bai006');
  await expect('huyen006');
  const rollback = new Error('rollback search test');
  await assert.rejects(db.withTransaction(async client => {
    const { rows } = await client.query("UPDATE san_bong SET ten_san='Hồ006' WHERE ma_san='TEST006' RETURNING ten_san_search");
    assert.deepEqual(rows, [{ ten_san_search: 'ho006' }]);
    throw rollback;
  }), error => error === rollback);
  await expect('doi006');
  await expect('ho006', false);
  await db.query("UPDATE san_bong SET trang_thai='Bao tri' WHERE ma_san='TEST006'");
  await expect('doi006', false);
  await db.query("UPDATE san_bong SET trang_thai='Hoat dong' WHERE ma_san='TEST006'");
  await expect('doi006');
  await db.query("DELETE FROM san_bong WHERE ma_san='TEST006'");
  await expect('doi006', false);
  await db.query("DELETE FROM khu_vuc WHERE ma_khu_vuc='KV006'");
  console.log('PASS stored pitch and area search updates, rollback, visibility and deletion');
}

module.exports = async function checkPitchSearch(db, large) {
  await checkAlphabet(db);
  if (!large) await checkSearchWrites(db);
  const { rows: [baseline] } = await db.query(`
    SELECT (SELECT count(*)::int FROM dat_san) AS bookings,
           count(*)::int AS invoices,
           sum(tong_tien) FILTER (WHERE trang_thai_thanh_toan='Da thanh toan')::bigint AS revenue,
           count(*) FILTER (WHERE trang_thai_thanh_toan='Da thanh toan'
             AND trang_thai_dat IS DISTINCT FROM 'Da xac nhan')::int AS inconsistent
    FROM thanh_toan LEFT JOIN dat_san USING (ma_dat_san)`);
  const total = large ? 5120 : 120;
  assert.deepEqual(baseline, { bookings: total, invoices: total,
    revenue: large ? '1535196000' : '47794000', inconsistent: 0 });
  console.log('PASS fixture billing', JSON.stringify(baseline));
  const { rows } = await db.query(
    "SELECT ma_san, ma_khu_vuc, loai_san FROM san_bong WHERE trang_thai = 'Hoat dong' ORDER BY ma_san",
  );
  const ids = subset => subset.map(p => p.ma_san);
  const inArea = area => ids(rows.filter(p => p.ma_khu_vuc === area));
  const terms = [
    ['Bách Khoa', 'bach khoa', inArea('KV01')],
    ['Đống Đa', 'dong da', inArea('KV06')],
    ['Đền Lừ', 'den lu', ['S05']],
    ['Cầu Giấy', 'cau giay', inArea('KV03')],
    ['Hạ Đình', 'ha dinh', ['S04']],
    ['Nguyễn Trãi', 'nguyen trai', ['S04']],
    ['Minh Khai', 'minh khai', inArea('KV02')],
    ['Tạ Quang Bửu', 'ta quang buu', ['S01', 'S33']],
    ['Hai Bà Trưng', 'hai ba trung', ids(rows.filter(p => ['KV01', 'KV02'].includes(p.ma_khu_vuc)))],
  ];
  for (const [original, plain, expected] of terms) {
    const mixed = Array.from(original, (ch, i) => i % 2 ? ch.toUpperCase() : ch.toLowerCase()).join('');
    for (const q of [original, plain, original.toUpperCase(), plain.toUpperCase(), mixed,
      original.normalize('NFD'), '  ' + plain.replaceAll(' ', '  \t ') + '  ']) {
      await checkPages({ q }, expected);
    }
    console.log('PASS search variants', plain, expected.join(','));
  }

  for (const q of ['%', '_', '\\', "'", '-', '.', '\u0301', 'not-a-real-pitch', 'Nguyễn Văn Long']) {
    await checkPages({ q }, []);
  }
  await checkPages({ q: 'ngo 24 pho ta' }, ['S01']);
  await checkPages({ q: 'bach khoa', area: 'KV02' }, []);
  await checkPages({ area: 'KV01' }, inArea('KV01'));
  const type = 'San 5 nguoi';
  await checkPages({ type }, ids(rows.filter(p => p.loai_san === type)));
  await checkPages({ q: 'bach khoa', area: 'KV01', type }, large
    ? ['S01', 'S25', 'S49', 'S73', 'S97'] : ['S01', 'S25']);
  for (const q of [undefined, '', '   ', 'san']) await checkPages({ q }, ids(rows));
  for (const [sort, order] of Object.entries({
    name_asc: 'ten_san, ma_san',
    price_asc: 'gia_thue, ten_san, ma_san',
    price_desc: 'gia_thue DESC, ten_san, ma_san',
  })) {
    const sorted = await db.query("SELECT ma_san FROM san_bong WHERE trang_thai='Hoat dong' ORDER BY " + order);
    await checkPages({ q: 'sAn', sort }, ids(sorted.rows));
    console.log('PASS search ordering', sort, ids(sorted.rows).join(','));
  }
};
