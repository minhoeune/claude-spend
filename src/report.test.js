const test = require('node:test');
const assert = require('node:assert');
const { buildReport, lastDays, scoresFrom, sessionFile, parseCsv, teamBoardFromCsv } = require('./report');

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

test('the last-30-days view keeps only recent responses and recomputes the report from them', async () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  const reply = (id, timestamp, outputTokens) => ({
    type: 'assistant', timestamp, requestId: id,
    message: { id, model: 'claude-opus-5-5', usage: { output_tokens: outputTokens }, content: [] },
  });
  const entries = [
    { type: 'user', timestamp: '2026-10-01T12:00:00Z', message: { role: 'user', content: 'old task' } },
    reply('m1', '2026-10-01T12:00:01Z', 1000),
    { type: 'user', timestamp: '2026-12-09T12:00:00Z', message: { role: 'user', content: 'new task' } },
    reply('m2', '2026-12-09T12:00:01Z', 10),
  ];
  const report = await buildReport([{ project: 'p', sessionId: 's1', isSubagent: false, path: 's1.jsonl', read: async () => entries }]);
  assert.strictEqual(report.totals.totalOutputTokens, 1010);

  const recent = lastDays(report, 30, now);
  assert.strictEqual(recent.totals.totalOutputTokens, 10);
  assert.strictEqual(recent.dailyUsage.length, 1);
  assert.deepStrictEqual(recent.topPrompts.map(p => p.prompt), ['new task']);
  assert.strictEqual(recent.totals.totalTokens, scoresFrom(report, now).tokens30d); // same window as the leaderboard
});

test('reads quoted CSV fields, doubled quotes and any line ending', () => {
  assert.deepStrictEqual(parseCsv('﻿a,"b, c","say ""hi"""\r\n1,2,3\n\n'), [['a', 'b, c', 'say "hi"'], ['1', '2', '3']]);
});

test('sums the admin spend report per person and per product, skipping rows without an email', () => {
  const csv = [
    'Email,Account UUID,Product,Model,Model Family,Request Count,Prompt Tokens,Completion Tokens,Net Spend,Gross Spend',
    'Ada@example.com,u1,Claude Code,claude-opus-5-5,opus,10,"1,000",500,$12.50,$15.00',
    'ada@example.com,u1,Chat,claude-sonnet-5-5,sonnet,4,200,100,1.25,2',
    'bob@example.com,u2,Cowork,claude-opus-5-5,opus,1,50,50,0.5,0.5',
    'Total,,,,,15,1250,650,14.25,17.5',
  ].join('\n');
  const board = teamBoardFromCsv(csv);
  assert.deepStrictEqual(board.products, ['Claude Code', 'Chat', 'Cowork']);
  assert.deepStrictEqual(board.people, [
    { email: 'ada@example.com', tokens: 1800, spend: 13.75, requests: 14, byProduct: { 'Claude Code': 1500, Chat: 300 } },
    { email: 'bob@example.com', tokens: 100, spend: 0.5, requests: 1, byProduct: { Cowork: 100 } },
  ]);
  assert.throws(() => teamBoardFromCsv('name,total\nada,1'), /columns are: name, total/);
});
