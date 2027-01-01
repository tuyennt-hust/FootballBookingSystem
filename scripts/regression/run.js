// Run from the checkout through npm. Never load application modules here.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomBytes } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { readInitScripts } = require('../database-init');

const major = process.argv[2] || '17';
assert(['16', '17'].includes(major));
const image = major === '17' ? 'postgres:17.12' : 'postgres:16';
const user = 'fb_' + randomBytes(12).toString('hex');
const password = randomBytes(32).toString('hex');
const db = user + '_app';
const root = fs.mkdtempSync(path.join(os.tmpdir(), user));
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const docker = (args, input) => execFileSync('docker', args, {
  encoding: 'utf8', input, timeout: 180000, stdio: ['pipe','pipe','pipe'],
  env: { ...process.env, POSTGRES_PASSWORD: password }
}).trim();
let id;
function identify() {
  assert.match(id, /^[a-f0-9]{64}$/);
  const data = JSON.parse(docker(['inspect', id]))[0];
  assert.equal(data.Id, id);
  assert.equal(data.Config.Labels['football.run'], user);
  assert.equal(data.Config.Image, image);
  return data;
}

function sql(database, command) {
  identify();
  assert([db, user+'_edge', user+'_mig', user+'_big', user+'_guards', user+'_ops', user+'_reports',
    ...Array.from({length:6}, (_,i)=>user+'_s'+i)].includes(database));
  return docker(['exec','-i',id,'psql','-XAtq','-v','ON_ERROR_STOP=1','-U',user,'-d',database],
    "SELECT 1 / ((current_user = '"+user+"' AND current_database() = '"+database+
    "' AND current_setting('cluster_name') = '"+user+"')::int);\n"+command);
}

