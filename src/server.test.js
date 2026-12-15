const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');
const { once } = require('node:events');
const { spawnSync } = require('node:child_process');

process.env.CLAUDE_CONFIG_DIR = path.join(__dirname, 'no-such-folder'); // keep the test away from your real ~/.claude
const { createServer } = require('./server');

// Status code of a GET with the given Host header.
const get = (port, urlPath, host = '127.0.0.1:' + port) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: urlPath, headers: { host }, agent: false }, res => {
    res.resume();
    resolve(res.statusCode);
  }).on('error', reject);
});

test('the API needs a local Host and the token from the URL the CLI opens', async () => {
  const app = createServer();
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  const t = app.locals.token;
  try {
    assert.strictEqual(await get(port, '/api/data'), 403);
    assert.strictEqual(await get(port, '/api/data?t=wrong'), 403);
    assert.strictEqual(await get(port, '/api/refresh'), 403);
    assert.strictEqual(await get(port, '/api/data?t=' + t), 200);
    assert.strictEqual(await get(port, '/api/data?t=' + t, 'localhost:' + port), 200);
    assert.strictEqual(await get(port, '/api/data?t=' + t, 'evil.example'), 403); // DNS rebinding
    assert.strictEqual(await get(port, '/'), 200); // the page and report.js need no token
    assert.strictEqual(await get(port, '/report.js'), 200);
  } finally {
    server.close();
  }
});

test('the CLI rejects a port outside 1 to 65535', () => {
  const run = spawnSync(process.execPath, [path.join(__dirname, 'index.js'), '--port', '70000', '--no-open'], { encoding: 'utf8', timeout: 10_000 });
  assert.strictEqual(run.status, 1);
  assert.match(run.stderr, /--port must be a number from 1 to 65535/);
});
