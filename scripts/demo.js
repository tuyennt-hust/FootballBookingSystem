const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { once } = require('node:events');
const http = require('node:http');
const { readInitScripts } = require('./database-init');

const host = '127.0.0.1';
const root = path.resolve(__dirname, '..');
const image = 'postgres:17.12';

// Windows environment names are case-insensitive, but copied JS keys are not.
function dockerEnvironment(source) {
  return Object.fromEntries(Object.entries(source).map(([name, value]) => [
    /^(DOCKER_HOST|DOCKER_CONTEXT|POSTGRES_PASSWORD)$/i.test(name) ? name.toUpperCase() : name, value,
  ]));
}

function localEndpoint(endpoint) {
  if (!/^(unix:\/\/\/[^/]|npipe:\/\/\/\/\.\/pipe\/[^/])/.test(endpoint)) {
    throw new Error('Select a local Docker socket or named pipe');
  }
  return endpoint;
}

function ownedContainer(info, id, run) {
  return /^[a-f0-9]{64}$/.test(id) && info.Id === id && info.Config?.Labels?.['football.demo'] === run;
}

function localPort(bindings) {
  const [binding] = bindings;
  if (bindings.length !== 1 || binding.HostIp !== host ||
      !/^[1-9]\d{0,4}$/.test(binding.HostPort) || Number(binding.HostPort) > 65535) {
    throw new Error('Unexpected database binding');
  }
  return binding.HostPort;
}

// The container expires even if the terminal is killed without a signal.
// The official entrypoint still initializes an empty tmpfs cluster.
const entrypoint = [
  'touch /tmp/demo-live',
  '(while sleep 30; do if find /tmp/demo-live -mmin +2 | grep -q .; then kill -INT 1; exit; fi; done) &',
  'exec docker-entrypoint.sh postgres -c cluster_name="$POSTGRES_USER"',
].join('\n');

