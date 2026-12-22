const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { priceUsage, extractSessionData, parseAllSessions } = require('./parser');

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test('prices 5-minute and 1-hour cache writes at their own rates', () => {
  // Opus 5.5: $4 in, $20 out, $0.20 cache read; writes 1.25x / 2x input
  const usage = {
    input_tokens: 1e6, output_tokens: 1e6, cache_read_input_tokens: 1e6, cache_creation_input_tokens: 2e6,
    cache_creation: { ephemeral_5m_input_tokens: 1e6, ephemeral_1h_input_tokens: 1e6 },
  };
  const { cost, uncachedCost } = priceUsage('claude-opus-5-5', usage);
  near(cost, 4 + 20 + 0.20 + 5 + 8);
  near(uncachedCost, 4 * 4 + 20);
});

test('matches models by exact ID, with or without date suffix', () => {
  const usage = { input_tokens: 1e6 };
  near(priceUsage('claude-opus-5', usage).cost, 5); // not Opus 5.5
  near(priceUsage('claude-opus-5-6[1m]', { ...usage, output_tokens: 1e6, cache_read_input_tokens: 1e6 }).cost, 4 + 20 + 0.20);
  near(priceUsage('claude-sonnet-5-6', { ...usage, output_tokens: 1e6, cache_read_input_tokens: 1e6 }).cost, 2 + 10 + 0.10);
  near(priceUsage('claude-opus-4-1-20250805', usage).cost, 15);
  near(priceUsage('claude-opus-4-20250514', usage).cost, 15);
  near(priceUsage('claude-sonnet-4-5-20250929', usage).cost, 3);
  near(priceUsage('claude-3-5-haiku-20241022', usage).cost, 0.8);
  near(priceUsage('us.anthropic.claude-opus-4-6-v1', usage).cost, 5); // Bedrock IDs end in a version
  near(priceUsage('anthropic.claude-sonnet-4-5-20250929-v1:0', usage).cost, 3);
  assert.strictEqual(priceUsage('claude-opus-9', usage), null);
});

test('applies long-prompt, fast mode, US inference, and web search pricing', () => {
  near(priceUsage('claude-haiku-5-5', { input_tokens: 100_001 }).cost, 100_001 * 0.50 / 1e6);
  near(priceUsage('claude-opus-5-5', { output_tokens: 1e6, cache_read_input_tokens: 1e6, speed: 'fast' }).cost, 40 + 0.40);
  near(priceUsage('claude-opus-5-6', { output_tokens: 1e6, cache_read_input_tokens: 1e6, speed: 'fast' }).cost, 40 + 0.40);
  near(priceUsage('claude-opus-5-5', { input_tokens: 1e6, inference_geo: 'us' }).cost, 4.4);
  near(priceUsage('claude-opus-5-5', { server_tool_use: { web_search_requests: 3 } }).cost, 0.03);
});

test('counts each API response once and keeps tools from every content block', () => {
  const usage = { input_tokens: 10, output_tokens: 5 };
  const block = (type, extra) => ({
    type: 'assistant', requestId: 'r1', timestamp: '2026-01-01T00:00:00Z',
    message: { id: 'm1', model: 'claude-opus-5-5', usage, content: [{ type, ...extra }] },
  });
  const entries = [
    { type: 'user', message: { role: 'user', content: 'yes' } },
    block('text', { text: 'ok' }),
    block('tool_use', { name: 'Read' }),
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result' }] } },
    { type: 'assistant', requestId: 'r2', message: { id: 'm2', model: 'claude-opus-5-5', usage, content: [] } },
    { type: 'user', message: { role: 'user', content: 'yes' } },
    { type: 'assistant', requestId: 'r3', message: { id: 'm3', model: 'claude-opus-5-5', usage, content: [] } },
  ];
  const seen = new Set();
  const queries = extractSessionData(entries, { seen });
  assert.strictEqual(queries.length, 3);
  assert.deepStrictEqual(queries[0].tools, ['Read']);
  // The second "yes" is its own turn, not merged into the first
  assert.deepStrictEqual(queries.map(q => q.userPrompt), ['yes', null, 'yes']);
  // Same responses in another file (a resumed session) are not counted again
  assert.strictEqual(extractSessionData(entries, { seen }).length, 0);
});

