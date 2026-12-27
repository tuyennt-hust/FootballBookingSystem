const fs = require('fs');
const path = require('path');
const validateVersion = require('./validate-version');

const root = path.resolve(__dirname, '..');
const absolute = file => path.join(root, file);
const read = file => fs.readFileSync(absolute(file), 'utf8');

function walk(directory, extension) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return walk(fullPath, extension);
    return entry.name.endsWith(extension) ? [fullPath] : [];
  });
}

const sharedFiles = [
  'package-lock.json', 'public/css/ui-v3.css',
  'CHANGELOG.md', 'README.md',
  'docs/API.md', 'docs/Database.md',
  'docs/UserGuide.md', 'docs/Deployment.md',
  'docs/TestPlan.md', 'docs/Security.md',
  'docs/UIUX.md', 'docs/README.md',
  'public/css/ui-v1.css', 'diagrams/ERD.png',
  'diagrams/UseCase.png', 'diagrams/Architecture.png',
  'diagrams/SequenceBooking.png', 'scripts/check-database.js',
  'src/middlewares/securityMiddleware.js',
];

function validateFiles(files, fail) {
  for (const file of files) {
    if (!fs.existsSync(absolute(file))) fail(`Thiếu file bắt buộc: ${file}`);
  }
}

function validateProject(requiredFiles, fail) {
  validateFiles([...sharedFiles, ...requiredFiles], fail);
  const packageJson = JSON.parse(read('package.json'));
  validateVersion(packageJson.version, JSON.parse(read('package-lock.json')), fail);
  if (!read('views/layouts/main.ejs').includes('/css/ui-v1.css')) {
    fail('Layout chưa load ui-v1.css.');
  }
  return packageJson;
}

function runChecks(...checks) {
  const failures = [];
  const manifest = validateProject([], message => failures.push(message));
  for (const check of checks) {
    if (!check(manifest, failures)) return false;
  }
  return failures.length === 0;
}

module.exports = { root, absolute, read, walk, validateFiles, validateProject, runChecks };
