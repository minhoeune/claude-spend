const test = require('node:test');
const assert = require('node:assert');
const { scoresFrom } = require('./leaderboard');

test('sends only the last 30 days of tokens and cost', () => {
  const now = Date.parse('2026-12-10T00:00:00Z');
  const data = {
    sessions: [{
      queries: [
        { assistantTimestamp: '2026-12-01T00:00:00Z', totalTokens: 100, cost: 1.004 },
        { assistantTimestamp: '2026-10-01T00:00:00Z', totalTokens: 900, cost: 9 },
      ],
    }],
    totals: { totalTokens: 1000, totalCost: 10.004 },
  };
  assert.deepStrictEqual(scoresFrom(data, now), { tokens30d: 100, cost30d: 1 });
});
