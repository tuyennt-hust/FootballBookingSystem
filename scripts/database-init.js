const fs = require('node:fs');
const path = require('node:path');

class InitFileError extends Error {}

// Explicit order mirrors the six Compose destinations, with seed opt-in only.
function readInitScripts(root, { demo = false } = {}) {
  const files = [
    'init/01_schema.sql',
    'init/01_slots.sql',
    ...(demo ? ['fixtures/02_seed.sql'] : []),
    'init/03_functions.sql',
    'init/04_triggers.sql',
    'init/05_views.sql',
  ];
  return files.map(file => {
    try {
      return fs.readFileSync(path.join(root, 'database', file), 'utf8');
    } catch (cause) {
      throw new InitFileError(`Cannot read database/${file}. Check the file and permissions.`, { cause });
    }
  });
}

module.exports = { readInitScripts, InitFileError };
