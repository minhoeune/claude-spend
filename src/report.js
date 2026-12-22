// Usage report logic with no file access, shared by the CLI (src/parser.js reads ~/.claude from disk)
// and the claude.ai artifact (src/public/index.html reads the folder the person picks in the browser).

// Anthropic API prices in $/MTok as [input, output, cache read], from
// https://platform.claude.com/docs/en/about-claude/pricing (checked 2026-12-22).
// These are API-equivalent estimates. Claude Code subscription pricing differs.
// Cache writes cost 1.25x input for the 5-minute TTL and 2x input for the 1-hour TTL.
// Keys match the end of the model ID once the date suffix is removed.
const MODEL_PRICES = {
  'fable-5-2': [8, 40, 0.20], 'mythos-5-2': [8, 40, 0.20],
  'fable-5-1': [10, 50, 0.25], 'mythos-5-1': [10, 50, 0.25],
  'fable-5': [10, 50, 1], 'mythos-5': [10, 50, 1],
  'opus-5-6': [4, 20, 0.20], 'opus-5-5': [4, 20, 0.20],
  'opus-5': [5, 25, 0.50],
  'opus-4-8': [5, 25, 0.50], 'opus-4-7': [5, 25, 0.50], 'opus-4-6': [5, 25, 0.50], 'opus-4-5': [5, 25, 0.50],
  'opus-4-1': [15, 75, 1.50], 'opus-4': [15, 75, 1.50],
  'sonnet-5-6': [2, 10, 0.10], 'sonnet-5-5': [2, 10, 0.10],
  'sonnet-5': [2, 10, 0.20],
  'sonnet-4-6': [3, 15, 0.30], 'sonnet-4-5': [3, 15, 0.30], 'sonnet-4': [3, 15, 0.30], '3-7-sonnet': [3, 15, 0.30],
  'haiku-5-5': [0.10, 0.50, 0.01],
  'haiku-4-5': [1, 5, 0.10],
  '3-5-haiku': [0.80, 4, 0.08],
};
// Haiku 5.5 charges more for the whole request when its prompt (input + cache reads + cache writes) is over 100K tokens.
const LONG_PROMPT_PRICES = { 'haiku-5-5': { over: 100_000, prices: [0.50, 2.50, 0.05] } };
// Fast mode [input, output]; cache multipliers apply on top.
const FAST_PRICES = { 'fable-5-2': [16, 80], 'mythos-5-2': [16, 80], 'opus-5-6': [8, 40], 'opus-5-5': [8, 40], 'opus-5': [10, 50] };
const WEB_SEARCH_PRICE = 10 / 1000; // $ per search
const US_INFERENCE_MULTIPLIER = 1.1; // usage.inference_geo === 'us'

