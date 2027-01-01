const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');

const { DB_HOST, DB_NAME, DB_USER } = process.env;
assert.equal(DB_HOST, '127.0.0.1');
assert.match(DB_USER, /^fb_[0-9a-f]{24}$/);
assert.equal(DB_NAME, `${DB_USER}_app`);
assert(path.basename(process.cwd()).startsWith(DB_USER));
assert(!fs.existsSync('.env'), 'regression must never load local .env');

const tempUploadRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-a6-uploads-'));
const tempUploadDir = path.join(tempUploadRoot, 'pitches');
process.env.PITCH_UPLOAD_DIR = tempUploadDir;

const db = require('../../src/config/database');
const ownerService = require('../../src/services/ownerService');
const AppError = require('../../src/utils/AppError');
const { ensurePitchUploadDir, MAX_IMAGE_SIZE } = require('../../src/middlewares/uploadMiddleware');

const VALID_PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('IHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00'),
]);
const VALID_WEBP = Buffer.concat([
  Buffer.from('RIFF\x14\x00\x00\x00WEBPVP8 '),
  Buffer.alloc(16),
]);

const password = randomBytes(18).toString('hex');
let origin;

async function req(session, route, { method = 'GET', body, headers = {} } = {}) {
  const isForm = body instanceof FormData;
  const reqHeaders = {
    cookie: session.cookie || '',
    ...headers,
  };
  if (!isForm && body !== undefined && !reqHeaders['content-type']) {
    reqHeaders['content-type'] = 'application/json';
  }
  const res = await fetch(origin + route, {
    redirect: 'manual',
    signal: AbortSignal.timeout(10000),
    method: body !== undefined ? (method === 'GET' ? 'POST' : method) : method,
    headers: reqHeaders,
    body: isForm ? body : (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) {
    const pair = setCookie.split(';')[0];
    if (pair.endsWith('=')) session.cookie = '';
    else session.cookie = pair;
  }
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, text, json, headers: res.headers };
}

async function login(username) {
  const session = {};
  const page = await req(session, '/dang-nhap');
  assert.equal(page.status, 200);
  const csrf = page.text.match(/name="_csrf" value="([^"]+)"/)[1];
  const loginRes = await req(session, '/dang-nhap', {
    body: { username, password, _csrf: csrf },
  });
  assert.equal(loginRes.status, 302);
  const csrfRes = await req(session, '/api/auth/csrf');
  assert.equal(csrfRes.status, 200);
  session.token = csrfRes.json.data.csrfToken;
  return session;
}

function listFiles() {
  if (!fs.existsSync(tempUploadDir)) return [];
  return fs.readdirSync(tempUploadDir).sort();
}

function buildPitchForm(fields = {}, fileSpec = null) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    form.set(k, String(v));
  }
  if (fileSpec) {
    form.set('image', new Blob([fileSpec.content], { type: fileSpec.type }), fileSpec.name);
  }
  return form;
}

