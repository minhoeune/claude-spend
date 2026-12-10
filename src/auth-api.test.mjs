import test from 'node:test';
import assert from 'node:assert';
import handler from '../api/auth.mjs';

process.env.GITHUB_CLIENT_ID = 'client';
const sent = [];
globalThis.fetch = async (url, options) => {
  const body = Object.fromEntries(new URLSearchParams(options.body));
  sent.push({ url, body });
  if (url === 'https://github.com/login/device/code') return Response.json({ device_code: 'dev', user_code: 'ABCD-1234', interval: 5 });
  if (body.device_code === 'approved') return Response.json({ access_token: 'tok' });
  if (body.device_code === 'waiting') return Response.json({ error: 'authorization_pending' });
  return Response.json({ error: 'expired_token', error_description: 'The code expired.' });
};

const post = body => handler.fetch(new Request('https://site.test/api/auth', { method: 'POST', body: JSON.stringify(body) }));

test('starts device sign-in with the client ID and no scopes', async () => {
  assert.deepStrictEqual(await (await post({})).json(), { deviceCode: 'dev', userCode: 'ABCD-1234', interval: 5 });
  assert.deepStrictEqual(sent.at(-1).body, { client_id: 'client', scope: '' });
});

test('relays pending, approved, and failed sign-ins', async () => {
  assert.deepStrictEqual(await (await post({ deviceCode: 'waiting' })).json(), { pending: true });
  assert.deepStrictEqual(await (await post({ deviceCode: 'approved' })).json(), { token: 'tok' });
  const expired = await post({ deviceCode: 'old' });
  assert.strictEqual(expired.status, 400);
  assert.strictEqual((await expired.json()).error, 'The code expired.');
  assert.strictEqual((await post({ deviceCode: 42 })).status, 400);
  assert.strictEqual((await handler.fetch(new Request('https://site.test/api/auth'))).status, 405);
});