function priceKey(model) {
  const id = String(model || '').toLowerCase().replace(/\[.*$|@.*$|-\d{8}.*$|-latest$|-v\d+(:\d+)?$/g, '');
  return Object.keys(MODEL_PRICES).find(k => id === k || id.endsWith('-' + k));
}

// Returns { cost, uncachedCost } in dollars, or null when the model has no known price.
// uncachedCost is what the same request would cost if every prompt token were billed as plain input.
// perRequest is false for totals over many requests, where long-prompt rates cannot be told apart.
function priceUsage(model, usage, notes = {}, perRequest = true) {
  const key = priceKey(model);
  if (!key) return null;
  const input = usage.input_tokens || 0;
  const cacheWrite = usage.cache_creation_input_tokens || 0;
  const cacheRead = usage.cache_read_input_tokens || 0;
  const output = usage.output_tokens || 0;
  const prompt = input + cacheWrite + cacheRead;

  let [inPrice, outPrice, readPrice] = MODEL_PRICES[key];
  const long = LONG_PROMPT_PRICES[key];
  if (long && perRequest && prompt > long.over) [inPrice, outPrice, readPrice] = long.prices;
  if (usage.speed === 'fast') {
    const fast = FAST_PRICES[key];
    if (fast) {
      readPrice *= fast[0] / inPrice;
      [inPrice, outPrice] = fast;
    } else if (notes.fastAtStandard) {
      notes.fastAtStandard.add(model);
    }
  }

  // Older logs only carry the rolled-up total; price those writes at the 5-minute rate.
  const write1h = Math.min(usage.cache_creation?.ephemeral_1h_input_tokens || 0, cacheWrite);
  const write5m = cacheWrite - write1h;
  const geo = usage.inference_geo === 'us' ? US_INFERENCE_MULTIPLIER : 1;
  const search = (usage.server_tool_use?.web_search_requests || 0) * WEB_SEARCH_PRICE;
  const cost = (input * inPrice + write5m * inPrice * 1.25 + write1h * inPrice * 2
    + cacheRead * readPrice + output * outPrice) / 1e6 * geo + search;
  const uncachedCost = (prompt * inPrice + output * outPrice) / 1e6 * geo + search;
  return { cost, uncachedCost };
}


// Calendar date in the user's timezone (YYYY-MM-DD), not UTC.
function localDate(timestamp) {
  const d = new Date(timestamp);
  return isNaN(d) ? null : d.toLocaleDateString('en-CA');
}

// ctx.seen: message keys already counted (Claude Code writes one line per content block,
// and resumed sessions repeat earlier messages, so the same API response appears many times).
// ctx.unpriced: model -> tokens with no known price. ctx.fastAtStandard: fast-mode models priced at standard rates.
function extractSessionData(entries, ctx = {}, isSubagent = false) {
  const seen = ctx.seen || new Set();
  const queries = [];
  const byKey = new Map();
  let pendingUserMessage = null;
  let callModel = null;

  for (const entry of entries) {
    // A prompt typed while Claude is working is saved as a queued_command attachment, not a user entry.
    const queued = entry.type === 'attachment' && entry.attachment?.type === 'queued_command' && entry.attachment.origin?.kind === 'human';
    const userMessage = queued ? { role: 'user', content: entry.attachment.prompt } : entry.type === 'user' ? entry.message : null;
    if (!isSubagent && userMessage?.role === 'user') {
      const content = userMessage.content;
      // isCompactSummary: the summary Claude Code writes after compacting, not something you typed. A message whose
      // origin is not a person, such as a background task's notification, is not a prompt either: the work after it
      // stays with the prompt in progress.
      if (entry.isMeta || entry.isCompactSummary || (entry.origin && entry.origin.kind !== 'human')) continue;
      if (typeof content === 'string' && (
        content.startsWith('<local-command') ||
        content.startsWith('<command-name') ||
        content.startsWith('<bash-stdout') || content.startsWith('<bash-stderr') // a "!" command's output, not the prompt
      )) continue;

      const textContent = typeof content === 'string'
        ? typedText(content)
        : Array.isArray(content)
          ? content.filter(b => b.type === 'text').map(b => b.text).join('\n').trim()
          : '';
      pendingUserMessage = {
        text: textContent || null,
        timestamp: entry.timestamp,
      };
    }

    // Calls Claude Code makes for itself, such as compaction, are logged only in calls.jsonl.record files:
    // a 'sent' entry names the model, and the 'came' entry after it has the response's usage.
    const call = entry.type === 'attachment' && entry.attachment?.type === 'model_call' ? entry.attachment : null;
    if (call?.sent) callModel = call.sent.model;
    const msg = entry.type === 'assistant' ? entry.message
      : call?.came?.usage ? { id: call.came.requestId, model: callModel, usage: call.came.usage, content: [] } : null;

    if (msg?.usage) {
      const model = msg.model || 'unknown';
      if (model === '<synthetic>') continue;

      const tools = Array.isArray(msg.content)
        ? msg.content.filter(b => b.type === 'tool_use' && b.name).map(b => b.name)
        : [];
      const key = msg.id ? msg.id + ':' + (entry.requestId || '') : null;
      if (key && byKey.has(key)) {
        byKey.get(key).tools.push(...tools); // another content block of a response already counted
        continue;
      }
      if (key && seen.has(key)) continue; // counted in another file
      if (key) seen.add(key);

      const query = {
        // Only the first response after a user message carries its prompt; the rest of the turn is continuation.
        userPrompt: pendingUserMessage?.text || null,
        userTimestamp: pendingUserMessage?.timestamp || null,
        assistantTimestamp: entry.timestamp,
        ...usageTotals(model, msg.usage, ctx),
        tools,
        isSubagent,
      };
      pendingUserMessage = null;
      if (key) byKey.set(key, query);
      queries.push(query);

      // The top-level usage leaves out advisor calls and fallback attempts on another model that wrote output.
      // Each is billed at its own model's rates, so it counts as one more response in the same turn.
      for (const it of msg.usage.iterations || []) {
        if (it.type === 'advisor_message' || (it.model && it.model !== model && it.output_tokens > 0)) {
          queries.push({ ...query, userPrompt: null, userTimestamp: null, ...usageTotals(it.model || 'unknown', it, ctx), tools: [] });
        }
      }
    }
  }

  return queries;
}

// A prompt as you typed it. Claude Code saves a "!" shell command as <bash-input>, and a slash command as
// <command-message>, <command-name> and <command-args> tags.
function typedText(content) {
  const tag = name => new RegExp('<' + name + '>([\\s\\S]*?)</' + name + '>').exec(content)?.[1];
  if (content.startsWith('<bash-input>')) return '!' + (tag('bash-input') ?? '');
  if (content.startsWith('<command-message>')) return [tag('command-name'), tag('command-args')].filter(Boolean).join(' ') || content;
  return content;
}

// Token counts and cost of one model call, for a query.
function usageTotals(model, usage, ctx) {
  const inputTokens = usage.input_tokens || 0;
  const cacheCreationTokens = usage.cache_creation_input_tokens || 0;
  const cacheReadTokens = usage.cache_read_input_tokens || 0;
  const outputTokens = usage.output_tokens || 0;
  const totalTokens = inputTokens + cacheCreationTokens + cacheReadTokens + outputTokens;
  const priced = priceUsage(model, usage, ctx);
  if (!priced && ctx.unpriced) ctx.unpriced[model] = (ctx.unpriced[model] || 0) + totalTokens;
  return {
    model,
    inputTokens,
    cacheCreationTokens,
    cacheReadTokens,
    outputTokens,
    totalTokens,
    cost: priced ? priced.cost : null,
    uncachedCost: priced ? priced.uncachedCost : null,
  };
}

// Where a transcript belongs, from its path below the projects folder split into segments.
// Main transcripts are <project>/<session-id>.jsonl; subagent transcripts live at
// <project>/<session-id>/subagents/**/agent-*.jsonl and belong to that session, and so does
// <project>/<session-id>/subagents/model-calls/calls.jsonl.record, where Claude Code logs its compaction calls.
function sessionFile(parts) {
  const name = parts[parts.length - 1];
  if (parts.length === 2 && name.endsWith('.jsonl')) {
    return { project: parts[0], sessionId: name.slice(0, -'.jsonl'.length), isSubagent: false };
  }
  return parts.length > 2 && /\.jsonl(\.record)?$/.test(name) ? { project: parts[0], sessionId: parts[1], isSubagent: true } : null;
}

// files: [{ project, sessionId, isSubagent, path, read }], where read() resolves the file's parsed JSONL entries.
// history: parsed entries of ~/.claude/history.jsonl, used for each session's display prompt.
async function buildReport(files, history = []) {
  const warnings = [];
  // Build a map: sessionId -> first meaningful prompt
  const sessionFirstPrompt = {};
  for (const entry of history) {
    if (entry.sessionId && entry.display && !sessionFirstPrompt[entry.sessionId]) {
      const display = entry.display.trim();
      if (display.startsWith('/') && display.length < 30) continue;
      sessionFirstPrompt[entry.sessionId] = display;
    }
  }

  const ctx = { seen: new Set(), unpriced: {}, fastAtStandard: new Set() };
  const sessions = [];
  let unreadable = 0;
  // Claude Code's own cost-state entries, each a run's running total so far.
  const costStates = [];
  // Main transcripts first, so a message repeated in a subagent file stays with the main thread.
  const byProject = new Map();
  const sorted = [...files].sort((a, b) => (a.project < b.project ? -1 : a.project > b.project ? 1 : 0)
    || a.isSubagent - b.isSubagent || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const f of sorted) {
    if (!byProject.has(f.project)) byProject.set(f.project, []);
    byProject.get(f.project).push(f);
  }

  for (const [projectDir, projectFiles] of byProject) {
    const bySession = new Map();
    for (const { sessionId, isSubagent, read } of projectFiles) {
      let entries;
      try {
        entries = await read();
      } catch {
        unreadable++;
        continue;
      }
      for (const e of entries) if (e.type === 'cost-state' && e.totalCostUSD > 0) costStates.push(e);
      const queries = extractSessionData(entries, ctx, isSubagent);
      if (queries.length === 0) continue;

      const s = bySession.get(sessionId) || { queries: [], firstTimestamp: null };
      for (const q of queries) s.queries.push(q); // not push(...queries): a huge session overflows the call stack
      const ts = entries.find(e => e.timestamp)?.timestamp;
      if (ts && (!s.firstTimestamp || ts < s.firstTimestamp)) s.firstTimestamp = ts;
      bySession.set(sessionId, s);
    }

    for (const [sessionId, { queries, firstTimestamp }] of bySession) {
      // Interleave subagent calls with the main thread so they count toward the turn that spawned them.
      if (queries.some(q => q.isSubagent)) {
        queries.sort((a, b) => String(a.assistantTimestamp).localeCompare(String(b.assistantTimestamp)));
      }
      sessions.push({ sessionId, project: projectDir, timestamp: firstTimestamp, firstPrompt: sessionFirstPrompt[sessionId], queries });
    }
  }

  const unpricedModels = Object.keys(ctx.unpriced);
  if (unpricedModels.length > 0) {
    warnings.push({
      type: 'unpriced-model',
      message: 'No price known for ' + unpricedModels.map(m => m + ' (' + fmt(ctx.unpriced[m]) + ' tokens)').join(', ')
        + '. Their tokens are counted, but costs leave them out.',
    });
  }
  if (ctx.fastAtStandard.size > 0) {
    warnings.push({
      type: 'fast-mode-unpriced',
      message: 'Fast mode was used with ' + [...ctx.fastAtStandard].join(', ')
        + ', which has no known fast-mode price. Those requests are priced at standard rates, so their cost is understated.',
    });
  }
  const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
  // Claude Code makes some requests it never writes to transcripts, but its cost-state entries include them.
  // A resumed conversation may carry its earlier total forward, and one moved to the background continues the
  // same run (startTime) in a new session, so sessions linked by a shared run form one group that counts its
  // largest total once: a sum would count the carried total twice.
  const link = new Map(); // union-find over 'session:<id>' and 'run:<startTime>' keys
  const top = k => (link.has(k) ? top(link.get(k)) : k);
  for (const e of costStates) {
    const a = top('session:' + e.sessionId), b = e.startTime == null ? a : top('run:' + e.startTime);
    if (a !== b) link.set(b, a);
  }
  const tracked = new Map(); // group -> its largest total
  for (const e of costStates) {
    const g = top('session:' + e.sessionId);
    if (e.totalCostUSD > (tracked.get(g) || 0)) tracked.set(g, e.totalCostUSD);
  }
  let trackedCost = 0, shownCost = 0, trackedSessions = 0;
  for (const s of sessions) {
    const g = top('session:' + s.sessionId);
    if (!tracked.has(g)) continue;
    trackedSessions++;
    trackedCost += tracked.get(g);
    tracked.set(g, 0); // count each group's total once
    for (const q of s.queries) shownCost += q.cost || 0;
  }
  const gap = trackedCost - shownCost;
  if (gap > Math.max(0.01, shownCost * 0.02)) {
    warnings.push({
      type: 'untracked-cost',
      message: "Claude Code's own cost tracking recorded $" + gap.toFixed(2) + ' more than the transcripts show, across '
        + plural(trackedSessions, 'conversation') + '. Costs shown here are a lower bound.',
    });
  }
  if (unreadable > 0) {
    warnings.push({
      type: 'unreadable',
      message: 'Could not read ' + plural(unreadable, 'transcript file')
        + '. This usually means Claude Code was saving a conversation at the time. Click Refresh to try again.',
    });
  }

  return summarize(sessions, warnings);
}

// Each prompt you typed with every response that followed it until the next prompt (tool calls, subagents):
// { prompt, date, model, inputTokens, outputTokens, cacheCreationTokens, cacheReadTokens, totalTokens, cost,
// continuations }. date is the prompt's own day, model the one most of its main-thread responses used, and continuations the
// number of responses after the first. Responses before the first prompt (such as a transcript that continues
// earlier work) form a first turn whose prompt is null, so the turns add up to the whole conversation.
function promptTurns(queries) {
  const turns = [];
  let t = null;
  for (const q of queries) {
    if (q.userPrompt || !t) {
      t = { prompt: q.userPrompt || null, date: localDate(q.userTimestamp || q.assistantTimestamp), models: {}, subagentModels: {},
        inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, totalTokens: 0, cost: 0, continuations: 0 };
      turns.push(t);
    } else {
      t.continuations++;
    }
    t.inputTokens += q.inputTokens;
    t.outputTokens += q.outputTokens;
    t.cacheCreationTokens += q.cacheCreationTokens || 0;
    t.cacheReadTokens += q.cacheReadTokens || 0;
    t.totalTokens += q.totalTokens;
    t.cost += q.cost || 0;
    const models = q.isSubagent ? t.subagentModels : t.models;
    models[q.model] = (models[q.model] || 0) + 1;
  }
  // A turn's model is the main thread's; subagents' only when the turn has no main-thread response
  return turns.map(({ models, subagentModels, ...turn }) =>
    ({ ...turn, model: mostCommon(Object.keys(models).length ? models : subagentModels) }));
}

// The key with the highest count.
function mostCommon(counts) {
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] || 'unknown';
}