async function main() {
  const check = await db.query(
    "SELECT current_database() AS db, current_user AS role, current_setting('cluster_name') AS cluster"
  );
  assert.deepEqual(check.rows, [{ db: DB_NAME, role: DB_USER, cluster: DB_USER }]);

  // Confirm importing app did NOT create the upload dir on disk
  const app = require('../../src/app');
  assert.equal(fs.existsSync(tempUploadDir), false, 'app import must remain side-effect free');
  ensurePitchUploadDir();
  assert.equal(fs.existsSync(tempUploadDir), true);

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + server.address().port;

  let createdPitchId = null;

  try {
    const hash = await require('bcryptjs').hash(password, 10);
    await db.query('UPDATE tai_khoan SET mat_khau = $1', [hash]);

    const { rows: [{ owner_user }] } = await db.query(`
      SELECT t.ten_dang_nhap AS owner_user
      FROM chu_san cs JOIN tai_khoan t USING (ma_tai_khoan)
      WHERE t.trang_thai = 'Hoat dong' ORDER BY cs.ma_chu_san LIMIT 1
    `);
    const { rows: [{ other_pitch }] } = await db.query(`
      SELECT sb.ma_san AS other_pitch
      FROM san_bong sb
      JOIN chu_san cs USING (ma_chu_san)
      JOIN tai_khoan t USING (ma_tai_khoan)
      WHERE t.ten_dang_nhap <> $1
      ORDER BY sb.ma_san LIMIT 1
    `, [owner_user]);
    const { rows: [{ customer_user }] } = await db.query(`
      SELECT t.ten_dang_nhap AS customer_user
      FROM khach_hang k JOIN tai_khoan t USING (ma_tai_khoan)
      WHERE t.trang_thai = 'Hoat dong' ORDER BY k.ma_khach_hang LIMIT 1
    `);
    const { rows: [{ area_id }] } = await db.query(
      'SELECT ma_khu_vuc AS area_id FROM khu_vuc ORDER BY ma_khu_vuc LIMIT 1'
    );

    const owner = await login(owner_user);
    const customer = await login(customer_user);

    const validFields = {
      name: 'San Upload Test A6',
      address: 'So 10 Dai Co Viet',
      pitchType: 'San 5 nguoi',
      areaId: area_id,
      price: '250000',
      _csrf: owner.token,
    };

    // 1. Customer role denied before upload writes anything
    const custUpload = await req(customer, '/chu-san/san-bong', {
      body: buildPitchForm({ ...validFields, _csrf: customer.token }, {
        name: 'cust.png', type: 'image/png', content: VALID_PNG,
      }),
    });
    assert.equal(custUpload.status, 403);
    assert.deepEqual(listFiles(), []);
    console.log('PASS A6 customer denied upload before file persistence');

    // 2. Missing CSRF token rejected and uploaded temp file cleaned up
    const badCsrfFields = { ...validFields };
    delete badCsrfFields._csrf;
    const noCsrf = await req(owner, '/chu-san/san-bong', {
      body: buildPitchForm(badCsrfFields, {
        name: 'nocsrf.png', type: 'image/png', content: VALID_PNG,
      }),
    });
    assert.equal(noCsrf.status, 403);
    assert.deepEqual(listFiles(), []);
    console.log('PASS A6 missing CSRF rejected and temp file removed');

    // 3. Invalid MIME type rejected cleanly with zero files
    const badMime = await req(owner, '/chu-san/san-bong', {
      body: buildPitchForm(validFields, {
        name: 'evil.svg', type: 'image/svg+xml', content: Buffer.from('<svg></svg>'),
      }),
    });
    assert.equal(badMime.status, 422);
    assert.match(badMime.text, /name="name"[^>]*value="San Upload Test A6"/);
    assert.match(badMime.text, /id="op-image"[^>]*aria-invalid="true"/);
    assert.deepEqual(listFiles(), []);
    console.log('PASS A6 invalid MIME type rejected with zero files left');

    // 4. Spoofed signature rejected and cleaned up
    const spoof = await req(owner, '/chu-san/san-bong', {
      body: buildPitchForm(validFields, {
        name: 'fake.png', type: 'image/png', content: Buffer.from('not-really-a-png-header'),
      }),
    });
    assert.equal(spoof.status, 422);
    assert.deepEqual(listFiles(), []);
    console.log('PASS A6 spoofed signature rejected and temp file cleaned up');

    // 5. Oversized image (> 5 MB) rejected and leaves no files
    const tooBig = await req(owner, '/chu-san/san-bong', {
      body: buildPitchForm(validFields, {
        name: 'huge.png', type: 'image/png', content: Buffer.concat([VALID_PNG, Buffer.alloc(MAX_IMAGE_SIZE + 1024)]),
      }),
    });
    assert.equal(tooBig.status, 422);
    assert.deepEqual(listFiles(), []);
    console.log('PASS A6 oversized file rejected with zero files left');

    const atLimit = await req(owner, '/chu-san/san-bong', {
      body: buildPitchForm(validFields, {
        name: 'limit.png', type: 'image/png',
        content: Buffer.concat([VALID_PNG, Buffer.alloc(MAX_IMAGE_SIZE - VALID_PNG.length)]),
      }),
    });
    assert.equal(atLimit.status, 422);
    assert.deepEqual(listFiles(), []);
    console.log('PASS A6 exactly 5 MiB rejected with zero files left');

    // 6. Invalid form validation after valid file upload cleans up the uploaded file
    const badForm = await req(owner, '/chu-san/san-bong', {
      body: buildPitchForm({ ...validFields, price: '-500' }, {
        name: 'valid-badform.png', type: 'image/png', content: VALID_PNG,
      }),
    });
    assert.equal(badForm.status, 422);
    assert.match(badForm.text, /id="op-price"[^>]*aria-invalid="true"/);
    assert.deepEqual(listFiles(), []);
    console.log('PASS A6 invalid form payload cleans up uploaded file');

    // 7. Valid create persists server-generated filename and serves it from temp upload dir
    const created = await req(owner, '/chu-san/san-bong', {
      body: buildPitchForm(validFields, {
        name: '../../original-evil-name.png', type: 'image/png', content: VALID_PNG,
      }),
    });
    assert.equal(created.status, 302);
    const { rows: [pitchRow] } = await db.query(
      'SELECT ma_san, image_url FROM san_bong WHERE ten_san = $1 ORDER BY ma_san DESC LIMIT 1',
      [validFields.name]
    );
    assert(pitchRow, 'expected created pitch row');
    createdPitchId = pitchRow.ma_san;
    assert.match(
      pitchRow.image_url,
      /^\/uploads\/pitches\/\d+-[0-9a-f-]{36}\.png$/i,
      'filename must be server-generated UUID, never user filename',
    );
    const firstFile = path.basename(pitchRow.image_url);
    assert.deepEqual(listFiles(), [firstFile]);

    const served = await fetch(origin + pitchRow.image_url, { signal: AbortSignal.timeout(10000) });
    assert.equal(served.status, 200);
    assert.equal(Buffer.from(await served.arrayBuffer()).equals(VALID_PNG), true);
    console.log('PASS A6 valid upload persisted with server-generated name and served');

    const pitchPath = '/chu-san/san-bong/' + createdPitchId;
    const edit = await req(owner, pitchPath + '/chinh-sua');
    assert.equal(edit.status, 200);
    const revision = edit.text.match(/name="revision" value="(\d+)"/)?.[1];
    assert(revision);
    assert(edit.text.includes(pitchRow.image_url));
    const statusPath = pitchPath + '/trang-thai';
    const change = { _csrf: owner.token, previous: 'Hoat dong', status: 'Bao tri', confirm: 'yes' };
    const preview = await req(owner, statusPath);
    assert.equal(preview.status, 200);
    assert.match(preview.headers.get('cache-control'), /no-store/);
    assert.equal((await req(customer, statusPath)).status, 403);
    const foreignStatus = '/chu-san/san-bong/' + other_pitch + '/trang-thai';
    assert.equal((await req(owner, foreignStatus)).status, 404);
    assert.equal((await req(owner, foreignStatus, { body: change })).status, 404);
    assert.equal((await req(owner, statusPath, { body: { ...change, _csrf: null } })).status, 403);
    assert.equal((await req(owner, statusPath, { body: { ...change, confirm: '' } })).status, 422);
    assert.equal((await req(owner, statusPath, { body: change })).status, 302);
    assert.equal((await req(owner, statusPath, { body: change })).status, 409);
    const listing = await req(owner,
      '/chu-san/san-bong?q=upload&status=Bao+tri&type=San+5+nguoi&sort=desc&page=999');
    assert.equal(listing.status, 200);
    assert(listing.text.includes(statusPath));
    assert(listing.text.includes(pitchRow.image_url));
    const stale = await req(owner, pitchPath + '/chinh-sua', {
      body: buildPitchForm({ ...validFields, revision }, {
        name: 'old-form.png', type: 'image/png', content: VALID_PNG,
      }),
    });
    assert.equal(stale.status, 409);
    assert.deepEqual(listFiles(), [firstFile]);
    console.log('PASS A6 scoped status, owner filters, confirmation, stale forms and replacement cleanup');

    // 8. Replacement failure (DB error) preserves previous image and deletes failed replacement file
    const origUpdate = ownerService.updatePitch;
    ownerService.updatePitch = async () => {
      throw new AppError('Simulated persistence failure', 500, 'DB_FAIL');
    };
    try {
      const failReplace = await req(owner, `/chu-san/san-bong/${createdPitchId}/chinh-sua`, {
        body: buildPitchForm(validFields, {
          name: 'replacement-fail.webp', type: 'image/webp', content: VALID_WEBP,
        }),
      });
      assert.equal(failReplace.status, 500);
      assert.deepEqual(listFiles(), [firstFile], 'failed replacement must keep prior image and delete new file');
    } finally {
      ownerService.updatePitch = origUpdate;
    }
    console.log('PASS A6 failed replacement preserves prior image and cleans up new file');

    // 9. Foreign pitch edit denied (404) and cleans up uploaded file
    const foreignReplace = await req(owner, `/chu-san/san-bong/${other_pitch}/chinh-sua`, {
      body: buildPitchForm(validFields, {
        name: 'foreign.webp', type: 'image/webp', content: VALID_WEBP,
      }),
    });
    assert.equal(foreignReplace.status, 404);
    assert.deepEqual(listFiles(), [firstFile], 'foreign pitch edit must not leave orphan upload');
    console.log('PASS A6 foreign pitch upload denied and cleaned up');

    // 10. Successful replacement persists new image and deletes previous managed image
    const replaced = await req(owner, `/chu-san/san-bong/${createdPitchId}/chinh-sua`, {
      body: buildPitchForm({ ...validFields, name: 'San Upload Test A6 Updated' }, {
        name: 'replacement-ok.webp', type: 'image/webp', content: VALID_WEBP,
      }),
    });
    assert.equal(replaced.status, 302);
    const { rows: [updatedRow] } = await db.query(
      'SELECT image_url FROM san_bong WHERE ma_san = $1',
      [createdPitchId]
    );
    assert.match(updatedRow.image_url, /^\/uploads\/pitches\/\d+-[0-9a-f-]{36}\.webp$/i);
    const secondFile = path.basename(updatedRow.image_url);
    assert.notEqual(secondFile, firstFile);
    assert.deepEqual(listFiles(), [secondFile], 'old managed image must be removed after replacement commit');
    console.log('PASS A6 successful replacement removes previous managed image');
  } finally {
    if (createdPitchId) {
      await db.query('DELETE FROM san_bong WHERE ma_san = $1', [createdPitchId]).catch(() => {});
    }
    await new Promise((resolve) => server.close(resolve));
    await db.close();
    fs.rmSync(tempUploadRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error('FAIL A6:', error);
  process.exitCode = 1;
});