test('counts a prompt typed while Claude works, and skips compaction summaries and task notifications', () => {
  let n = 0;
  const reply = () => ({ type: 'assistant', requestId: 'r' + ++n, message: { id: 'm' + n, model: 'claude-opus-5-5', usage: { output_tokens: 1 }, content: [] } });
  const entries = [
    { type: 'user', message: { role: 'user', content: 'fix the failing test' } },
    reply(),
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result' }] } },
    { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'human' }, prompt: 'also update the changelog' } },
    reply(),
    { type: 'attachment', attachment: { type: 'queued_command', origin: { kind: 'task-notification' }, prompt: 'a background task finished' } },
    reply(),
    { type: 'user', isCompactSummary: true, message: { role: 'user', content: 'This session is being continued from a previous conversation.' } },
    reply(),
    { type: 'user', origin: { kind: 'task-notification' }, message: { role: 'user', content: '<task-notification>a background task finished</task-notification>' } },
    reply(),
  ];
  assert.deepStrictEqual(extractSessionData(entries).map(q => q.userPrompt), ['fix the failing test', 'also update the changelog', null, null, null]);
});

test('shows a "!" shell command and a slash command as typed, not their output or tags', () => {
  let n = 0;
  const reply = () => ({ type: 'assistant', requestId: 'r' + ++n, message: { id: 'm' + n, model: 'claude-opus-5-5', usage: { output_tokens: 1 }, content: [] } });
  const user = content => ({ type: 'user', message: { role: 'user', content } });
  const entries = [
    user('<bash-input>npm test</bash-input>'),
    user('<bash-stdout>1 failing</bash-stdout><bash-stderr></bash-stderr>'),
    reply(),
    user('<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>the parser</command-args>'),
    reply(),
  ];
  assert.deepStrictEqual(extractSessionData(entries).map(q => q.userPrompt), ['!npm test', '/review the parser']);
});

test('counts advisor calls, which the top-level usage leaves out, at the advisor model prices', () => {
  // Shaped like the advisor tool docs: the top-level usage covers only the executor's own iterations
  const usage = {
    input_tokens: 1760, cache_read_input_tokens: 412, output_tokens: 531,
    iterations: [
      { type: 'message', input_tokens: 412, output_tokens: 89 },
      { type: 'advisor_message', model: 'claude-opus-5-5', input_tokens: 823, output_tokens: 1612 },
      { type: 'message', input_tokens: 1348, cache_read_input_tokens: 412, output_tokens: 442 },
    ],
  };
  const queries = extractSessionData([{ type: 'assistant', requestId: 'r1', message: { id: 'm1', model: 'claude-sonnet-5-5', usage, content: [] } }]);
  assert.deepStrictEqual(queries.map(q => [q.model, q.totalTokens]), [['claude-sonnet-5-5', 2703], ['claude-opus-5-5', 2435]]);
  near(queries[1].cost, (823 * 4 + 1612 * 20) / 1e6); // Opus 5.5: $4 in, $20 out
});

test('reads a line holding U+2028 or U+2029 as one line, with Windows line endings too', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-spend-test-'));
  const project = path.join(dir, 'projects', '-Users-ada-app');
  fs.mkdirSync(project, { recursive: true });
  const lines = [
    { type: 'user', message: { role: 'user', content: 'line one\u2028line two' } },
    { type: 'assistant', requestId: 'r1', message: { id: 'm1', model: 'claude-opus-5-5', usage: { output_tokens: 1000 }, content: [{ type: 'text', text: 'a\u2029b' }] } },
  ];
  fs.writeFileSync(path.join(project, 's1.jsonl'), lines.map(l => JSON.stringify(l)).join('\r\n') + '\r\n'); // JSON leaves both raw
  process.env.CLAUDE_CONFIG_DIR = dir;
  try {
    const report = await parseAllSessions();
    assert.strictEqual(report.totals.totalQueries, 1);
    assert.strictEqual(report.topPrompts[0].prompt, 'line one\u2028line two');
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
