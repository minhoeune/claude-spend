const express = require('express');
const path = require('path');
const leaderboard = require('./leaderboard');

function createServer() {
  const app = express();

  // Cache parsed data (reparse on demand via refresh endpoint)
  let cachedData = null;
  async function getData() {
    if (!cachedData) cachedData = await require('./parser').parseAllSessions();
    return cachedData;
  }

  function friendlyError(err) {
    const msg = err.message || String(err);
    if (err.code === 'ENOENT') return { error: 'Claude Code data directory not found. Have you used Claude Code yet?', code: 'ENOENT' };
    if (err.code === 'EPERM' || err.code === 'EACCES') return { error: 'Permission denied reading Claude Code data. Try running with elevated permissions.', code: err.code };
    return { error: msg };
  }

  const route = handler => async (req, res) => {
    try {
      res.json(await handler(req));
    } catch (err) {
      res.status(500).json(friendlyError(err));
    }
  };

  // Only this machine's dashboard may call the API. The Host check blocks DNS rebinding, and requiring
  // JSON on POST blocks other websites from submitting forms here (for example, joining the leaderboard for you).
  app.use('/api', (req, res, next) => {
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host || '')) return res.status(403).json({ error: 'Forbidden' });
    if (req.method === 'POST' && !req.is('application/json')) return res.status(415).json({ error: 'Expected JSON' });
    next();
  });
  app.use(express.json());

  app.get('/api/data', route(() => getData()));

  app.get('/api/refresh', route(async () => {
    delete require.cache[require.resolve('./parser')];
    cachedData = null;
    const data = await getData();
    return { ok: true, sessions: data.sessions.length };
  }));

  app.get('/api/leaderboard', route(async () => leaderboard.board(await getData())));
  app.post('/api/leaderboard/nickname', route(async req => {
    await leaderboard.joinWithNickname(await getData(), String(req.body.nickname || ''));
    return { ok: true };
  }));
  app.post('/api/leaderboard/github/start', route(() => leaderboard.startGithub()));
  app.post('/api/leaderboard/github/poll', route(async () => leaderboard.pollGithub(await getData())));
  app.post('/api/leaderboard/github/token', route(async req => {
    await leaderboard.joinWithGithubToken(await getData(), String(req.body.token || ''));
    return { ok: true };
  }));
  app.post('/api/leaderboard/leave', route(async () => {
    await leaderboard.leave();
    return { ok: true };
  }));

  // Serve static dashboard
  app.use(express.static(path.join(__dirname, 'public')));

  return app;
}

module.exports = { createServer };
