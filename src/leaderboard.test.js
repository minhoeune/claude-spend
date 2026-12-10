const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Keep saved keys in a temp home, and send requests to the real hosted API code with an in-memory store.
process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-spend-test-'));
process.env.CLAUDE_SPEND_LEADERBOARD_URL = 'https://lb.test';
process.env.KV_REST_API_URL = 'https://redis.test';
process.env.KV_REST_API_TOKEN = 'test';
const { scoresFrom, join, leave, board } = require('./leaderboard');

const store = new Map();
const hostedApi = import('../api/leaderboard.mjs').then(m => m.default);
globalThis.fetch = async (url, options = {}) => {
  if (url === 'https://redis.test') {
    const [cmd, , field, value] = JSON.parse(options.body);
    const result = {
      HGETALL: () => [...store].flat(),
      HGET: () => store.get(field) ?? null,
      HSET: () => (store.set(field, value), 1),
      HDEL: () => Number(store.delete(field)),
    }[cmd]();
    return Response.json({ result });
  }
  if (url === 'https://api.github.com/user') {
    return options.headers.authorization === 'Bearer gh-token'
      ? Response.json({ id: 7, login: 'octocat' })
      : new Response('{}', { status: 401 });
  }
  return (await hostedApi).fetch(new Request(url, options));
};

const now = Date.now();
const data = {
  sessions: [{ queries: [{ assistantTimestamp: new Date(now).toISOString(), totalTokens: 100, cost: 1 }] }],
  totals: { totalTokens: 100, totalCost: 1 },
};
const names = async () => (await board(data)).entries.map(e => e.name).sort();

test('sends only the last 30 days of tokens and cost', () => {
  const at = Date.parse('2026-12-10T00:00:00Z');
  const old = {
    sessions: [{
      queries: [
        { assistantTimestamp: '2026-12-01T00:00:00Z', totalTokens: 100, cost: 1.004 },
        { assistantTimestamp: '2026-10-01T00:00:00Z', totalTokens: 900, cost: 9 },
      ],
    }],
    totals: { totalTokens: 1000, totalCost: 10.004 },
  };
  assert.deepStrictEqual(scoresFrom(old, at), { tokens30d: 100, cost30d: 1 });
});

test('signing in again with the same nickname reuses its key', async () => {
  await join(data, { nickname: 'Ada' });
  await join(data, { nickname: 'ada' });
  assert.deepStrictEqual(await names(), ['ada']);
  assert.strictEqual((await board(data)).me.id, 'nick:ada');
});

test('switching identity replaces the old entry', async () => {
  await join(data, { githubToken: 'gh-token' });
  assert.deepStrictEqual(await names(), ['octocat']);
  await join(data, { nickname: 'Grace' });
  assert.deepStrictEqual(await names(), ['Grace']);
});

test('a nickname held by another computer is refused and nothing changes', async () => {
  store.set('nick:taken', JSON.stringify({ id: 'nick:taken', name: 'taken', keyHash: 'someone-else', updatedAt: new Date().toISOString() }));
  await assert.rejects(join(data, { nickname: 'taken' }), /taken/);
  assert.strictEqual((await board(data)).me.name, 'Grace');
  await leave();
  assert.strictEqual((await board(data)).me, null);
});
