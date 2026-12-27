const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const config = require('../config/env');
const AppError = require('../utils/AppError');
const { logError } = require('../utils/logger');

const MAX_IMAGE_SIZE = 5 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Map([
  ['image/jpeg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
]);
const MANAGED_FILENAME_PATTERN = /^\d+-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:jpg|png|webp)$/i;
const PUBLIC_UPLOAD_PREFIX = '/uploads/pitches/';

function getPitchUploadDir() {
  return path.resolve(config.uploads.pitchDir);
}

function ensurePitchUploadDir() {
  const dir = getPitchUploadDir();
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function isInsideDir(targetPath, rootDir) {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function resolveManagedUploadPath(imageUrl) {
  if (typeof imageUrl !== 'string' || !imageUrl.startsWith(PUBLIC_UPLOAD_PREFIX)) {
    return null;
  }

  const filename = imageUrl.slice(PUBLIC_UPLOAD_PREFIX.length);
  if (!filename || path.basename(filename) !== filename || !MANAGED_FILENAME_PATTERN.test(filename)) {
    return null;
  }

  const uploadDir = getPitchUploadDir();
  const candidate = path.resolve(uploadDir, filename);
  if (!isInsideDir(candidate, uploadDir)) {
    return null;
  }

  return candidate;
}

function removeManagedFileAtPath(targetPath, reason) {
  if (!targetPath) return false;

  const uploadDir = getPitchUploadDir();
  const rel = path.relative(uploadDir, path.resolve(targetPath));
  if (!isInsideDir(targetPath, uploadDir) || path.basename(rel) !== rel) {
    logError('[UPLOAD] Tu choi xoa file ngoai thu muc upload quan ly', {
      name: 'UploadCleanupError',
      code: 'OUTSIDE_UPLOAD_ROOT',
      message: `Skipped unmanaged cleanup (${reason})`,
    });
    return false;
  }

  const basename = path.basename(targetPath);
  if (!MANAGED_FILENAME_PATTERN.test(basename)) {
    logError('[UPLOAD] Tu choi xoa file khong phai dinh dang he thong quan ly', {
      name: 'UploadCleanupError',
      code: 'UNMANAGED_FILENAME',
      message: `Skipped unmanaged cleanup (${reason})`,
    });
    return false;
  }

  try {
    const stat = fs.lstatSync(targetPath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      logError('[UPLOAD] Tu choi xoa symlink hoac khong phai file thuong', {
        name: 'UploadCleanupError',
        code: 'NON_REGULAR_FILE',
        message: `Skipped non-regular cleanup (${reason})`,
      });
      return false;
    }

    fs.unlinkSync(targetPath);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    logError('[UPLOAD] Khong the xoa file upload', {
      name: error.name || 'Error',
      code: error.code || 'CLEANUP_FAILED',
      message: `Upload cleanup failed (${reason})`,
    });
    return false;
  }
}

const storage = multer.diskStorage({
  destination: (req, file, callback) => {
    try {
      callback(null, ensurePitchUploadDir());
    } catch (error) {
      callback(error);
    }
  },
  filename: (req, file, callback) => {
    const extension = ALLOWED_IMAGE_TYPES.get(file.mimetype);
    if (!extension) {
      return callback(new AppError('Ảnh sân chỉ chấp nhận JPG, PNG hoặc WebP.', 422, 'INVALID_IMAGE_TYPE'));
    }
    return callback(null, `${Date.now()}-${crypto.randomUUID()}${extension}`);
  },
});

function imageFileFilter(req, file, callback) {
  if (!ALLOWED_IMAGE_TYPES.has(file.mimetype)) {
    return callback(new AppError('Ảnh sân chỉ chấp nhận JPG, PNG hoặc WebP.', 422, 'INVALID_IMAGE_TYPE'));
  }

  return callback(null, true);
}

const pitchImageUpload = multer({
  storage,
  limits: {
    // Multer 2.3+ treats fileSize as inclusive. Preserve the existing rejection at 5 MiB.
    fileSize: MAX_IMAGE_SIZE - 1,
    files: 1,
  },
  fileFilter: imageFileFilter,
});

function hasValidImageSignature(file) {
  if (!file?.path || !file.mimetype || !ALLOWED_IMAGE_TYPES.has(file.mimetype)) {
    return false;
  }

  const uploadDir = getPitchUploadDir();
  if (!isInsideDir(file.path, uploadDir)) {
    return false;
  }

  let descriptor;
  const buffer = Buffer.alloc(12);
  let bytesRead = 0;
  try {
    const stat = fs.lstatSync(file.path);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      return false;
    }
    descriptor = fs.openSync(file.path, 'r');
    bytesRead = fs.readSync(descriptor, buffer, 0, buffer.length, 0);
  } catch {
    return false;
  } finally {
    if (descriptor !== undefined) {
      try {
        fs.closeSync(descriptor);
      } catch {
        // ignore close errors after read
      }
    }
  }

  if (bytesRead < 12) return false;

  if (file.mimetype === 'image/jpeg') {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (file.mimetype === 'image/png') {
    return buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }
  if (file.mimetype === 'image/webp') {
    return buffer.subarray(0, 4).toString('ascii') === 'RIFF'
      && buffer.subarray(8, 12).toString('ascii') === 'WEBP';
  }
  return false;
}

function validatePitchImageSignature(req, res, next) {
  if (!req.file) return next();
  if (hasValidImageSignature(req.file)) return next();

  removeUploadedFile(req.file, 'invalid_signature');
  req.file = null;
  return next(new AppError(
    'Nội dung file không khớp định dạng ảnh JPG, PNG hoặc WebP.',
    422,
    'INVALID_IMAGE_CONTENT',
  ));
}

function removeUploadedFile(file, reason = 'rejected_or_failed') {
  if (!file?.path) return false;
  return removeManagedFileAtPath(path.resolve(file.path), reason);
}

function removePublicPitchImage(imageUrl, reason = 'replaced') {
  const targetPath = resolveManagedUploadPath(imageUrl);
  if (!targetPath) return false;
  return removeManagedFileAtPath(targetPath, reason);
}

function cleanupUncommittedUpload(req, res, next) {
  res.once('close', () => {
    if (!req._uploadCommitted && !req._uploadPersisting && req.file) {
      removeUploadedFile(req.file, 'aborted_or_uncommitted');
      req.file = null;
    }
  });
  return next();
}

module.exports = {
  cleanupUncommittedUpload,
  ensurePitchUploadDir,
  getPitchUploadDir,
  pitchImageUpload,
  removeUploadedFile,
  removePublicPitchImage,
  MAX_IMAGE_SIZE,
  validatePitchImageSignature,
  _private: {
    hasValidImageSignature,
    imageFileFilter,
    isInsideDir,
    MANAGED_FILENAME_PATTERN,
    resolveManagedUploadPath,
  },
};
