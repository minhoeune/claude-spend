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

// GitHub device flow: the user enters a code at github.com/login/device. The token has no scopes,
// so it can only read the public profile, which is all the server needs to confirm the login.
let pendingDevice = null;

async function githubPost(url, params) {
  const res = await fetch(url, { method: 'POST', headers: { accept: 'application/json' }, body: new URLSearchParams(params) });
  return res.json();
}

async function startGithub() {
  const { githubClientId } = await hosted('GET');
  if (!githubClientId) throw new Error('GitHub sign-in is not set up on this leaderboard. Join with a nickname instead.');
  const r = await githubPost('https://github.com/login/device/code', { client_id: githubClientId, scope: '' });
  if (!r.device_code) throw new Error(r.error_description || 'GitHub did not start the sign-in.');
  pendingDevice = { clientId: githubClientId, deviceCode: r.device_code };
  return { userCode: r.user_code, verificationUri: r.verification_uri, interval: r.interval };
}

async function pollGithub(data) {
  if (!pendingDevice) throw new Error('No GitHub sign-in is in progress.');
  const r = await githubPost('https://github.com/login/oauth/access_token', {
    client_id: pendingDevice.clientId,
    device_code: pendingDevice.deviceCode,
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
  });
  if (r.error === 'authorization_pending' || r.error === 'slow_down') return { pending: true, interval: r.interval };
  pendingDevice = null;
  if (!r.access_token) throw new Error(r.error_description || 'GitHub sign-in failed.');
  const creds = { githubToken: r.access_token };
  const entry = await submit(data, creds);
  writeCreds({ ...creds, id: entry.id, name: entry.name });
  return { done: true };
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

module.exports = { board, joinWithNickname, startGithub, pollGithub, leave, scoresFrom };