// The report for a set of sessions, each { sessionId, project, timestamp, firstPrompt, queries }: totals,
// per-day and per-model breakdowns, the most expensive prompts, and insights.
function summarize(rawSessions, warnings = []) {
  const sessions = [];
  const dailyMap = {};
  const modelMap = {};
  const allPrompts = []; // for "most expensive prompts" across all sessions

  for (const { sessionId, project: projectDir, timestamp: firstTimestamp, firstPrompt: knownPrompt, queries, cut = false } of rawSessions) {
    let inputTokens = 0, outputTokens = 0, cacheCreationTokens = 0, cacheReadTokens = 0, cost = 0;
    for (const q of queries) {
      inputTokens += q.inputTokens;
      outputTokens += q.outputTokens;
      cacheCreationTokens += q.cacheCreationTokens;
      cacheReadTokens += q.cacheReadTokens;
      cost += q.cost || 0;
    }
    const totalTokens = inputTokens + cacheCreationTokens + cacheReadTokens + outputTokens;
    const date = localDate(firstTimestamp) || 'unknown';

    // Primary model: the main thread's, since subagents (such as an Explore agent on a smaller model) may make more calls
    const modelCounts = {};
    for (const q of queries.some(q => !q.isSubagent) ? queries.filter(q => !q.isSubagent) : queries) {
      modelCounts[q.model] = (modelCounts[q.model] || 0) + 1;
    }
    const primaryModel = mostCommon(modelCounts);

    const firstPrompt = knownPrompt
      || queries.find(q => q.userPrompt)?.userPrompt
      || '(no prompt)';

    // Each prompt with every response that followed it, for "most expensive prompts"
    for (const t of promptTurns(queries)) {
      if (t.prompt && t.totalTokens > 0) allPrompts.push({ ...t, prompt: t.prompt.substring(0, 300), date: t.date || date, sessionId });
    }

    sessions.push({
      sessionId,
      project: projectDir,
      date,
      timestamp: firstTimestamp,
      firstPrompt: firstPrompt.substring(0, 200),
      model: primaryModel,
      queryCount: queries.length,
      queries,
      inputTokens,
      outputTokens,
      cacheCreationTokens,
      cacheReadTokens,
      totalTokens,
      cost,
      unpriced: queries.some(q => q.cost === null), // cost leaves out responses on a model with no known price
      cut,
    });

    // Daily: each query counts on the local day it ran, so sessions that cross midnight split correctly
    for (const q of queries) {
      const day = localDate(q.assistantTimestamp) || (date !== 'unknown' ? date : null);
      if (!day) continue;
      if (!dailyMap[day]) {
        dailyMap[day] = { date: day, inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, totalTokens: 0, cost: 0, sessions: new Set(), queries: 0 };
      }
      const d = dailyMap[day];
      d.inputTokens += q.inputTokens;
      d.outputTokens += q.outputTokens;
      d.cacheCreationTokens += q.cacheCreationTokens;
      d.cacheReadTokens += q.cacheReadTokens;
      d.totalTokens += q.totalTokens;
      d.cost += q.cost || 0;
      d.sessions.add(sessionId);
      d.queries += 1;
    }

    // Model
    for (const q of queries) {
      if (q.model === '<synthetic>' || q.model === 'unknown') continue;
      if (!modelMap[q.model]) {
        modelMap[q.model] = { model: q.model, inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, totalTokens: 0, cost: 0, queryCount: 0 };
      }
      modelMap[q.model].inputTokens += q.inputTokens;
      modelMap[q.model].outputTokens += q.outputTokens;
      modelMap[q.model].cacheCreationTokens += q.cacheCreationTokens;
      modelMap[q.model].cacheReadTokens += q.cacheReadTokens;
      modelMap[q.model].totalTokens += q.totalTokens;
      modelMap[q.model].cost += q.cost || 0;
      modelMap[q.model].queryCount += 1;
    }
  }

  sessions.sort((a, b) => b.totalTokens - a.totalTokens);

  const dailyUsage = Object.values(dailyMap)
    .map(d => ({ ...d, sessions: d.sessions.size }))
    .sort((a, b) => a.date.localeCompare(b.date));

  // Top 20 most expensive individual prompts
  allPrompts.sort((a, b) => b.cost - a.cost || b.totalTokens - a.totalTokens);
  const topPrompts = allPrompts.slice(0, 20);

  const totalCacheCreationTokens = sessions.reduce((sum, s) => sum + s.cacheCreationTokens, 0);
  const totalCacheReadTokens = sessions.reduce((sum, s) => sum + s.cacheReadTokens, 0);
  const totalCost = sessions.reduce((sum, s) => sum + s.cost, 0);
  const totalAllInput = sessions.reduce((sum, s) => sum + s.inputTokens + s.cacheCreationTokens + s.cacheReadTokens, 0);

  // What caching saved: each priced request at its own model's rates, as if every prompt token
  // were plain input, minus what it cost. Cache writes cost more than plain input, so this nets them out.
  let totalSaved = 0;
  for (const s of sessions) {
    for (const q of s.queries) {
      if (q.cost !== null) totalSaved += q.uncachedCost - q.cost;
    }
  }
  const cacheHitRate = totalAllInput > 0 ? totalCacheReadTokens / totalAllInput : 0;

  const grandTotals = {
    totalSessions: sessions.length,
    totalQueries: sessions.reduce((sum, s) => sum + s.queryCount, 0),
    totalPrompts: sessions.reduce((sum, s) => sum + s.queries.filter(q => q.userPrompt).length, 0),
    totalTokens: sessions.reduce((sum, s) => sum + s.totalTokens, 0),
    totalInputTokens: sessions.reduce((sum, s) => sum + s.inputTokens, 0),
    totalOutputTokens: sessions.reduce((sum, s) => sum + s.outputTokens, 0),
    totalCacheCreationTokens,
    totalCacheReadTokens,
    totalCost,
    totalSaved,
    cacheHitRate,
    avgTokensPerQuery: 0,
    avgTokensPerSession: 0,
    dateRange: dailyUsage.length > 0
      ? { from: dailyUsage[0].date, to: dailyUsage[dailyUsage.length - 1].date }
      : null,
  };
  if (grandTotals.totalQueries > 0) {
    grandTotals.avgTokensPerQuery = Math.round(grandTotals.totalTokens / grandTotals.totalQueries);
  }
  if (grandTotals.totalSessions > 0) {
    grandTotals.avgTokensPerSession = Math.round(grandTotals.totalTokens / grandTotals.totalSessions);
  }

  // Generate insights
  const insights = generateInsights(sessions, allPrompts, grandTotals);

  return {
    sessions,
    dailyUsage,
    modelBreakdown: Object.values(modelMap),
    topPrompts,
    totals: grandTotals,
    insights,
    warnings,
  };
}

