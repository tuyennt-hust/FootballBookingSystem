const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { absolute, walk, validateProject, runChecks } = require('../../scripts/project-validation');

test('shared checks accept this release and report extra missing requirements', () => {
  const errors = [];
  const manifest = validateProject(['missing-fixture.txt'], message => errors.push(message));
  assert.equal(manifest.version, require('../../package.json').version);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /missing-fixture\.txt/);
});

test('source traversal includes nested modules and filters by extension', () => {
  const files = walk(absolute('src'), '.js');
  assert.ok(files.includes(absolute('src/repositories/authRepository.js')));
  assert.ok(files.every(file => file.endsWith('.js')));
  assert.deepEqual(walk(absolute('missing-fixture'), '.js'), []);
});

test('import is silent and validation resolves the project outside its working directory', () => {
  const output = execFileSync(process.execPath, ['-e', `
    const { validateProject } = require('./project-validation');
    validateProject([], require('node:assert').fail);
    process.stdout.write('done');
  `], { cwd: absolute('scripts'), encoding: 'utf8' });
  assert.equal(output, 'done');
});

test('aggregate uses one manifest per run and stops at the first failed check', () => {
  const seen = [];
  const record = manifest => {
    seen.push(manifest);
    return true;
  };
  assert.equal(runChecks(record, record, () => false, record), false);
  assert.equal(seen.length, 2);
  assert.equal(seen[0], seen[1]);
  assert.equal(runChecks(record), true);
  assert.notEqual(seen[0], seen[2]);
});
