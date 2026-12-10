// GitHub sign-in, as a Vercel Function at POST /api/auth. Used by the website and by the local dashboard.
// It uses the OAuth app's device flow, which needs only the public client ID (no client secret): the user
// enters a short code at github.com/login/device. GitHub's device endpoints don't accept requests from web
// pages (no CORS), so this function relays them. The token requests no scopes, so it can only read the
// user's public profile. Nothing is stored here.
//   POST {}             -> { deviceCode, userCode, interval }
//   POST { deviceCode } -> { token } | { pending: true, interval }
const fail = (status, error) => Response.json({ error }, { status });

async function githubPost(path, params) {
  const res = await fetch('https://github.com/login' + path, {
    method: 'POST',
    headers: { accept: 'application/json' },
    body: new URLSearchParams(params),
  });
  return res.json();
}

export default {
  async fetch(request) {
    const clientId = process.env.GITHUB_CLIENT_ID;
    if (!clientId) return fail(503, 'GitHub sign-in is not set up on this site yet.');
    if (request.method !== 'POST') return fail(405, 'Method not allowed.');
    const { deviceCode } = await request.json().catch(() => ({}));

    try {
      if (deviceCode === undefined) {
        const r = await githubPost('/device/code', { client_id: clientId, scope: '' });
        if (!r.device_code) return fail(502, r.error_description || 'GitHub did not start the sign-in.');
        return Response.json({ deviceCode: r.device_code, userCode: r.user_code, interval: r.interval });
      }
      if (typeof deviceCode !== 'string' || deviceCode.length > 100) return fail(400, 'Invalid sign-in code.');

      const r = await githubPost('/oauth/access_token', {
        client_id: clientId,
        device_code: deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      });
      if (r.access_token) return Response.json({ token: r.access_token });
      if (r.error === 'authorization_pending' || r.error === 'slow_down') return Response.json({ pending: true, interval: r.interval });
      return fail(400, r.error_description || 'GitHub sign-in failed.');
    } catch (err) {
      console.error(err);
      return fail(502, 'Could not reach GitHub. Please try again.');
    }
  },
};
