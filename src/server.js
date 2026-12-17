const express = require('express');
const crypto = require('crypto');
const path = require('path');

function createServer() {
  const app = express();

  // Cache the parse (reparse on demand via refresh endpoint). The promise is cached, so reloads during a slow
  // first parse wait for it instead of starting more; a failed parse is forgotten so the next request retries.
  let cachedData = null;
  function getData() {
    if (!cachedData) {
      cachedData = require('./parser').parseAllSessions().catch(err => { cachedData = null; throw err; });
    }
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

  // Only the dashboard the CLI opened may call the API. The Host check blocks DNS rebinding, and the token in the
  // URL it opens (?t=) keeps out other accounts on this computer and other websites, which can reach 127.0.0.1 too.
  const token = crypto.randomBytes(16).toString('hex');
  app.locals.token = token;
  app.use('/api', (req, res, next) => {
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host || '') || req.query.t !== token) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    res.set('Cache-Control', 'no-store'); // the data holds every prompt: keep it out of the browser's disk cache
    next();
  });

  app.get('/api/data', route(() => getData()));

  app.get('/api/refresh', route(async () => {
    delete require.cache[require.resolve('./parser')];
    cachedData = null;
    const data = await getData();
    return { ok: true, sessions: data.sessions.length };
  }));

  // Serve static dashboard. It loads report.js too, which it only uses when published as an artifact.
  app.use(express.static(path.join(__dirname, 'public')));
  app.get('/report.js', (req, res) => res.sendFile(path.join(__dirname, 'report.js')));

  return app;
}

module.exports = { createServer };
