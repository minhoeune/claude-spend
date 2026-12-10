// Leaderboard API for claude-spend, deployed as a Vercel Function.
// Storage: one Upstash Redis hash. Field = user id, value = the entry as JSON.
// ponytail: GET returns every entry and has no rate limit; paginate and add a limiter if the board grows large or gets spammed.
import { createHash } from 'node:crypto';

const HASH_KEY = 'claude-spend:leaderboard';
const MAX_TOKENS = 1e13;
const MAX_COST = 1e8;

async function redis(...command) {
  // The Vercel Upstash integration sets KV_REST_API_*; an Upstash database created directly uses UPSTASH_REDIS_REST_*.
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  const res = await fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify(command),
  });
  const json = await res.json();
  if (!res.ok || json.error) throw new Error(json.error || `Redis returned ${res.status}`);
  return json.result;
}

const sha256 = s => createHash('sha256').update(s).digest('hex');
const fail = (status, error) => Response.json({ error }, { status });

// GitHub: the server checks the token with GitHub and keys the entry by account id, so nobody can post as someone else.
// Nickname: whoever claims a name first holds its key, and only that key can update or delete it.
async function identify(request, body) {
  const auth = request.headers.get('authorization');
  if (auth) {
    const res = await fetch('https://api.github.com/user', {
      headers: { authorization: auth, accept: 'application/vnd.github+json', 'user-agent': 'claude-spend-leaderboard' },
    });
    if (!res.ok) return { status: 401, error: 'GitHub sign-in is no longer valid. Leave the leaderboard and join again.' };
    const user = await res.json();
    return { id: `gh:${user.id}`, name: user.login, verified: true };
  }
  if (typeof body.nickname !== 'string' || !/^[A-Za-z0-9_-]{2,24}$/.test(body.nickname)) {
    return { status: 400, error: 'Nickname must be 2 to 24 letters, numbers, - or _.' };
  }
  if (typeof body.key !== 'string' || body.key.length < 32 || body.key.length > 128) {
    return { status: 400, error: 'Missing nickname key.' };
  }
  return { id: `nick:${body.nickname.toLowerCase()}`, name: body.nickname, verified: false, keyHash: sha256(body.key) };
}

// Totals are computed on the user's machine, so this only rejects values that cannot be real.
function readScores(body) {
  const { tokens30d, cost30d } = body;
  const valid = Number.isInteger(tokens30d) && tokens30d >= 0 && tokens30d <= MAX_TOKENS
    && Number.isFinite(cost30d) && cost30d >= 0 && cost30d <= MAX_COST;
  return valid ? { tokens30d, cost30d } : null;
}

export default {
  async fetch(request) {
    try {
      if (request.method === 'GET') {
        const flat = (await redis('HGETALL', HASH_KEY)) || [];
        const entries = [];
        for (let i = 1; i < flat.length; i += 2) {
          const { keyHash, ...entry } = JSON.parse(flat[i]);
          entries.push(entry);
        }
        return Response.json({ githubClientId: process.env.GITHUB_CLIENT_ID || null, entries });
      }
      if (request.method !== 'POST' && request.method !== 'DELETE') return fail(405, 'Method not allowed.');

      const body = await request.json().catch(() => ({}));
      const who = await identify(request, body);
      if (who.status) return fail(who.status, who.error);

      const existing = JSON.parse((await redis('HGET', HASH_KEY, who.id)) || 'null');
      if (existing && existing.keyHash !== who.keyHash) return fail(403, 'That nickname is taken.');

      if (request.method === 'DELETE') {
        await redis('HDEL', HASH_KEY, who.id);
        return Response.json({ ok: true });
      }

      const scores = readScores(body);
      if (!scores) return fail(400, 'Scores are not valid.');
      const entry = { id: who.id, name: who.name, verified: who.verified, ...scores, updatedAt: new Date().toISOString() };
      await redis('HSET', HASH_KEY, who.id, JSON.stringify({ ...entry, keyHash: who.keyHash }));
      return Response.json({ entry });
    } catch (err) {
      console.error(err);
      return fail(500, 'The leaderboard is unavailable right now.');
    }
  },
};
