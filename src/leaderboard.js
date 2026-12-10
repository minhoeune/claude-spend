// Opt-in leaderboard client. Talks to the hosted API in api/leaderboard.mjs.
// Nothing is sent until the user joins. After that, only a name and the two numbers from scoresFrom() leave the machine.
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

async function hosted(method, body, creds, apiPath = '/api/leaderboard') {
  const headers = { 'content-type': 'application/json' };
  if (creds?.githubToken) headers.authorization = 'Bearer ' + creds.githubToken;
  const res = await fetch(LEADERBOARD_URL + apiPath, { method, headers, body: body && JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || 'The leaderboard server returned ' + res.status);
  return json;
}

const identity = creds => ({ nickname: creds.nickname, key: creds.key });

async function submit(data, creds) {
  const { entry } = await hosted('POST', { ...scoresFrom(data), ...identity(creds) }, creds);
  return entry;
}

async function joinWithNickname(data, nickname) {
  const creds = { nickname, key: crypto.randomBytes(32).toString('hex') };
  const entry = await submit(data, creds);
  writeCreds({ ...creds, id: entry.id, name: entry.name });
}

async function leave() {
  const creds = readCreds();
  if (creds) await hosted('DELETE', identity(creds), creds);
  clearCreds();
}

// GitHub device flow, relayed by the hosted /api/auth (shared with the website): the user enters a code at
// github.com/login/device. The token has no scopes, so it can only read the public profile.
let pendingDeviceCode = null;

async function startGithub() {
  const r = await hosted('POST', {}, null, '/api/auth');
  pendingDeviceCode = r.deviceCode;
  return { userCode: r.userCode, interval: r.interval };
}

async function pollGithub(data) {
  if (!pendingDeviceCode) throw new Error('No GitHub sign-in is in progress.');
  let r;
  try {
    r = await hosted('POST', { deviceCode: pendingDeviceCode }, null, '/api/auth');
  } catch (err) {
    pendingDeviceCode = null;
    throw err;
  }
  if (r.pending) return { pending: true, interval: r.interval };
  pendingDeviceCode = null;
  await joinWithGithubToken(data, r.token);
  return { done: true };
}

// Also used when the user signed in on the website, which hands its token to the dashboard.
async function joinWithGithubToken(data, githubToken) {
  const creds = { githubToken };
  const entry = await submit(data, creds);
  writeCreds({ ...creds, id: entry.id, name: entry.name });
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
  const { githubClientId, entries } = await hosted('GET');
  return {
    configured: true,
    githubAvailable: Boolean(githubClientId),
    me: creds ? { id: creds.id, name: creds.name } : null,
    entries,
    submitError,
  };
}

module.exports = { board, joinWithNickname, joinWithGithubToken, startGithub, pollGithub, leave, scoresFrom };