function run() {
  const paths = execFileSync('git',['ls-files','-z','--cached'],
    {encoding:'utf8'}).split('\0').filter(Boolean);
  for (const f of new Set([...paths,'scripts/regression/http.js','scripts/regression/a2.js','scripts/regression/a3.js','scripts/regression/a5.js','scripts/regression/a6.js','scripts/regression/run.js'])) {
    if (!/^(src|tests|views|scripts|docs|database|diagrams|public)\/|^(package(-lock)?\.json|README.md|CHANGELOG.md|\.env.example|\.gitignore|docker-compose.yml)$/.test(f)) continue;
    if (/^public\/uploads\/(?!\.gitkeep$)|(^|\/)\.env($|\.(?!example$))/.test(f)) continue;
    assert(fs.lstatSync(f).isFile());
    const dest = path.join(root,f);
    fs.mkdirSync(path.dirname(dest),{recursive:true});
    fs.copyFileSync(f,dest);
  }
  const env = Object.fromEntries(['PATH','SystemRoot','TEMP','TMP','HOME','USERPROFILE','LOCALAPPDATA','APPDATA','ComSpec','PATHEXT']
    .filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
  const child = (...args) => execFileSync(process.execPath,args,{cwd:root,env,stdio:'inherit',timeout:180000});
  const npm = (...args) => child(process.env.npm_execpath,...args);
  npm('ci','--ignore-scripts','--no-audit','--no-fund','--include=dev');
  id = docker(['run','-d','--rm','--label','football.run='+user,
    '--tmpfs','/var/lib/postgresql/data:rw','-p','127.0.0.1::5432',
    '-e','POSTGRES_PASSWORD','-e','POSTGRES_USER='+user,'-e','POSTGRES_DB='+db,
    image,'postgres','-c','cluster_name='+user]);
  const data = identify();
  const binding = data.NetworkSettings.Ports['5432/tcp'][0];
  assert.equal(binding.HostIp,'127.0.0.1');
  assert(data.Mounts.every(m=>m.Type==='tmpfs'));
  docker(['exec',id,'sh','-ec','until pg_isready -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" >/dev/null; do sleep 1; done']);
  const version = sql(db,'SHOW server_version;').split('\n').pop();
  assert(version.startsWith(major+'.'));
  console.log('Target',user,version);
  Object.assign(env,{DB_HOST:'127.0.0.1',DB_PORT:binding.HostPort,DB_USER:user,DB_NAME:db,
    DB_PASSWORD:password,SESSION_SECRET:randomBytes(32).toString('hex'),NODE_ENV:'test'});
  const init = readInitScripts(root, { demo: true }).join('\n');
  sql(db,init);
  npm('run','check');
  npm('run','db:check');
  child('scripts/regression/finance.js');
  sql(db,'CREATE DATABASE '+user+'_reports');
  sql(user+'_reports',init);
  child('scripts/regression/reporting.js', 'demo');
  sql(db,'CREATE DATABASE '+user+'_ops');
  sql(user+'_ops',init);
  child('scripts/regression/operations.js');
  sql(db,'CREATE DATABASE '+user+'_edge');
  sql(user+'_edge',init);
  child('scripts/regression/edges.js');
  sql(db,'CREATE DATABASE '+user+'_fresh');
  child('scripts/regression/provision.js');
  const suites = fs.readdirSync(path.join(root,'tests/database')).filter(f=>f.endsWith('_test.sql')).sort();
  assert.equal(suites.length,6);
  const failures = [];
  for (const [i,file] of suites.entries()) {
    const target = user+'_s'+i;
    sql(db,'CREATE DATABASE '+target);
    const suite = read('tests/database/'+file);
    // Simulate a client that would recover from a failed statement using savepoints.
    // The suite itself must turn ON_ERROR_STOP back on before its guard.
    const guard = '\\set ON_ERROR_STOP off\n\\set ON_ERROR_ROLLBACK on\n'
      + suite.split('END $guard$;')[0]+'END $guard$;';
    assert(guard.includes('Disposable regression target required'));
    // Even a database with a valid generated name must reject a missing session marker.
    const refused = e=>e.status===3 && e.stderr.includes('Disposable regression target required');
    assert.throws(()=>sql(target,guard),refused);
    assert.throws(()=>sql(db,"SET football.suite = '"+db+"';\n"+guard),refused);
    console.log('PASS guard',file);
    try {
      sql(target,init);
      const counts = 'SELECT (SELECT count(*) FROM dat_san),(SELECT count(*) FROM thanh_toan),(SELECT count(*) FROM chi_tiet_dich_vu);';
      const before = sql(target,counts);
      sql(target,"SET football.suite = '"+target+"';\n"+suite);
      assert.equal(sql(target,counts),before);
      console.log('PASS',file,before.split('\n').pop());
    } catch (e) {
      failures.push(file);
      console.error('FAIL',file,e.message);
    }
  }
  sql(db,'CREATE DATABASE '+user+'_mig');
  sql(user+'_mig',init);
  checkPriceMigration(user+'_mig');
  child('scripts/regression/lifecycle.js');
  sql(db,'CREATE DATABASE '+user+'_big');
  sql(user+'_big',init);
  sql(db,'CREATE DATABASE '+user+'_guards');
  sql(user+'_guards',init);
  child('scripts/regression/a2.js');
  child('scripts/regression/reporting.js', 'large');
  child('scripts/regression/pagination.js', 'demo');
  child('scripts/regression/pagination.js', 'large');
  child('scripts/regression/a3.js');
  child('scripts/regression/a5.js');
  child('scripts/regression/adminAccounts.js');
  child('scripts/regression/a6.js');
  child('scripts/regression/http.js',...process.argv.slice(3));
  assert.deepEqual(failures,[]);
}
function checkPriceMigration(target) {
  const snapshot = () => sql(target, `
    SELECT pg_get_constraintdef(oid) FROM pg_constraint
      WHERE conrelid='chi_tiet_dich_vu'::regclass AND contype='p';
    SELECT replace(pg_get_functiondef(oid), chr(13), '') FROM pg_proc
      WHERE pronamespace='public'::regnamespace AND proname ~ '^(fn_|trg_)' ORDER BY proname;
    SELECT pg_get_viewdef('v_dich_vu_ban_chay'::regclass);
    SELECT md5(jsonb_agg(d ORDER BY ma_dat_san)::text) FROM dat_san d;
    SELECT md5(jsonb_agg(t ORDER BY ma_dat_san)::text) FROM thanh_toan t;
    SELECT md5(jsonb_agg(c ORDER BY ma_dat_san,ma_dich_vu,don_gia)::text) FROM chi_tiet_dich_vu c;
  `);
  const fresh = snapshot();
  assert(fresh.includes('PRIMARY KEY (ma_dat_san, ma_dich_vu, don_gia)'));
  // Restore the previous key and payment functions on the isolated seed.
  sql(target, `
    ALTER TABLE chi_tiet_dich_vu DROP CONSTRAINT pk_chi_tiet_dich_vu,
      ADD CONSTRAINT pk_chi_tiet_dich_vu PRIMARY KEY (ma_dat_san, ma_dich_vu);
  `);
  sql(target, read('database/migrations/005_payment_service_guards.sql'));
  const migration = read('database/migrations/007_service_price_history.sql');
  for (let i = 0; i < 2; i++) {
    sql(target, migration);
    sql(target, read('database/migrations/008_booking_payment_lifecycle.sql'));
    assert.equal(snapshot(), fresh);
  }
  console.log('PASS migrations 007 + 008, replay, fresh definitions and exact financial records');
}

try { run(); }
finally {
  try {
    if (id) {
      identify();
      docker(['rm','-f',id]);
    }
  } finally {
    fs.rmSync(root,{recursive:true,force:true,maxRetries:3});
  }
}