function generateInsights(sessions, allPrompts, totals) {
  const insights = [];

  // 1. Short, vague messages that cost a lot
  // 3 or more responses: one or two can pass 100K tokens just by re-reading a long conversation.
  const shortExpensive = allPrompts.filter(p => p.prompt.trim().length < 30 && p.totalTokens > 100_000 && p.continuations >= 2);
  if (shortExpensive.length > 0) {
    const totalWasted = shortExpensive.reduce((s, p) => s + p.totalTokens, 0);
    const examples = [...new Set(shortExpensive.map(p => p.prompt.trim()))].slice(0, 4);
    insights.push({
      id: 'vague-prompts',
      type: 'warning',
      title: 'Short replies started some of your biggest turns',
      description: `${shortExpensive.length} times a short message like ${examples.map(e => '"' + e + '"').join(', ')} was followed by 3 or more responses and at least 100K tokens, ${fmt(totalWasted)} tokens in all (including any subagents it started and the conversation each response re-read). When the reply approves a plan Claude just laid out, that work was planned and is expected. It is waste only when Claude has to guess what you meant and explore to find out.`,
      action: 'If the reply approves a plan, nothing to change. If not, say what you want: "Yes, update the login page and run the tests" gives Claude a clear target, so it finishes faster and uses fewer tokens.',
    });
  }

  // 2. Long conversations getting more expensive over time (main thread only: subagents have their own context).
  // Measured per prompt you typed, with all its responses, and by cost: most re-read tokens are cheap cache reads.
  const mainQueries = s => s.queries.filter(q => !q.isSubagent);
  const mainTurns = s => promptTurns(mainQueries(s)).filter(t => t.prompt);
  // Insights about how conversations start leave out those that began before the last-30-days window (cut).
  const whole = sessions.filter(s => !s.cut);
  const longSessions = whole.map(s => ({ s, turns: mainTurns(s) })).filter(x => x.turns.length >= 10);
  if (longSessions.length > 0) {
    const growthData = longSessions.map(({ s, turns }) => {
      const first5 = turns.slice(0, 5).reduce((sum, t) => sum + t.cost, 0) / 5;
      const last5 = turns.slice(-5).reduce((sum, t) => sum + t.cost, 0) / 5;
      return { session: s, ratio: first5 > 0 ? last5 / first5 : 0 };
    }).filter(g => g.ratio > 2);

    if (growthData.length > 0) {
      const avgGrowth = (growthData.reduce((s, g) => s + g.ratio, 0) / growthData.length).toFixed(1);
      const worstSession = growthData.sort((a, b) => b.ratio - a.ratio)[0];
      insights.push({
        id: 'context-growth',
        type: 'warning',
        title: 'The longer you chat, the more each message costs',
        description: `In ${growthData.length} of your conversations, the messages near the end cost ${avgGrowth}x more than the ones at the start. Why? Every time you send a message, Claude re-reads the entire conversation from the beginning. So message #5 is cheap, but message #80 is expensive because Claude is re-reading 79 previous messages plus all the code it wrote. Your fastest-growing conversation ("${worstSession.session.firstPrompt.substring(0, 50)}...") grew ${worstSession.ratio.toFixed(1)}x more expensive by the end.`,
        action: 'Start a fresh conversation when you move to a new task. If you need context from before, paste a short summary in your first message. This gives Claude a clean slate instead of re-reading hundreds of old messages.',
      });
    }
  }

  // 3. Marathon conversations
  const turnCounts = sessions.map(s => s.queryCount);
  const medianTurns = turnCounts.sort((a, b) => a - b)[Math.floor(turnCounts.length / 2)] || 0;
  const longCount = sessions.filter(s => s.queryCount > 200).length;
  if (longCount >= 3) {
    const longTokens = sessions.filter(s => s.queryCount > 200).reduce((s, ses) => s + ses.totalTokens, 0);
    const longPct = ((longTokens / Math.max(totals.totalTokens, 1)) * 100).toFixed(0);
    insights.push({
      id: 'marathon-sessions',
      type: 'info',
      title: `Just ${longCount} long conversations used ${longPct}% of all your tokens`,
      description: `You have ${longCount} conversations with over 200 API calls each. These alone consumed ${fmt(longTokens)} tokens -- that's ${longPct}% of everything. Meanwhile, your typical conversation makes about ${medianTurns} API calls. Long conversations aren't always bad, but they're disproportionately expensive because of how context builds up.`,
      action: 'Try keeping one conversation per task. When a conversation starts drifting into different topics, that is a good time to start a new one.',
    });
  }

  // 4. Most tokens are re-reading, not writing
  if (totals.totalTokens > 0) {
    const outputPct = (totals.totalOutputTokens / totals.totalTokens) * 100;
    if (outputPct < 2) {
      insights.push({
        id: 'input-heavy',
        type: 'info',
        title: `${outputPct.toFixed(1)}% of your tokens are Claude actually writing`,
        description: `Here's something surprising: out of ${fmt(totals.totalTokens)} total tokens, only ${fmt(totals.totalOutputTokens)} are from Claude writing responses. The other ${(100 - outputPct).toFixed(1)}% is Claude re-reading your conversation history, files, and context before each response. This means the biggest factor in token usage isn't how much Claude writes -- it's how long your conversations are.`,
        action: 'Keeping conversations shorter has more impact than asking for shorter answers. A 20-message conversation costs far less than a 200-message one, even if the total output is similar.',
      });
    }
  }

  // 5. Day-of-week pattern
  if (sessions.length >= 10) {
    const dayOfWeekMap = {};
    for (const s of sessions) {
      if (!s.timestamp) continue;
      const d = new Date(s.timestamp);
      const day = d.getDay();
      if (!dayOfWeekMap[day]) dayOfWeekMap[day] = { tokens: 0, sessions: 0 };
      dayOfWeekMap[day].tokens += s.totalTokens;
      dayOfWeekMap[day].sessions += 1;
    }
    const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const days = Object.entries(dayOfWeekMap).map(([d, v]) => ({ day: dayNames[d], ...v, avg: v.tokens / v.sessions }));
    if (days.length >= 3) {
      days.sort((a, b) => b.avg - a.avg);
      const busiest = days[0];
      const quietest = days[days.length - 1];
      insights.push({
        id: 'day-pattern',
        type: 'neutral',
        title: `Your biggest conversations start on ${busiest.day}s`,
        description: `Your ${busiest.day} conversations average ${fmt(Math.round(busiest.avg))} tokens each, compared to ${fmt(Math.round(quietest.avg))} on ${quietest.day}s. This could mean you tackle bigger tasks on ${busiest.day}s, or your conversations tend to run longer.`,
        action: null,
      });
    }
  }

  // 6. Model mismatch -- a top model (Fable, Mythos or Opus) used for simple conversations
  const topFamily = m => /fable|mythos|opus/.exec(m)?.[0];
  const simpleTop = sessions.filter(s => topFamily(s.model) && s.queryCount < 10 && s.totalTokens < 200_000);
  if (simpleTop.length >= 3) {
    const wastedTokens = simpleTop.reduce((s, ses) => s + ses.totalTokens, 0);
    const examples = simpleTop.slice(0, 3).map(s => '"' + s.firstPrompt.substring(0, 40) + '"').join(', ');
    // The families these used, most expensive first by input price
    const inputPrice = m => MODEL_PRICES[priceKey(m)]?.[0] || 0;
    const names = [...new Set(simpleTop.map(s => s.model).sort((a, b) => inputPrice(b) - inputPrice(a)).map(topFamily))]
      .map(f => f[0].toUpperCase() + f.slice(1));
    const used = names.join(' or ');
    insights.push({
      id: 'model-mismatch',
      type: 'warning',
      title: `${simpleTop.length} simple conversations used ${used} unnecessarily`,
      description: `These conversations made fewer than 10 API calls and used ${fmt(wastedTokens)} tokens on ${used}: ${examples}. ${names[0]} is one of the most capable models, and one of the most expensive. For quick questions and small tasks, Sonnet or Haiku would give similar results at a fraction of the cost.`,
      action: `Use /model to switch to Sonnet or Haiku for simple tasks. Save ${used} for complex multi-file changes, architecture decisions, or tricky debugging.`,
    });
  }

  // 7. Tool-heavy conversations
  if (sessions.length >= 5) {
    const toolHeavy = sessions.filter(s => {
      const userMessages = s.queries.filter(q => q.userPrompt).length;
      const toolCalls = s.queryCount - userMessages;
      return userMessages > 0 && toolCalls > userMessages * 3;
    });
    if (toolHeavy.length >= 3) {
      const totalToolTokens = toolHeavy.reduce((s, ses) => s + ses.totalTokens, 0);
      const avgRatio = toolHeavy.reduce((s, ses) => {
        const userMsgs = ses.queries.filter(q => q.userPrompt).length;
        return s + (ses.queryCount - userMsgs) / Math.max(userMsgs, 1);
      }, 0) / toolHeavy.length;
      insights.push({
        id: 'tool-heavy',
        type: 'info',
        title: `${toolHeavy.length} conversations made ${Math.round(avgRatio)}x more API calls than your prompts`,
        description: `In these conversations, each prompt you sent led to ~${Math.round(avgRatio)} more API calls: one for each step where Claude used tools (reading files, running commands, searching code) and one for each subagent response. Each step in the main conversation re-reads it in full. These ${toolHeavy.length} conversations used ${fmt(totalToolTokens)} tokens total.`,
        action: 'Point Claude to specific files and line numbers when you can. "Fix the bug in src/auth.js line 42" triggers fewer tool calls than "fix the login bug" where Claude has to search for the right file first.',
      });
    }
  }

  // 8. One project dominates usage
  if (sessions.length >= 5) {
    const projectTokens = {};
    for (const s of sessions) {
      const proj = s.project || 'unknown';
      projectTokens[proj] = (projectTokens[proj] || 0) + s.totalTokens;
    }
    const sorted = Object.entries(projectTokens).sort((a, b) => b[1] - a[1]);
    if (sorted.length >= 2) {
      const [topProject, topTokens] = sorted[0];
      const pct = ((topTokens / Math.max(totals.totalTokens, 1)) * 100).toFixed(0);
      if (pct >= 60) {
        const projName = projectShort(topProject);
        insights.push({
          id: 'project-dominance',
          type: 'info',
          title: `${pct}% of your tokens went to one project: ${projName}`,
          description: `Your "${projName}" project used ${fmt(topTokens)} tokens out of ${fmt(totals.totalTokens)} total. That is ${pct}% of all your usage. The next closest project used ${fmt(sorted[1][1])} tokens.`,
          action: 'Not necessarily a problem, but worth knowing. If this project has long-running conversations, breaking them into smaller sessions could reduce its footprint.',
        });
      }
    }
  }

  // 9. Conversation efficiency -- short vs long conversations cost per message
  if (sessions.length >= 10) {
    const shortSessions = sessions.filter(s => s.queryCount >= 3 && s.queryCount <= 15);
    const longSessions2 = sessions.filter(s => s.queryCount > 80);
    if (shortSessions.length >= 3 && longSessions2.length >= 2) {
      const shortAvg = shortSessions.reduce((s, ses) => s + ses.cost / ses.queryCount, 0) / shortSessions.length;
      const longAvg = longSessions2.reduce((s, ses) => s + ses.cost / ses.queryCount, 0) / longSessions2.length;
      const ratio = (shortAvg > 0 ? longAvg / shortAvg : 0).toFixed(1);
      if (ratio >= 2) {
        insights.push({
          id: 'conversation-efficiency',
          type: 'warning',
          title: `Each API call costs ${ratio}x more in long conversations`,
          description: `In your short conversations (15 API calls or fewer), each API call costs ~$${shortAvg.toFixed(3)}. In your long ones (over 80 API calls), each costs ~$${longAvg.toFixed(3)}. That is ${ratio}x more per call, because Claude re-reads the entire history every turn.`,
          action: 'This is the single biggest lever for reducing token usage. Start fresh conversations more often. A 5-conversation workflow costs far less than one 500-call marathon.',
        });
      }
    }
  }

  // 10. Heavy context on first message (large CLAUDE.md or system prompts)
  if (sessions.length >= 5) {
    // Context size is every prompt token, not just the uncached part (Claude Code caches almost all of it)
    const contextOf = q => q.inputTokens + q.cacheCreationTokens + q.cacheReadTokens;
    const heavyStarts = whole.map(s => mainQueries(s)[0]).filter(q => q && contextOf(q) > 50_000).map(contextOf);
    if (heavyStarts.length >= 5) {
      const totalOverhead = heavyStarts.reduce((sum, t) => sum + t, 0);
      const avgStartTokens = Math.round(totalOverhead / heavyStarts.length);
      insights.push({
        id: 'heavy-context',
        type: 'info',
        title: `${heavyStarts.length} conversations started with over 50K tokens of context`,
        description: `Before you even type your first message, Claude reads your CLAUDE.md, project files, and system context. In ${heavyStarts.length} conversations, this starting context averaged ${fmt(avgStartTokens)} tokens. Across all of them, that is ${fmt(totalOverhead)} tokens just on setup -- and this context gets re-read with every message.`,
        action: 'Keep your CLAUDE.md files concise. Remove sections you rarely need. A smaller starting context compounds into savings across every message in the conversation.',
      });
    }
  }

  // 11. Cache efficiency
  if (totals.totalCacheReadTokens > 0 && totals.totalSaved > 0) {
    const saved = totals.totalSaved;
    const hitRate = (totals.cacheHitRate * 100).toFixed(1);
    const withoutCaching = totals.totalCost + saved;
    insights.push({
      id: 'cache-savings',
      type: 'info',
      title: `Caching saved you an estimated $${saved.toFixed(2)}`,
      description: `Your cache hit rate is ${hitRate}% -- meaning ${hitRate}% of all input tokens were served from cache at a tenth of the input price or less (newer models charge as little as 1/40th). Without caching, your estimated API-equivalent bill would be $${withoutCaching.toFixed(2)} instead of $${totals.totalCost.toFixed(2)}. Cache reads happen when Claude re-reads parts of the conversation that haven't changed since the last turn.`,
      action: 'Caching works best in longer conversations where context stays stable. Shorter sessions mean less cache reuse but also less context growth. The sweet spot is medium-length focused sessions on a single task.',
    });
  }

  // 12. Smart /clear suggestion based on inflection points
  // A turn is a prompt you typed with all its responses.
  const qualifyingSessions = whole.map(mainTurns).filter(turns => turns.length >= 10);
  if (qualifyingSessions.length >= 3) {
    const inflections = [];
    for (const turns of qualifyingSessions) {
      // Compute baseline: avg cost of first 5 turns
      const baselineCost = turns.slice(0, 5).reduce((sum, t) => sum + t.cost, 0) / 5;
      if (baselineCost <= 0) continue;

      // Find inflection: rolling 3-turn avg exceeds 2x baseline
      let inflectionTurn = null;
      for (let i = 2; i < turns.length; i++) {
        const windowCost = (turns[i].cost + turns[i - 1].cost + turns[i - 2].cost) / 3;
        if (windowCost > baselineCost * 2) {
          inflectionTurn = i - 1; // 0-indexed turn where it starts
          break;
        }
      }
      if (inflectionTurn !== null) {
        const laterCost = turns.slice(inflectionTurn).reduce((s, t) => s + t.cost, 0) / (turns.length - inflectionTurn);
        inflections.push({ turn: inflectionTurn, multiplier: laterCost / baselineCost });
      }
    }

    if (inflections.length >= 2) {
      // Median inflection turn
      inflections.sort((a, b) => a.turn - b.turn);
      const medianTurn = inflections[Math.floor(inflections.length / 2)].turn;
      const avgMultiplier = (inflections.reduce((s, inf) => s + inf.multiplier, 0) / inflections.length).toFixed(1);

      insights.push({
        id: 'smart-clear',
        type: 'warning',
        title: `Use /clear after ~${medianTurn} turns to save tokens`,
        description: `Across ${inflections.length} conversations, messages started costing ${avgMultiplier}x more after turn ${medianTurn}. This happens because Claude re-reads the entire conversation history each turn, and the cost compounds as context grows.`,
        action: `Try using /clear after about ${medianTurn} turns. Before clearing, paste a brief summary of what you were working on so Claude has context for the next message. You can also use CONTEXT.md for handoff notes between conversations.`,
      });
    }
  }

  return insights;
}

