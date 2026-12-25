const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

test('importing uploadMiddleware does not create upload directory as a side effect', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-upload-sideeffect-'));
  const targetDir = path.join(tempRoot, 'nested', 'pitches');
  try {
    assert.equal(fs.existsSync(targetDir), false);
    execFileSync(
      process.execPath,
      ['-e', "require('./src/middlewares/uploadMiddleware');"],
      {
        cwd: process.cwd(),
        env: { ...process.env, PITCH_UPLOAD_DIR: targetDir },
      },
    );
    assert.equal(fs.existsSync(targetDir), false, 'module import must not create upload directory');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('uploadMiddleware validates signatures, managed paths, and cleanup safely', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-upload-unit-'));
  const uploadDir = path.join(tempRoot, 'pitches');
  const prevDir = process.env.PITCH_UPLOAD_DIR;
  process.env.PITCH_UPLOAD_DIR = uploadDir;

  // Clear cached config & middleware so they pick up temp PITCH_UPLOAD_DIR
  const envPath = require.resolve('../../src/config/env');
  const mwPath = require.resolve('../../src/middlewares/uploadMiddleware');
  delete require.cache[envPath];
  delete require.cache[mwPath];

  const origConsoleError = console.error;
  const logged = [];
  console.error = (...args) => logged.push(args);

  try {
    const mw = require('../../src/middlewares/uploadMiddleware');
    assert.equal(fs.existsSync(uploadDir), false);
    assert.equal(mw.ensurePitchUploadDir(), path.resolve(uploadDir));
    assert.equal(fs.existsSync(uploadDir), true);

    const managedName = '1700000000000-11111111-2222-3333-4444-555555555555.png';
    const managedPath = path.join(uploadDir, managedName);

    // Valid PNG signature (>= 12 bytes)
    const pngBytes = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from('IHDRDATA'),
    ]);
    fs.writeFileSync(managedPath, pngBytes);
    assert.equal(mw._private.hasValidImageSignature({ path: managedPath, mimetype: 'image/png' }), true);
    assert.equal(mw._private.hasValidImageSignature({ path: managedPath, mimetype: 'image/jpeg' }), false);

    // Valid JPEG signature
    const jpgPath = path.join(uploadDir, '1700000000001-11111111-2222-3333-4444-555555555555.jpg');
    fs.writeFileSync(jpgPath, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(12)]));
    assert.equal(mw._private.hasValidImageSignature({ path: jpgPath, mimetype: 'image/jpeg' }), true);

    // Valid WebP signature
    const webpPath = path.join(uploadDir, '1700000000002-11111111-2222-3333-4444-555555555555.webp');
    fs.writeFileSync(webpPath, Buffer.from('RIFF\x00\x00\x00\x00WEBPVP8 '));
    assert.equal(mw._private.hasValidImageSignature({ path: webpPath, mimetype: 'image/webp' }), true);

    // Reject spoofed/short files and cleanup
    const fakePath = path.join(uploadDir, '1700000000003-11111111-2222-3333-4444-555555555555.png');
    fs.writeFileSync(fakePath, Buffer.from('not-an-image-at-all'));
    let nextErr = null;
    const req = { file: { path: fakePath, mimetype: 'image/png' } };
    mw.validatePitchImageSignature(req, {}, (err) => { nextErr = err; });
    assert.equal(nextErr.status, 422);
    assert.equal(nextErr.code, 'INVALID_IMAGE_CONTENT');
    assert.equal(req.file, null);
    assert.equal(fs.existsSync(fakePath), false, 'spoofed file must be removed');

    // Reject path traversal & unmanaged filenames in resolveManagedUploadPath
    assert.equal(mw._private.resolveManagedUploadPath('/uploads/pitches/../secret.png'), null);
    assert.equal(mw._private.resolveManagedUploadPath('/uploads/pitches/manual-user-file.png'), null);
    assert.equal(mw._private.resolveManagedUploadPath('/images/pitch-5.svg'), null);
    assert.equal(mw._private.resolveManagedUploadPath(`/uploads/pitches/${managedName}`), path.resolve(managedPath));

    // Refuse to delete unmanaged file inside upload dir and outside file
    const unmanagedPath = path.join(uploadDir, 'keep-me-user-asset.png');
    fs.writeFileSync(unmanagedPath, pngBytes);
    assert.equal(mw.removeUploadedFile({ path: unmanagedPath }, 'test_unmanaged'), false);
    assert.equal(fs.existsSync(unmanagedPath), true, 'unmanaged file must not be deleted');

    const outsidePath = path.join(tempRoot, managedName);
    fs.writeFileSync(outsidePath, pngBytes);
    assert.equal(mw.removeUploadedFile({ path: outsidePath }, 'test_outside'), false);
    assert.equal(fs.existsSync(outsidePath), true, 'outside file must not be deleted');

    // Verify cleanup logs never leak absolute filesystem paths
    const logText = JSON.stringify(logged);
    assert(!logText.includes(tempRoot), 'cleanup log must not expose internal filesystem paths');
    assert(logText.includes('UNMANAGED_FILENAME'));
    assert(logText.includes('OUTSIDE_UPLOAD_ROOT'));

    // Cleanup managed file succeeds
    assert.equal(mw.removePublicPitchImage(`/uploads/pitches/${managedName}`, 'test_replace'), true);
    assert.equal(fs.existsSync(managedPath), false);

    // Non-existent managed file returns false silently
    assert.equal(mw.removePublicPitchImage(`/uploads/pitches/${managedName}`, 'test_missing'), false);

    // File filter rejects invalid MIME types with AppError 422
    let mimeErr = null;
    mw._private.imageFileFilter({}, { mimetype: 'image/svg+xml' }, (err) => { mimeErr = err; });
    assert.equal(mimeErr.status, 422);
    assert.equal(mimeErr.code, 'INVALID_IMAGE_TYPE');
    assert.equal(mimeErr.expose, true);

    // cleanupUncommittedUpload removes uncommitted file on res close
    const uncommittedPath = path.join(uploadDir, '1700000000004-11111111-2222-3333-4444-555555555555.jpg');
    fs.writeFileSync(uncommittedPath, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(12)]));
    let closeHandler = null;
    const mockReq = { file: { path: uncommittedPath } };
    const mockRes = { once(ev, fn) { if (ev === 'close') closeHandler = fn; } };
    mw.cleanupUncommittedUpload(mockReq, mockRes, () => {});
    closeHandler();
    assert.equal(mockReq.file, null);
    assert.equal(fs.existsSync(uncommittedPath), false);

    // Truncated header (< 12 bytes) must be rejected
    const shortPath = path.join(uploadDir, '1700000000006-11111111-2222-3333-4444-555555555555.png');
    fs.writeFileSync(shortPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    assert.equal(mw._private.hasValidImageSignature({ path: shortPath, mimetype: 'image/png' }), false);
    fs.unlinkSync(shortPath);

    // isInsideDir handles sibling prefixes and Windows casing cleanly
    const resolvedUpload = path.resolve(uploadDir);
    assert.equal(mw._private.isInsideDir(path.join(`${resolvedUpload}2`, managedName), resolvedUpload), false);
    if (process.platform === 'win32') {
      const swappedDrive = resolvedUpload[0] === resolvedUpload[0].toUpperCase()
        ? resolvedUpload[0].toLowerCase() + resolvedUpload.slice(1)
        : resolvedUpload[0].toUpperCase() + resolvedUpload.slice(1);
      assert.equal(mw._private.isInsideDir(path.join(swappedDrive, managedName), resolvedUpload), true);
    }

    // Refuse to delete non-regular file (directory with managed-looking name)
    const dirWithManagedName = path.join(uploadDir, '1700000000007-11111111-2222-3333-4444-555555555555.png');
    fs.mkdirSync(dirWithManagedName);
    assert.equal(mw.removeUploadedFile({ path: dirWithManagedName }, 'test_dir'), false);
    assert.equal(fs.existsSync(dirWithManagedName), true);
    fs.rmdirSync(dirWithManagedName);

    // cleanupUncommittedUpload preserves committed or in-flight persisting file
    const committedPath = path.join(uploadDir, '1700000000005-11111111-2222-3333-4444-555555555555.jpg');
    fs.writeFileSync(committedPath, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(12)]));
    const mockReq2 = { file: { path: committedPath }, _uploadCommitted: true };
    const mockRes2 = { once(ev, fn) { if (ev === 'close') closeHandler = fn; } };
    mw.cleanupUncommittedUpload(mockReq2, mockRes2, () => {});
    closeHandler();
    assert.equal(fs.existsSync(committedPath), true);

    const mockReq3 = { file: { path: committedPath }, _uploadPersisting: true };
    const mockRes3 = { once(ev, fn) { if (ev === 'close') closeHandler = fn; } };
    mw.cleanupUncommittedUpload(mockReq3, mockRes3, () => {});
    closeHandler();
    assert.equal(fs.existsSync(committedPath), true);

    // unlinkSync error logging must not leak internal filesystem path
    const origUnlink = fs.unlinkSync;
    fs.unlinkSync = () => {
      const e = new Error(`EPERM: cannot unlink ${committedPath}`);
      e.code = 'EPERM';
      throw e;
    };
    try {
      logged.length = 0;
      assert.equal(mw.removeUploadedFile({ path: committedPath }, 'test_eperm'), false);
      const epermLog = JSON.stringify(logged);
      assert(epermLog.includes('EPERM'));
      assert(!epermLog.includes(tempRoot), 'cleanup error log must not expose path');
    } finally {
      fs.unlinkSync = origUnlink;
    }
  } finally {
    console.error = origConsoleError;
    if (prevDir === undefined) delete process.env.PITCH_UPLOAD_DIR;
    else process.env.PITCH_UPLOAD_DIR = prevDir;
    delete require.cache[envPath];
    delete require.cache[mwPath];
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
