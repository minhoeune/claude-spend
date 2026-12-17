// Reads Claude Code's files from disk and builds the report with src/report.js.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { buildReport, sessionFile, priceUsage, extractSessionData } = require('./report');

function getClaudeDir() {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

// Splits on "\n" only, as the artifact does. readline also ends lines at U+2028 and U+2029 on Node 24,
// which JSON leaves raw inside strings, so it would cut such lines in two and drop them.
async function parseJSONLFile(filePath) {
  const lines = [];
  const add = line => {
    if (!line.trim()) return;
    try {
      lines.push(JSON.parse(line));
    } catch {
      // Skip malformed lines silently — user can't act on this
    }
  };
  let rest = '';
  for await (const chunk of fs.createReadStream(filePath, { encoding: 'utf-8' })) {
    const parts = chunk.split('\n'); // split the chunk only: a long line stays one growing string, not re-split
    parts[0] = rest + parts[0];
    rest = parts.pop();
    parts.forEach(add);
  }
  add(rest);
  return lines;
}

async function parseAllSessions() {
  const claudeDir = getClaudeDir();
  const projectsDir = path.join(claudeDir, 'projects');

  if (!fs.existsSync(claudeDir)) {
    return { sessions: [], dailyUsage: [], modelBreakdown: [], topPrompts: [], totals: {}, warnings: [{ type: 'missing-dir', message: 'Claude Code data directory not found at ' + claudeDir + '. Have you used Claude Code yet?' }] };
  }

  if (!fs.existsSync(projectsDir)) {
    return { sessions: [], dailyUsage: [], modelBreakdown: [], topPrompts: [], totals: {}, warnings: [{ type: 'no-projects', message: 'No project data found. Start a Claude Code conversation to generate usage data.' }] };
  }

  // Read history.jsonl for prompt display text
  const historyPath = path.join(claudeDir, 'history.jsonl');
  // It only names conversations, so go on without it if it cannot be read.
  const history = fs.existsSync(historyPath) ? await parseJSONLFile(historyPath).catch(() => []) : [];

  const files = [];
  for (const project of fs.readdirSync(projectsDir)) {
    let names;
    try {
      names = fs.readdirSync(path.join(projectsDir, project), { recursive: true });
    } catch {
      continue; // not a directory, or unreadable
    }
    for (const name of names) {
      const info = sessionFile([project, ...name.split(path.sep)]);
      const filePath = path.join(projectsDir, project, name);
      if (info) files.push({ ...info, path: name, read: () => parseJSONLFile(filePath) });
    }
  }

  return buildReport(files, history);
}

module.exports = { parseAllSessions, priceUsage, extractSessionData };
