const test = require('node:test');
const assert = require('node:assert');
const { buildReport, lastDays, scoresFrom, sessionFile, parseCsv, teamBoardFromCsv, periodFromFileName } = require('./report');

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

test('sums the admin spend report per person and product, with an API-equivalent cost per model', () => {
  const csv = [
    'user_email,is_person,is_current_member,product,model,model_family,requests,prompt_tokens,completion_tokens,uncached_input_tokens,cache_read_tokens,cache_write_tokens,web_searches,net_spend_usd',
    // Opus 5.5: $4 input, $20 output, $0.20 cache read, cache writes at 1.25x input, $10 per 1,000 searches
    'Ada@example.com,true,true,Claude Code,claude-opus-5-5,Opus,10,"3,000,000",1000000,1000000,1000000,1000000,10,$0',
    // Haiku 5.5 totals are priced at its standard rate ($0.10), not its long-prompt rate
    'ada@example.com,true,true,Chat,claude-haiku-5-5,Haiku,4,1000000,0,1000000,0,0,0,1.25',
    'bob@example.com,true,true,Cowork,some-new-model,Other,1,50,50,50,0,0,0,0',
    '(org service usage),false,false,Claude Tag,claude-opus-5-5,Opus,3,100,10,100,0,0,0,0',
  ].join('\n');
  const board = teamBoardFromCsv(csv);
  assert.deepStrictEqual(board.products, ['Claude Code', 'Chat', 'Cowork']);
  assert.deepStrictEqual(board.unpricedModels, ['some-new-model']);
  assert.deepStrictEqual(board.people, [
    { emails: ['ada@example.com'], former: false, tokens: 5000000, cost: 29.4, spend: 1.25, requests: 14, byProduct: { 'Claude Code': 4000000, Chat: 1000000 } },
    { emails: ['bob@example.com'], former: false, tokens: 100, cost: 0, spend: 0, requests: 1, byProduct: { Cowork: 100 } },
  ]);
  assert.throws(() => teamBoardFromCsv('name,total\nada,1'), /columns are: name, total/);
});

test('combines the same name on different email domains, and marks former members', () => {
  const csv = [
    'user_email,is_current_member,product,model,prompt_tokens,completion_tokens',
    'sam@example.com,false,Chat,claude-opus-5-5,100,0',
    'sam@example.org,true,Claude Code,claude-opus-5-5,50,0', // still a member on one domain
    'lee@example.org,false,Cowork,claude-opus-5-5,10,0', // a former member on every address
  ].join('\n');
  assert.deepStrictEqual(teamBoardFromCsv(csv).people.map(p => ({ emails: p.emails, former: p.former, tokens: p.tokens })), [
    { emails: ['sam@example.com', 'sam@example.org'], former: false, tokens: 150 },
    { emails: ['lee@example.org'], former: true, tokens: 10 },
  ]);
});

test('reads the claude.ai export: total_ columns and cache writes split by 5-minute and 1-hour rates', () => {
  const csv = [
    'user_email,account_uuid,product,model,total_requests,total_prompt_tokens,total_completion_tokens,total_net_spend_usd,total_gross_spend_usd,user_id,total_uncached_input_tokens,total_cache_read_tokens,total_cache_write_5m_tokens,total_cache_write_1h_tokens,total_web_search_count,slack_channel_id,teams_channel_id,is_current_member',
    // Opus 5.5: $4 input, $0.20 cache read, writes at 1.25x ($5) and 2x ($8) input, $20 output
    'ada@example.com,a1,Claude Code,claude-opus-5-5,3,4000000,1000000,2.5,3,u1,1000000,1000000,1000000,1000000,0,,,true',
  ].join('\n');
  const [ada] = teamBoardFromCsv(csv).people;
  assert.deepStrictEqual({ tokens: ada.tokens, cost: ada.cost, spend: ada.spend, requests: ada.requests }, { tokens: 5000000, cost: 37.2, spend: 2.5, requests: 3 });
});

test('takes the timeframe from the export file name when it has one', () => {
  assert.deepStrictEqual(periodFromFileName('spend-report-4d2f-2026-09-12-to-2026-12-10.csv'), { from: '2026-09-12', to: '2026-12-10' });
  assert.strictEqual(periodFromFileName('spend_current.csv'), null);
  assert.strictEqual(periodFromFileName('report-2026-12-10-to-2026-09-12.csv'), null); // backwards
});
