const test = require('node:test');
const assert = require('node:assert/strict');
const { ownedContainer, localPort, localEndpoint, dockerEnvironment } = require('../../scripts/demo');

test('mixed-case Docker overrides cannot survive endpoint pinning on Windows', () => {
  const env = dockerEnvironment({ Docker_Context: 'desktop', Docker_Host: 'ssh://server', Path: 'bin' });
  assert.deepEqual(env, { DOCKER_CONTEXT: 'desktop', DOCKER_HOST: 'ssh://server', Path: 'bin' });
});

test('only local Docker sockets and Windows named pipes can host the demo', () => {
  for (const endpoint of ['unix:///var/run/docker.sock', 'npipe:////./pipe/dockerDesktopLinuxEngine']) {
    assert.equal(localEndpoint(endpoint), endpoint);
  }
  for (const endpoint of ['tcp://127.0.0.1:2375', 'ssh://server', 'npipe:////server/pipe/docker', 'unix://server/path']) {
    assert.throws(() => localEndpoint(endpoint), /local Docker/);
  }
});

const id = 'a'.repeat(64);
const run = 'fb_' + 'b'.repeat(24);
const own = { Id: id, Config: { Labels: { 'football.demo': run } } };

test('cleanup requires the exact full container ID and per-run label', () => {
  assert.ok(ownedContainer(own, id, run));
  assert.ok(!ownedContainer(own, id.slice(0, 12), run));
  assert.ok(!ownedContainer(own, 'c'.repeat(64), run));
  assert.ok(!ownedContainer(own, id, 'other'));
  assert.ok(!ownedContainer({ Id: id }, id, run));
});

test('the demo refuses ambiguous bindings and non-loopback databases', () => {
  const local = { HostIp: '127.0.0.1', HostPort: '31400' };
  assert.equal(localPort([local]), '31400');
  for (const bindings of [[], [local, local], [{ ...local, HostIp: '0.0.0.0' }],
    [{ ...local, HostPort: '0' }], [{ ...local, HostPort: '65536' }]]) {
    assert.throws(() => localPort(bindings));
  }
});
