const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { readInitScripts, InitFileError } = require('../../scripts/database-init');

test('bootstrap uses only required files in order and fails closed on missing inputs', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-init-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const demo = ['init/01_schema.sql', 'init/01_slots.sql', 'fixtures/02_seed.sql',
    'init/03_functions.sql', 'init/04_triggers.sql', 'init/05_views.sql'];
  const production = demo.filter(file => !file.startsWith('fixtures/'));
  const target = file => path.join(root, 'database', file);
  for (const file of [...demo, 'examples/06_queries.sql', 'fixtures/07_big_data.sql']) {
    fs.mkdirSync(path.dirname(target(file)), { recursive: true });
    fs.writeFileSync(target(file), file);
  }
  assert.deepEqual(readInitScripts(root), production);
  assert.deepEqual(readInitScripts(root, { demo: true }), demo);
  for (const file of demo) {
    fs.renameSync(target(file), target(path.basename(file)));
    const missing = error => error instanceof InitFileError && error.message.includes('database/' + file);
    assert.throws(() => readInitScripts(root, { demo: true }), missing);
    if (production.includes(file)) assert.throws(() => readInitScripts(root), missing);
    else assert.deepEqual(readInitScripts(root), production);
    fs.renameSync(target(path.basename(file)), target(file));
  }
});