// Token counts as 1.2B, 3.4M, 56K or 7.8K.
function fmt(n) {
  if (n == null || isNaN(n)) return '0';
  if (n >= 1_000_000_000) return (n / 1_000_000_000).toFixed(1) + 'B';
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
  if (n >= 10_000) return (n / 1_000).toFixed(0) + 'K';
  if (n >= 1_000) return (n / 1_000).toFixed(1) + 'K';
  return n.toLocaleString();
}

// A project folder's name without the home and usual parent folders: -Users-ada-Desktop-Projects-my-app is my-app.
function projectShort(p) {
  // Strip the leading dash (macOS, Linux) or drive prefix (Windows, e.g. D-- or C--)
  let s = p.replace(/^(?:[A-Za-z]-)?-/, '');
  // Iteratively strip known parent directory segments
  const known = /^(?:Users|home|user)-[^-]+-|^(?:GitHub|GitLab|git|Projects|projects|workspace|Workspace|Desktop|Documents|source|src|dev|Dev|code|Code|repos|Repos)-/;
  let prev;
  do { prev = s; s = s.replace(known, ''); } while (s !== prev && s.length > 0);
  return s || p;
}

// Leaderboard scores: tokens and estimated cost over the last 30 days. Claude Code deletes transcripts after
// 30 days by default (cleanupPeriodDays), so an all-time total would mostly match it and would favor people
// who raised that setting.
const DAY_MS = 24 * 60 * 60 * 1000;
function scoresFrom(data, now = Date.now()) {
  let tokens30d = 0, cost30d = 0;
  for (const s of data.sessions) {
    for (const q of s.queries) {
      if (Date.parse(q.assistantTimestamp) >= now - 30 * DAY_MS) {
        tokens30d += q.totalTokens;
        cost30d += q.cost || 0;
      }
    }
  }
  return { tokens30d, cost30d: Math.round(cost30d * 100) / 100 };
}

