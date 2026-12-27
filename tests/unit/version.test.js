const test = require('node:test');
const assert = require('node:assert/strict');
const validateVersion = require('../../scripts/validate-version');

function errors(version, top = version, root = version) {
  const messages = [];
  validateVersion(version, { version: top, packages: { '': { version: root } } },
    message => messages.push(message));
  return messages;
}

test('accepts synchronized release and prerelease metadata', () => {
  assert.deepEqual(errors('2.3.4'), []);
  assert.deepEqual(errors('2.3.4-rc.1+build.7'), []);
});

test('checks both lockfile version fields independently', () => {
  assert.match(errors('2.3.4', '2.3.3')[0], /package-lock.json version/);
  assert.match(errors('2.3.4', '2.3.4', '2.3.3')[0], /packages\[""\]/);
  const failures = [];
  validateVersion('2.3.4', {}, message => failures.push(message));
  assert.equal(failures.length, 2);
});

test('rejects missing or invalid versions even when metadata agrees', () => {
  for (const value of [undefined, null, 1, '', 'v2.3.4', '2.3', '02.3.4', '2.3.4-01']) {
    assert.match(errors(value)[0], /SemVer/);
  }
});
