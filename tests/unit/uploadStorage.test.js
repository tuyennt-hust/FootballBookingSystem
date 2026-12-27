const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveDirectory, verifyDirectory } = require('../../src/config/uploadDirectory');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-055d-'));
const dir = path.join(root, 'pitches');
process.env.PITCH_UPLOAD_DIR = dir;
const upload = require('../../src/middlewares/uploadMiddleware');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('upload configuration accepts native dedicated paths and rejects ambiguous roots', () => {
  assert.equal(resolveDirectory(), path.resolve('public/uploads/pitches'));
  assert.equal(resolveDirectory('public/uploads/custom'), path.resolve('public/uploads/custom'));
  assert.equal(resolveDirectory(dir), dir);
  for (const invalid of ['', ' ', '.', '..', 'src', 'public/uploads', 'public/uploads/../js',
    'views', path.parse(dir).root, 'C:relative', process.platform === 'win32' ? '/var/data' : 'C:\\data']) {
    assert.throws(() => resolveDirectory(invalid), /PITCH_UPLOAD_DIR/);
  }
  assert.equal(upload.ensurePitchUploadDir(), dir);
  const privateFile = path.join(dir, 'other.txt');
  fs.writeFileSync(privateFile, 'private');
  assert.throws(() => upload.ensurePitchUploadDir(), /unmanaged/);
  assert.equal(upload.servePitchImage({ params: { filename: 'other.txt' } }, { sendStatus: n => n }), 404);
  assert.equal(fs.readFileSync(privateFile, 'utf8'), 'private');
  fs.unlinkSync(privateFile);
});

test('linked upload ancestors and multiply linked files are refused', () => {
  upload.ensurePitchUploadDir();
  const alias = path.join(root, 'alias');
  fs.symlinkSync(dir, alias, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => verifyDirectory(alias), /PITCH_UPLOAD_DIR/);
  assert.throws(() => verifyDirectory(path.join(alias, 'child')), /PITCH_UPLOAD_DIR/);
  const filename = '123-11111111-2222-3333-4444-555555555555.png';
  const outside = path.join(root, 'outside');
  fs.writeFileSync(outside, 'private');
  const file = path.join(dir, filename);
  fs.linkSync(outside, file);
  assert.equal(upload.servePitchImage({ params: { filename } }, { sendStatus: n => n }), 404);
  assert.equal(upload.removeUploadedFile({ path: file }), false);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'private');
  fs.unlinkSync(file);
});

const { EventEmitter, once } = require('node:events');
const { PassThrough, Readable } = require('node:stream');
const { storage } = upload._private;

function write(stream, req = new EventEmitter()) {
  return new Promise((resolve, reject) => {
    storage._handleFile(req, { stream, mimetype: 'image/png' },
      (error, file) => error ? reject(error) : resolve(file));
  });
}

test('exclusive creation preserves a pre-existing name on collision', async t => {
  upload.ensurePitchUploadDir();
  const id = '11111111-2222-3333-4444-555555555555';
  t.mock.method(Date, 'now', () => 123);
  t.mock.method(require('node:crypto'), 'randomUUID', () => id);
  const existing = path.join(dir, '123-' + id + '.png');
  fs.writeFileSync(existing, 'original');
  await assert.rejects(write(Readable.from('new')), { code: 'EEXIST' });
  assert.equal(fs.readFileSync(existing, 'utf8'), 'original');
  fs.unlinkSync(existing);
});

for (const failure of ['input', 'output', 'abort']) {
  test('partial write cleanup on ' + failure, async t => {
    const input = new PassThrough();
    const req = new EventEmitter();
    const original = fs.createWriteStream;
    let output;
    t.mock.method(fs, 'createWriteStream', (...args) => {
      output = original(...args);
      return output;
    });
    const pending = write(input, req);
    await once(output, 'open');
    await new Promise((resolve, reject) => output.write('partial', err => err ? reject(err) : resolve()));
    assert.equal(fs.statSync(output.path).size, 7);
    const error = new Error('simulated failure');
    const rejected = assert.rejects(pending, e => failure === 'abort' ? /interrupted/.test(e.message) : e === error);
    if (failure === 'abort') req.emit('aborted');
    else if (failure === 'input') input.destroy(error);
    else output.destroy(error);
    await rejected;
    assert.equal(fs.existsSync(output.path), false);
  });
}

test('failed replacement removes only the new file and keeps concurrent uploads independent', async t => {
  const [previous, fresh, other] = await Promise.all(['old','new','other'].map(data => write(Readable.from(data))));
  assert.equal(new Set([previous.path, fresh.path, other.path]).size, 3);
  const service = require('../../src/services/ownerService');
  const controller = require('../../src/controllers/ownerController');
  const failure = new Error('database write failed');
  t.mock.method(service, 'updatePitch', async () => { throw failure; });
  const req = { file: fresh, params: { pitchId: 'test' }, session: {} };
  let received;
  await controller.updatePitch(req, {}, err => { received = err; });
  assert.equal(received, failure);
  assert.equal(fs.existsSync(fresh.path), false);
  assert.equal(fs.readFileSync(previous.path, 'utf8'), 'old');
  assert.equal(fs.readFileSync(other.path, 'utf8'), 'other');
  assert.equal(upload.removeUploadedFile(fresh), false);
  for (const file of [previous,other]) upload.removeUploadedFile(file);
});

test('cleanup failure retains the original persistence error', async t => {
  const file = await write(Readable.from('new'));
  const failure = new Error('database error');
  const unlink = t.mock.method(fs, 'unlinkSync', () => { throw Object.assign(new Error('cleanup'), { code: 'EPERM' }); });
  await assert.rejects(upload.persistPitchUpload({ file }, {}, async () => { throw failure; }), e => e === failure);
  assert(fs.existsSync(file.path));
  unlink.mock.restore();
  upload.removeUploadedFile(file);
});

test('multipart image boundary is strictly below 5 MiB', async () => {
  upload.ensurePitchUploadDir();
  const app = require('express')();
  app.post('/', upload.pitchImageUpload.single('image'), upload.validatePitchImageSignature, (req, res) => {
    upload.removeUploadedFile(req.file);
    res.sendStatus(200);
  });
  app.use((error, req, res, next) => res.sendStatus(error.code === 'LIMIT_FILE_SIZE' ? 422 : 500));
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    for (const [offset, status] of [[-1,200],[0,422],[1,422]]) {
      const bytes = Buffer.alloc(5 * 1024 * 1024 + offset);
      bytes.set([0x89,0x50,0x4e,0x47,13,10,26,10]);
      const body = new FormData();
      body.append('image', new Blob([bytes], { type: 'image/png' }), 'sample.png');
      const response = await fetch('http://127.0.0.1:' + server.address().port, { method: 'POST', body });
      await response.text();
      assert.equal(response.status, status);
      assert.deepEqual(fs.readdirSync(dir), []);
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
