const test = require('node:test');
const assert = require('node:assert');
const { buildReport, lastDays, scoresFrom, sessionFile, parseCsv, teamBoardFromCsv, periodFromFileName, fmt, projectShort, promptTurns } = require('./report');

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
    { emails: ['ada@example.com'], former: false, tokens: 5000000, cost: 29.4, spend: 1.25, byProduct: { 'Claude Code': 4000000, Chat: 1000000 } },
    { emails: ['bob@example.com'], former: false, tokens: 100, cost: 0, spend: 0, byProduct: { Cowork: 100 } },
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
  assert.deepStrictEqual(ada, { emails: ['ada@example.com'], former: false, tokens: 5000000, cost: 37.2, spend: 2.5, byProduct: { 'Claude Code': 5000000 } });
});

test('takes the timeframe from the export file name when it has one', () => {
  assert.deepStrictEqual(periodFromFileName('spend-report-4d2f-2026-09-12-to-2026-12-10.csv'), { from: '2026-09-12', to: '2026-12-10' });
  assert.strictEqual(periodFromFileName('spend_current.csv'), null);
  assert.strictEqual(periodFromFileName('report-2026-12-10-to-2026-09-12.csv'), null); // backwards
});

// Made-up transcripts. Times are local, so dates do not depend on the time zone the tests run in.
const at = s => new Date(2026, 11, 1, 12, 0, s).toISOString();
let nextId = 0;
// Entries for turns given as [prompt, [usage of each response]], starting `start` seconds after noon on Dec 1.
function turnEntries(turns, model = 'claude-opus-5-5', start = 0) {
  const entries = [];
  let s = start;
  for (const [text, usages] of turns) {
    entries.push({ type: 'user', timestamp: at(s++), message: { role: 'user', content: text } });
    for (const usage of usages) {
      const id = 'm' + ++nextId;
      entries.push({ type: 'assistant', timestamp: at(s++), requestId: 'r' + id, message: { id, model, usage, content: [] } });
    }
  }
  return entries;
}
const file = (sessionId, entries, project = '-Users-ada-Desktop-Projects-my-app') =>
  ({ project, sessionId, isSubagent: false, path: sessionId + '.jsonl', read: async () => entries });
const insight = (report, id) => report.insights.find(i => i.id === id);
// Opus 5.5 per response: a 10K cache write is $0.05, a 50K cache read $0.01 and 50K uncached input $0.20.
const write10k = { cache_creation_input_tokens: 10_000 };
const read50k = { cache_read_input_tokens: 50_000 };
const input50k = { input_tokens: 50_000 };

test('formats token counts up to billions and shortens project folder names', () => {
  assert.deepStrictEqual([2_345_600_000, 1_500_000, 12_345, 1_234, 12, null, NaN].map(fmt), ['2.3B', '1.5M', '12K', '1.2K', '12', '0', '0']);
  for (const folder of ['-Users-ada-Desktop-Projects-my-app', '-home-ada-code-my-app', 'C--Users-ada-source-repos-my-app']) {
    assert.strictEqual(projectShort(folder), 'my-app');
  }
});

test('groups responses under the prompt they answer, dated by the prompt, with its most-used model', () => {
  const q = (userPrompt, model, tokens, cost, time) =>
    ({ userPrompt, userTimestamp: userPrompt ? time : null, assistantTimestamp: time, model, inputTokens: tokens, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, totalTokens: tokens, cost });
  const turns = promptTurns([
    q(null, 'claude-opus-5-5', 5, 1, '2026-12-01T09:59:00'), // before the first prompt: a turn of its own
    q('fix the test', 'claude-haiku-5-5', 10, 1, '2026-12-01T10:00:00'),
    q(null, 'claude-opus-5-5', 10, 2, '2026-12-01T10:01:00'),
    q(null, 'claude-opus-5-5', 10, 3, '2026-12-01T10:02:00'),
    q('ship it', 'claude-opus-5-5', 1, null, '2026-12-03T10:00:00'),
  ]);
  assert.deepStrictEqual(turns.map(t => [t.prompt, t.date, t.model, t.inputTokens, t.totalTokens, t.cost, t.continuations]), [
    [null, '2026-12-01', 'claude-opus-5-5', 5, 5, 1, 0],
    ['fix the test', '2026-12-01', 'claude-opus-5-5', 30, 30, 6, 2],
    ['ship it', '2026-12-03', 'claude-opus-5-5', 1, 1, 0, 0],
  ]);
});

