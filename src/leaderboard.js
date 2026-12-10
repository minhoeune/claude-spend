// Leaderboard client. Talks to the hosted API in api/leaderboard.mjs.
// Nothing is sent until the user signs in on the website, which joins them. After that, only a name and the
// two numbers from scoresFrom() leave the machine.
// Scores cover the last 30 days only: Claude Code deletes transcripts after 30 days by default (cleanupPeriodDays),
// so an all-time total would mostly match it and would favor people who raised that setting.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

// The hosted leaderboard (README > Leaderboard). Point this at your own deployment if you host one.
const LEADERBOARD_URL = process.env.CLAUDE_SPEND_LEADERBOARD_URL || 'https://constellation-claude-spend.vercel.app';
const CREDS_PATH = path.join(os.homedir(), '.claude-spend', 'leaderboard.json');
const DAY_MS = 24 * 60 * 60 * 1000;

function readCreds() {
  try {
    return JSON.parse(fs.readFileSync(CREDS_PATH, 'utf8'));
  } catch {
    return null;
  }
}

function writeCreds(creds) {
  fs.mkdirSync(path.dirname(CREDS_PATH), { recursive: true, mode: 0o700 });
  fs.writeFileSync(CREDS_PATH, JSON.stringify(creds), { mode: 0o600 });
}

function clearCreds() {
  fs.rmSync(CREDS_PATH, { force: true });
}

function scoresFrom(data, now = Date.now()) {
  let tokens30d = 0, cost30d = 0;
  for (const s of data.sessions) {
    for (const q of s.queries) {
      if (Date.parse(q.assistantTimestamp) >= now - 30 * DAY_MS) {
        tokens30d += q.totalTokens;
        cost30d += q.cost || 0;
      }
    }
  }
  return { tokens30d, cost30d: Math.round(cost30d * 100) / 100 };
}

async function hosted(method, body, creds) {
  const headers = { 'content-type': 'application/json' };
  if (creds?.githubToken) headers.authorization = 'Bearer ' + creds.githubToken;
  const res = await fetch(LEADERBOARD_URL + '/api/leaderboard', { method, headers, body: body && JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || 'The leaderboard server returned ' + res.status);
  return json;
}

const identity = creds => ({ nickname: creds.nickname, key: creds.key });

async function submit(data, creds) {
  const { entry } = await hosted('POST', { ...scoresFrom(data), ...identity(creds) }, creds);
  return entry;
}

// Joins with the identity the user signed in with on the website: a GitHub token (from its device-flow
// sign-in, relayed by the hosted /api/auth) or a nickname. A nickname is owned by a random key saved in
// CREDS_PATH, so signing in again with the same nickname on this computer reuses it. Switching to a
// different identity removes the old entry, so one person has one entry.
async function join(data, { githubToken, nickname }) {
  if (!githubToken && !nickname) throw new Error('Sign in with GitHub or a nickname to join.');
  const saved = readCreds();
  const sameNickname = nickname && saved?.nickname?.toLowerCase() === nickname.toLowerCase();
  const creds = githubToken ? { githubToken }
    : { nickname, key: sameNickname ? saved.key : crypto.randomBytes(32).toString('hex') };
  const entry = await submit(data, creds);
  writeCreds({ ...creds, id: entry.id, name: entry.name });
  if (saved && saved.id !== entry.id) await hosted('DELETE', identity(saved), saved).catch(() => {});
}

async function leave() {
  const creds = readCreds();
  if (creds) await hosted('DELETE', identity(creds), creds);
  clearCreds();
}

// Re-sends the user's totals (so the board stays current), then returns the board.
async function board(data) {
  if (!LEADERBOARD_URL) return { configured: false };
  const creds = readCreds();
  let submitError = null;
  if (creds) {
    try {
      await submit(data, creds);
    } catch (err) {
      submitError = err.message;
    }
  }
  const { entries } = await hosted('GET');
  return {
    configured: true,
    siteUrl: LEADERBOARD_URL,
    me: creds ? { id: creds.id, name: creds.name } : null,
    entries,
    submitError,
  };
}

module.exports = { board, join, leave, scoresFrom };
