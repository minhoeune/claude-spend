const test = require('node:test');
const assert = require('node:assert');
const { scoresFrom, sessionFile } = require('./report');

test('leaderboard scores count only the last 30 days, with cost rounded to cents', () => {
  const at = Date.parse('2026-12-10T00:00:00Z');
  const data = {
    sessions: [{
      queries: [
        { assistantTimestamp: '2026-12-01T00:00:00Z', totalTokens: 100, cost: 1.004 },
        { assistantTimestamp: '2026-10-01T00:00:00Z', totalTokens: 900, cost: 9 },
      ],
    }],
  };
  assert.deepStrictEqual(scoresFrom(data, at), { tokens30d: 100, cost30d: 1 });
});

test('maps transcript paths below the projects folder to their session', () => {
  assert.deepStrictEqual(sessionFile(['-Users-me-app', 's1.jsonl']), { project: '-Users-me-app', sessionId: 's1', isSubagent: false });
  assert.deepStrictEqual(sessionFile(['-Users-me-app', 's1', 'subagents', 'agent-a.jsonl']), { project: '-Users-me-app', sessionId: 's1', isSubagent: true });
  assert.strictEqual(sessionFile(['stray.jsonl']), null); // not inside a project folder
  assert.strictEqual(sessionFile(['-Users-me-app', 's1', 'notes.txt']), null);
});