test('names a conversation and its prompts by the main thread model, not a busier subagent', async () => {
  const main = turnEntries([['find the bug', [read50k, read50k]]]);
  const agent = turnEntries([['look around', [read50k, read50k, read50k]]], 'claude-haiku-4-5', 10).filter(e => e.type === 'assistant');
  const report = await buildReport([file('s1', main), { ...file('s1', agent), isSubagent: true, path: 's1/subagents/agent-a.jsonl' }]);
  assert.strictEqual(report.sessions[0].model, 'claude-opus-5-5');
  assert.strictEqual(report.topPrompts[0].model, 'claude-opus-5-5');
});

test('counts compaction calls, which Claude Code logs only in calls.jsonl.record', async () => {
  assert.deepStrictEqual(sessionFile(['-Users-me-app', 's1', 'subagents', 'model-calls', 'calls.jsonl.record']),
    { project: '-Users-me-app', sessionId: 's1', isSubagent: true });
  assert.strictEqual(sessionFile(['-Users-me-app', 's1.jsonl.record']), null);
  const call = (s, attachment) => ({ type: 'attachment', timestamp: at(s), attachment: { type: 'model_call', source: 'compact', ...attachment } });
  const record = [
    call(5, { sent: { model: 'claude-opus-5-5' } }),
    call(6, { came: { requestId: 'req-c1', usage: { cache_read_input_tokens: 900_000, output_tokens: 5_000 } } }), // $0.18 + $0.10
  ];
  const report = await buildReport([file('s1', turnEntries([['fix it', [write10k]]])),
    { ...file('s1', record), isSubagent: true, path: 's1/subagents/model-calls/calls.jsonl.record' }]);
  assert.strictEqual(report.totals.totalQueries, 2);
  assert.ok(Math.abs(report.totals.totalCost - 0.33) < 1e-9, String(report.totals.totalCost));
});

test('in the last 30 days, a conversation begun earlier is not taken to start with the context it has by then', async () => {
  const day = 24 * 60 * 60;
  const files = [1, 2, 3, 4, 5].map(n => file('s' + n, [
    ...turnEntries([['start ' + n, [{ cache_read_input_tokens: 20_000 }]]], 'claude-opus-5-5', -30 * day),
    ...turnEntries([['go on ' + n, [{ cache_read_input_tokens: 300_000 }]]], 'claude-opus-5-5', 5 * day),
  ]));
  const report = await buildReport(files);
  assert.strictEqual(insight(report, 'heavy-context'), undefined);
  assert.strictEqual(insight(lastDays(report, 30, Date.parse(at(10 * day))), 'heavy-context'), undefined);
});

test('keeps responses before the first prompt in the turns, but not in top prompts', async () => {
  // A transcript that starts with responses, such as one that continues earlier work
  const report = await buildReport([file('s1', turnEntries([['earlier', [write10k, write10k]], ['fix it', [write10k]]]).slice(1))]);
  const turns = promptTurns(report.sessions[0].queries);
  assert.deepStrictEqual(turns.map(t => [t.prompt, t.continuations]), [[null, 1], ['fix it', 0]]);
  assert.strictEqual(turns.reduce((sum, t) => sum + t.totalTokens, 0), report.sessions[0].totalTokens);
  assert.deepStrictEqual(report.topPrompts.map(p => p.prompt), ['fix it']);
});

test('ranks top prompts by cost and dates each by its own prompt', async () => {
  const twoDays = 2 * 24 * 60 * 60;
  const report = await buildReport([file('s1', [
    ...turnEntries([['read everything', [{ cache_read_input_tokens: 1_000_000 }]]]), // 1M tokens, $0.20
    ...turnEntries([['write the code', [{ output_tokens: 100_000 }]]], 'claude-sonnet-5-5', twoDays), // 100K tokens, $1
  ])]);
  assert.deepStrictEqual(report.topPrompts.map(p => [p.prompt, p.date, p.model]), [
    ['write the code', '2026-12-03', 'claude-sonnet-5-5'],
    ['read everything', '2026-12-01', 'claude-opus-5-5'],
  ]);
});

test('context growth compares what your prompts cost, not tokens re-read from cache', async () => {
  // 10 prompts with 6 responses each; the last 5 prompts re-read 5x the tokens
  const turns = later => [...Array(10)].map((_, i) => ['step ' + i, Array(6).fill(i < 5 ? write10k : later)]);
  const cached = await buildReport([file('s1', turnEntries(turns(read50k)))]);
  assert.strictEqual(insight(cached, 'context-growth'), undefined); // 5x the tokens, but a fifth of the cost

  const pricier = await buildReport([file('s2', turnEntries(turns(input50k)))]);
  assert.match(insight(pricier, 'context-growth').description, /cost 4\.0x more .* Your fastest-growing conversation/);
});

