const test = require('node:test');
const assert = require('node:assert');
const { priceUsage, extractSessionData } = require('./parser');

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
  near(priceUsage('claude-opus-4-1-20250805', usage).cost, 15);
  near(priceUsage('claude-opus-4-20250514', usage).cost, 15);
  near(priceUsage('claude-sonnet-4-5-20250929', usage).cost, 3);
  near(priceUsage('claude-3-5-haiku-20241022', usage).cost, 0.8);
  assert.strictEqual(priceUsage('claude-opus-9', usage), null);
});

test('applies long-prompt, fast mode, US inference, and web search pricing', () => {
  near(priceUsage('claude-haiku-5-5', { input_tokens: 100_001 }).cost, 100_001 * 0.50 / 1e6);
  near(priceUsage('claude-opus-5-5', { output_tokens: 1e6, cache_read_input_tokens: 1e6, speed: 'fast' }).cost, 40 + 0.40);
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
