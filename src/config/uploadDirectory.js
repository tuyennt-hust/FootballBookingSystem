const fs = require('node:fs');
const path = require('node:path');

const project = path.resolve(__dirname, '../..');
const canonicalProject = fs.realpathSync.native(project);

function inside(root, dir) {
  const rel = path.relative(root, dir);
  return !!rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

function checkBoundary(dir, app = project) {
  if (dir === path.parse(dir).root || !path.relative(app, dir) || inside(dir, app)
      || (inside(app, dir) && !inside(path.join(app, 'public/uploads'), dir))) {
    throw new Error('PITCH_UPLOAD_DIR must be a dedicated directory under public/uploads or outside the application');
  }
}

function resolveDirectory(value) {
  if (value === undefined) return path.join(project, 'public/uploads/pitches');
  if (!value.trim() || value.trim() !== value || value.includes('\0') ||
      (process.platform !== 'win32' && (value.includes('\\') || /^[a-z]:/i.test(value))) ||
      (process.platform === 'win32' && (/^[a-z]:(?![\\/])|^[\\/](?![\\/])|^[\\/]{2}[?.]/i.test(value)
        || value.replace(/^[a-z]:/i, '').includes(':')))) {
    throw new Error('PITCH_UPLOAD_DIR requires an unambiguous native directory path');
  }
  const dir = path.resolve(value);
  checkBoundary(dir);
  return dir;
}

// Check existing ancestors before mkdir and again on every read/write/delete.
function verifyDirectory(dir) {
  for (let current = dir; ; current = path.dirname(current)) {
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) {
      throw new Error('PITCH_UPLOAD_DIR must contain only real directories (no links or junctions)');
    }
    if (stat) {
      checkBoundary(path.resolve(fs.realpathSync.native(current), path.relative(current, dir)), canonicalProject);
      break;
    }
    if (current === path.dirname(current)) throw new Error('PITCH_UPLOAD_DIR root unavailable');
  }
  for (let parent = path.dirname(dir); parent !== path.dirname(parent); parent = path.dirname(parent)) {
    if (fs.lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error('PITCH_UPLOAD_DIR cannot traverse a link or junction');
    }
  }
}

module.exports = { resolveDirectory, verifyDirectory };