test('suggests /clear after a number of prompts, not API responses', async () => {
  const turns = [...Array(10)].map((_, i) => ['step ' + i, Array(6).fill(i < 5 ? write10k : input50k)]);
  const report = await buildReport(['s1', 's2', 's3'].map(id => file(id, turnEntries(turns))));
  assert.strictEqual(insight(report, 'smart-clear').title, 'Use /clear after ~5 turns to save tokens');
});

test('cost per message in long and short conversations is compared by cost', async () => {
  const sessions = later => [
    ...[...Array(8)].map((_, i) => file('short' + i, turnEntries([['quick fix', Array(5).fill(write10k)]]))),
    ...[...Array(2)].map((_, i) => file('long' + i, turnEntries([['long task', Array(81).fill(later)]]))),
  ];
  // Long conversations re-read 5x the tokens per message, but cache reads cost a fifth as much
  assert.strictEqual(insight(await buildReport(sessions(read50k)), 'conversation-efficiency'), undefined);
  assert.match(insight(await buildReport(sessions(input50k)), 'conversation-efficiency').description, /~\$0\.050\. .* ~\$0\.200\./);
});

test('short prompts count as vague only when 3 or more responses followed', async () => {
  const report = await buildReport([file('s1', turnEntries([
    ['Plan the change to the login page', [{ output_tokens: 1000 }]],
    ['yes', [{ cache_read_input_tokens: 200_000 }]], // one response re-reading the conversation
    ['go on', Array(3).fill(read50k)],
  ]))]);
  assert.match(insight(report, 'vague-prompts').description, /^1 times a short message like "go on" was followed/);
});

test('names the most expensive top model among simple conversations, and the project by its short name', async () => {
  const simple = (id, model, project) => file(id, turnEntries([['what does this do', [{ output_tokens: 1000 }]]], model), project);
  const report = await buildReport([
    simple('a', 'claude-opus-5-5'), simple('b', 'claude-fable-5-2'), simple('c', 'claude-opus-5-5'),
    simple('d', 'claude-sonnet-5-5'), simple('e', 'claude-sonnet-5-5', '-home-ada-code-other-app'),
  ]);
  const mismatch = insight(report, 'model-mismatch');
  assert.strictEqual(mismatch.title, '3 simple conversations used Fable or Opus unnecessarily');
  assert.match(mismatch.description, /Fable is one of the most capable models/);
  assert.strictEqual(insight(report, 'project-dominance').title, '80% of your tokens went to one project: my-app');
});

test('warns about unreadable transcripts and about cost Claude Code tracked beyond the transcripts', async () => {
  const entries = [
    ...turnEntries([['fix the bug', [{ input_tokens: 250_000 }]]]), // $1
    // Two runs of Claude Code: the largest running total ($1.50) counts, not the sum of each run's last one
    { type: 'cost-state', sessionId: 's1', startTime: 'run1', totalCostUSD: 0.5 },
    { type: 'cost-state', sessionId: 's1', startTime: 'run1', totalCostUSD: 1.5 },
    { type: 'cost-state', sessionId: 's1', startTime: 'run2', totalCostUSD: 1.2 },
  ];
  const unreadable = { ...file('s2', []), read: async () => { throw new Error('The file changed after it was picked'); } };
  const report = await buildReport([file('s1', entries), unreadable]);
  assert.deepStrictEqual(report.warnings.map(w => w.type), ['untracked-cost', 'unreadable']);
  assert.match(report.warnings[0].message, /recorded \$0\.50 more than the transcripts show, across 1 conversation\. /);
  assert.match(report.warnings[1].message, /^Could not read 1 transcript file\. /);
  assert.deepStrictEqual(lastDays(report, 30, Date.parse(at(0))).warnings, report.warnings);
});

test('a conversation continued in a new session counts its shared run once against the transcripts', async () => {
  const first = turnEntries([['fix the bug', [{ input_tokens: 250_000 }]]]); // $1
  const a = [...first, { type: 'cost-state', sessionId: 'a', startTime: 'run1', totalCostUSD: 1 }];
  // The new session repeats the old lines and goes on with the same run, so its total includes the first $1
  const b = [...first, ...turnEntries([['and the docs', [{ input_tokens: 125_000 }]]], 'claude-opus-5-5', 10),
    { type: 'cost-state', sessionId: 'b', startTime: 'run1', totalCostUSD: 1.5 }];
  const report = await buildReport([file('a', a), file('b', b)]);
  assert.strictEqual(report.totals.totalCost, 1.5);
  assert.deepStrictEqual(report.warnings, []);
});