function disposableDatabase(run, password) {
  let id;
  const env = dockerEnvironment(process.env);
  env.POSTGRES_PASSWORD = password;
  function docker(args, input, timeout = 15000) {
    return execFileSync('docker', args, {
      encoding: 'utf8', input, timeout, stdio: 'pipe', windowsHide: true,
      env,
    }).trim();
  }

  function inspect() {
    const info = JSON.parse(docker(['inspect', id]))[0];
    if (!ownedContainer(info, id, run)) throw new Error('Unverified demo container');
    return info;
  }

  return {
    start() {
      const endpoint = !env.DOCKER_CONTEXT && env.DOCKER_HOST
        ? env.DOCKER_HOST
        : docker(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']);
      delete env.DOCKER_CONTEXT;
      env.DOCKER_HOST = localEndpoint(endpoint);
      docker(['version', '--format', '{{.Server.Version}}']);
      console.log('Preparing ' + image + ' for ' + run);
      id = docker(['run', '-d', '--rm', '--label', 'football.demo=' + run,
        '--tmpfs', '/var/lib/postgresql/data:rw', '-p', host + '::5432',
        '-e', 'POSTGRES_PASSWORD', '-e', 'POSTGRES_USER=' + run, '--entrypoint', 'bash',
        image, '-ec', entrypoint], undefined, 120000);
      const info = inspect();
      if (info.Mounts.some(m => m.Type !== 'tmpfs')) throw new Error('Unexpected storage');
      return localPort(info.NetworkSettings.Ports['5432/tcp']);
    },
    initialize() {
      docker(['exec', id, 'sh', '-ec',
        'until pg_isready -h 127.0.0.1 -U "$POSTGRES_USER" >/dev/null; do sleep 1; done'], undefined, 60000);
      inspect();
      const guard = "SELECT 1 / ((current_user = '" + run +
        "' AND current_database() = current_user AND current_setting('cluster_name') = current_user)::int);";
      docker(['exec', '-i', id, 'psql', '-Xq', '-v', 'ON_ERROR_STOP=1', '-U', run, '-d', run],
        [guard, ...readInitScripts(root, { demo: true })].join('\n'), 60000);
    },
    heartbeat() {
      docker(['exec', id, 'touch', '/tmp/demo-live']);
    },
    remove() {
      if (!id) return;
      inspect();
      docker(['rm', '-f', id]);
      id = undefined;
    },
  };
}

async function launch() {
  const run = 'fb_' + randomBytes(12).toString('hex');
  const password = randomBytes(32).toString('hex');
  const database = disposableDatabase(run, password);
  const server = http.createServer();
  let temp, timer, stopping;
  let hint = 'Free 127.0.0.1:3083 and retry.';
  function cleanup() {
    process.removeListener('exit', cleanup);
    clearInterval(timer);
    try {
      database.remove();
    } catch {
      console.error('Check Docker for label football.demo=' + run + '. Automatic expiry may be pending.');
      process.exitCode = 1;
    }
    if (!temp) return;
    try {
      process.chdir(root);
      if (fs.lstatSync(temp).isSymbolicLink() ||
          fs.readFileSync(path.join(temp, '.owner'), 'utf8') !== run) throw new Error('Unknown directory');
      fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      console.error('Could not remove temporary uploads. Check the system temp folder for ' + run);
      process.exitCode = 1;
    }
  }
  function stop() {
    if (stopping) return;
    stopping = true;
    server.close();
    server.closeAllConnections();
    cleanup();
    process.exit(process.exitCode || 0);
  }
  process.once('exit', cleanup);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(signal, stop);
  try {
    server.listen(3083, host);
    await once(server, 'listening');
    hint = 'Restore the repository images and install dependencies with npm ci.';
    require.resolve('pg');
    hint = 'Start local Docker, select a local socket or named pipe and allow pulls of ' + image + '.';
    const port = database.start();
    hint = 'Database startup or initialization failed. Check Docker and restore the six demo SQL files.';
    database.initialize();

    // Load dotenv only in a newly created empty directory. Restore the project
    // working directory for Express templates and static files afterwards.
    temp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), run + '-'));
    fs.writeFileSync(path.join(temp, '.owner'), run);
    for (const name of Object.keys(process.env)) {
      if (/^(PG|DB_|SESSION_|PORT$|PITCH_UPLOAD_DIR$|DEMO_PITCH_PHOTOS$)/i.test(name)) delete process.env[name];
    }
    Object.assign(process.env, {
      NODE_ENV: 'development', PORT: '3083', DB_HOST: host, DB_PORT: port,
      DB_USER: run, DB_NAME: run, DB_PASSWORD: password,
      SESSION_SECRET: randomBytes(32).toString('hex'), SESSION_COOKIE_NAME: run,
      PITCH_UPLOAD_DIR: path.join(temp, 'pitches'),
    });
    hint = 'Cannot verify demo database or photography. Restore the original fixture and retry.';
    const { Client } = require('pg');
    const client = new Client({ host, port: Number(port), database: run, user: run, password,
      connectionTimeoutMillis: 5000, query_timeout: 10000 });
    client.on('error', () => {
      console.error('Lost connection to the demo database. Check Docker and retry.');
      process.exitCode = 1;
      stop();
    });
    await client.connect();
    try {
      const result = await client.query("SELECT current_setting('cluster_name') AS cluster, current_user AS role, current_database() AS db");
      const { cluster, role, db } = result.rows[0];
      if ([cluster, role, db].some(value => value !== run)) throw new Error('Unexpected database');
      const { rows } = await client.query('SELECT * FROM san_bong ORDER BY ma_san LIMIT 41');
      const resolve = require('../src/utils/featuredImage').createFeaturedImageResolver(rows);
      if (rows.length !== 40) throw new Error('Unexpected seed');
      for (const row of rows) {
        const { imageSrcset } = resolve(row);
        if (!imageSrcset) throw new Error('Unexpected seed');
        for (const source of imageSrcset.split(', ')) {
          const file = fs.statSync(path.join(root, 'public', source.split(' ')[0]));
          if (!file.isFile() || !file.size) throw new Error('Missing photograph');
        }
      }
    } finally {
      await client.end();
    }

    process.env.DEMO_PITCH_PHOTOS = 'true';
    process.chdir(temp);
    require('../src/config/env');
    process.chdir(root);
    hint = 'Application startup failed. Check Node.js and run npm ci.';
    server.on('request', require('../src/app'));
    timer = setInterval(() => {
      try { database.heartbeat(); } catch {
        console.error('Demo database unavailable. Restart Docker and run npm run demo again.');
        process.exitCode = 1;
        stop();
      }
    }, 30000);
    console.log('Local demo ready: http://127.0.0.1:3083/ | PostgreSQL ready | 40/40 photos');
    console.log('Customer, owner and admin logins: README > Demo Accounts. Ctrl+C to stop and discard data.');
  } catch {
    console.error('Demo failed. ' + hint);
    process.exitCode = 1;
    stop();
  }
}

module.exports = { ownedContainer, localPort, localEndpoint, dockerEnvironment };
if (require.main === module) launch();
