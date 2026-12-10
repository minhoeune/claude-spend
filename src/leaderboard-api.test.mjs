import test from 'node:test';
import assert from 'node:assert';
import handler from '../api/leaderboard.mjs';

// In-memory stand-ins for Upstash Redis and the GitHub user API.
const store = new Map();
process.env.KV_REST_API_URL = 'https://redis.test';
process.env.KV_REST_API_TOKEN = 'test';
globalThis.fetch = async (url, options = {}) => {
  if (url === 'https://redis.test') {
    const [cmd, , field, value] = JSON.parse(options.body);
    const result = {
      HGETALL: () => [...store].flat(),
      HGET: () => store.get(field) ?? null,
      HSET: () => store.set(field, value) && 1,
      HDEL: () => Number(store.delete(field)),
    }[cmd]();
    return Response.json({ result });
  }
  if (url === 'https://api.github.com/user') {
    return options.headers.authorization === 'Bearer good'
      ? Response.json({ id: 42, login: 'octocat' })
      : new Response('{}', { status: 401 });
  }
  throw new Error('unexpected fetch ' + url);
};

const scores = { tokens30d: 10, cost30d: 1.5 };
const call = (method, body, headers = {}) =>
  handler.fetch(new Request('https://lb.test/api/leaderboard', { method, headers, body: body && JSON.stringify(body) }));

test('nickname entries are owned by the key that created them', async () => {
  const key = 'a'.repeat(64);
  assert.strictEqual((await call('POST', { ...scores, nickname: 'Ada', key })).status, 200);
  assert.strictEqual((await call('POST', { ...scores, nickname: 'ada', key: 'b'.repeat(64) })).status, 403);
  assert.strictEqual((await call('DELETE', { nickname: 'ada', key: 'b'.repeat(64) })).status, 403);

  const { entries } = await (await call('GET')).json();
  assert.strictEqual(entries.length, 1);
  assert.strictEqual(entries[0].name, 'Ada');
  assert.strictEqual(entries[0].verified, false);
  assert.ok(!('keyHash' in entries[0]), 'key hash must not be published');

  assert.strictEqual((await call('DELETE', { nickname: 'Ada', key })).status, 200);
  assert.strictEqual((await (await call('GET')).json()).entries.length, 0);
});

test('GitHub entries use the account GitHub confirms', async () => {
  const res = await call('POST', scores, { authorization: 'Bearer good' });
  const { entry } = await res.json();
  assert.deepStrictEqual([entry.id, entry.name, entry.verified], ['gh:42', 'octocat', true]);
  assert.strictEqual((await call('POST', scores, { authorization: 'Bearer stolen' })).status, 401);
});

test('rejects bad names and impossible scores', async () => {
  const key = 'c'.repeat(64);
  assert.strictEqual((await call('POST', { ...scores, nickname: '<script>', key })).status, 400);
  assert.strictEqual((await call('POST', { ...scores, tokens30d: 1.5, nickname: 'Bob', key })).status, 400);
  assert.strictEqual((await call('POST', { ...scores, cost30d: -1, nickname: 'Bob', key })).status, 400);
  assert.strictEqual((await call('POST', { ...scores, tokens30d: '20', nickname: 'Bob', key })).status, 400);
});