// The same report limited to the last `days` days: only responses since then count, and every total,
// chart, top prompt and insight is worked out again from them.
function lastDays(report, days, now = Date.now()) {
  const since = now - days * DAY_MS;
  const sessions = report.sessions
    .map(s => {
      const queries = s.queries.filter(q => Date.parse(q.assistantTimestamp) >= since);
      // cut: the conversation began before the window, so its first responses in it are not its start
      return { ...s, queries, cut: queries.length < s.queries.length };
    })
    .filter(s => s.queries.length > 0);
  return summarize(sessions, report.warnings);
}

// ---- Team spend report ----
// claude.ai Team and Enterprise analytics export a spend report CSV: one row per person per product and model,
// summed over the range the admin chose, with token counts and spend. It covers every product (chat, Claude
// Code, Cowork, Office add-ins) on every computer, which transcripts on one computer cannot.

// Rows of a CSV file as arrays of strings (RFC 4180 quoting, any line ending, optional byte order mark).
function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  text = text.replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(v => v.trim()));
}

// Per-person totals from the spend report:
// { products, unpricedModels, people: [{ emails, former, tokens, cost, spend, byProduct }] }.
// Addresses with the same name before the @ are one person, so a company's two domains (name@old.com and
// name@new.com) combine; emails lists every address combined. former is true when the report marks every one
// of a person's addresses as no longer a member; the page leaves them out unless asked to include them.
// Columns are found by name, because the export's headers may change. spend is the report's net spend, which
// is $0 when seats cover all usage; cost is the API-equivalent estimate from each model's tokens, priced like
// the rest of this dashboard. Cache writes are priced at their 5-minute and 1-hour rates when the report splits
// them, and at the 5-minute rate when it does not.
function teamBoardFromCsv(text) {
  const [header = [], ...rows] = parseCsv(text);
  const names = header.map(h => h.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim());
  const col = test => names.findIndex(test);
  const c = {
    email: col(n => /\bemail\b/.test(n)),
    product: col(n => /\bproduct\b/.test(n)),
    prompt: col(n => /\b(prompt|input)\b.*\btokens?\b/.test(n)),
    completion: col(n => /\b(completion|output)\b.*\btokens?\b/.test(n)),
    spend: col(n => /\bnet\b.*\b(spend|cost)\b/.test(n)),
    model: col(n => n === 'model'),
    uncached: col(n => /\buncached\b/.test(n)),
    cacheRead: col(n => /\bcache read\b/.test(n)),
    cacheWrite: col(n => /\bcache (write|creation)\b/.test(n) && !/\b1h\b/.test(n)),
    cacheWrite1h: col(n => /\bcache (write|creation)\b.*\b1h\b/.test(n)),
    searches: col(n => /\bweb search/.test(n)),
    current: col(n => /\bcurrent member\b/.test(n)),
  };
  if (c.spend < 0) c.spend = col(n => /\b(spend|cost)\b/.test(n) && !/\bgross\b/.test(n));
  if (c.email < 0 || (c.prompt < 0 && c.completion < 0)) {
    throw new Error('This does not look like the spend report from claude.ai analytics. Its columns are: ' + header.join(', '));
  }
  const num = (row, i) => (i < 0 ? 0 : Number(String(row[i] ?? '').replace(/[$,\s]/g, '')) || 0);
  const emailOf = row => String(row[c.email] ?? '').trim().toLowerCase();
  const idOf = email => email.split('@')[0];

  const people = new Map();
  const productTokens = new Map();
  const unpriced = new Set();
  for (const row of rows) {
    const email = emailOf(row);
    if (!email.includes('@')) continue; // a totals row, org service usage, or a blank row
    const product = (c.product < 0 ? '' : String(row[c.product] ?? '').trim()) || 'Other';
    const prompt = num(row, c.prompt), output = num(row, c.completion);
    const cacheRead = num(row, c.cacheRead), cacheWrite1h = num(row, c.cacheWrite1h), cacheWrite = num(row, c.cacheWrite) + cacheWrite1h;
    const tokens = prompt + output;
    const model = c.model < 0 ? '' : String(row[c.model] ?? '').trim();
    const priced = model ? priceUsage(model, {
      input_tokens: c.uncached < 0 ? prompt - cacheRead - cacheWrite : num(row, c.uncached),
      cache_read_input_tokens: cacheRead,
      cache_creation_input_tokens: cacheWrite,
      cache_creation: { ephemeral_1h_input_tokens: cacheWrite1h },
      output_tokens: output,
      server_tool_use: { web_search_requests: num(row, c.searches) },
    }, {}, false) : null;
    if (model && !priced && tokens > 0) unpriced.add(model);
    const id = idOf(email);
    const p = people.get(id) || { emails: [], former: c.current >= 0, tokens: 0, cost: 0, spend: 0, byProduct: {} };
    if (!p.emails.includes(email)) p.emails.push(email);
    if (c.current >= 0 && String(row[c.current]).trim().toLowerCase() !== 'false') p.former = false; // a member on any address
    p.tokens += tokens;
    p.cost += priced ? priced.cost : 0;
    p.spend += num(row, c.spend);
    p.byProduct[product] = (p.byProduct[product] || 0) + tokens;
    people.set(id, p);
    productTokens.set(product, (productTokens.get(product) || 0) + tokens);
  }
  if (people.size === 0) throw new Error('No rows with an email address were found in this file.');
  const cents = n => Math.round(n * 100) / 100;
  return {
    products: [...productTokens].sort((a, b) => b[1] - a[1]).map(([name]) => name),
    unpricedModels: [...unpriced],
    people: [...people.values()].map(p => ({ ...p, cost: cents(p.cost), spend: cents(p.spend) })),
  };
}

// The dates claude.ai puts in the export's file name, such as spend-report-<id>-2026-09-12-to-2026-12-10.csv,
// as { from, to }, or null when the name has none.
function periodFromFileName(name) {
  const m = /(\d{4}-\d{2}-\d{2})-to-(\d{4}-\d{2}-\d{2})/.exec(String(name));
  return m && m[1] <= m[2] ? { from: m[1], to: m[2] } : null;
}

const api = {
  buildReport, lastDays, sessionFile, priceUsage, extractSessionData, scoresFrom, parseCsv, teamBoardFromCsv, periodFromFileName,
  fmt, projectShort, promptTurns,
};
if (typeof module === 'object' && module.exports) module.exports = api;
else globalThis.ClaudeSpendReport = api;
