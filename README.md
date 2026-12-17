# claude-spend

See where your Claude Code tokens go. One command, zero setup.

## Original project

This is a fork of [claude-spend](https://github.com/writetoaniketparihar-collab/claude-spend) by Aniket Parihar. Credit for the original tool goes to Aniket. This fork adds fixes to token and cost accounting, a claude.ai artifact version, and an opt-in leaderboard in that artifact.

## How does it look


<img width="1910" height="966" alt="Screenshot 2026-02-18 092727" src="https://github.com/user-attachments/assets/11cc7149-d4dd-4e44-a3a0-0b48e935b7bc" />

<img width="1906" height="966" alt="Screenshot 2026-02-18 093529" src="https://github.com/user-attachments/assets/537c3611-5794-41d2-864e-e368e6949812" />

<img width="1908" height="969" alt="Screenshot 2026-02-18 093647" src="https://github.com/user-attachments/assets/aaaa8ce5-2025-407d-8596-ea1965748691" />

<img width="1908" height="969" alt="Screenshot 2026-02-18 093647" src="https://github.com/user-attachments/assets/a9fde5e2-6e52-4bae-9b96-03655109aef6" />



## Install

```
npx -y github:minhoeune/claude-spend
```

That's it. Opens a dashboard in your browser. (`npx claude-spend` runs the original package, without this fork's changes.)

### As a Claude artifact

The same dashboard is also published as a claude.ai artifact, for people in the artifact owner's organization. Nothing needs to be installed. Open the artifact and choose the `projects` folder inside your `.claude` folder. On a Mac, press Cmd+Shift+G in the file picker, type `~/.claude/projects` and press Return. The page needs only that folder, so your settings and sign-in files stay out of it. Conversation names then come from the transcripts rather than `~/.claude/history.jsonl`; choosing the whole `.claude` folder still works. The browser reads the files in that tab and uploads nothing.

The artifact is published from `src/public/index.html` and `src/report.js`. After changing either file, publish the artifact again. The page detects where it runs: on `127.0.0.1` it loads data from the CLI, and anywhere else it shows the folder picker and the leaderboard.


## What it does

- Reads your local Claude Code session files (nothing leaves your machine)
- Shows token usage per conversation, per day, and per model, for all time or the last 30 days
- Surfaces insights like which prompts cost the most and usage patterns
- Estimates API-equivalent cost from Anthropic's published prices, including subagents, compaction calls, 5-minute and 1-hour cache writes, and fast mode. A model with no known price is flagged, not guessed. Subscription plans bill differently.


## Options

```
claude-spend --port 8080   # custom port (default: 3456)
claude-spend --no-open     # don't auto-open browser
```

claude-spend reads `~/.claude/` by default. If you set `CLAUDE_CONFIG_DIR` for Claude Code, it reads that directory instead.

## Leaderboard

The leaderboard is only in the artifact. It shows on the artifact's first page, before you choose a folder, and in the Leaderboard tab after. It ranks everyone who joins by tokens or estimated API cost over the last 30 days. There is no all-time view because Claude Code deletes transcripts after 30 days by default.

It uses your claude.ai sign-in, so there is no separate account. To join, you need Contributor access to the artifact, and you must choose your folder first so the page has your totals. Joining shares your claude.ai name, two numbers (tokens and cost for the last 30 days) and the time you last sent them, and nothing else. Your totals are sent again each time you choose your folder. Leaving deletes your entry.

Each entry counts only the Claude Code transcripts on the computer that sent it. Usage on other computers, claude.ai chats, cloud sessions and direct API use are not included. If you join from two computers, the entry shows whichever one sent its totals last. The Leaderboard tab lists these limits.

### Team usage from claude.ai analytics

The artifact's Leaderboard area also has a Team usage section built from the spend report that Team plan Owners can export in claude.ai (click your initials, then Analytics, then export the spend report under "How much is Claude costing?"). That report covers chats, Claude Code, Cowork and the Office add-ins for everyone on the plan, on every computer, which the opt-in leaderboard cannot.

Until a report is shared, anyone can upload the CSV to preview it. The preview stays in their browser tab. The timeframe comes from the dates claude.ai puts in the export's file name (for example `...-2026-09-12-to-2026-12-10.csv`). For a file without them, sharing asks for the first and last day it covers. The section shows the timeframe at the top. Only the artifact's owner and editors can share it, which saves each person's email, tokens, tokens per product, estimated API cost and net spend in the artifact for everyone who can open it, including people the report marks as no longer members. They can replace or remove it later.

Current members are shown by default. Clicking the People tile includes people the report marks as no longer members. They are saved with a shared report, so everyone who can open it can include them. Addresses with the same name before the @ on different domains count as one person, and the row lists every address. The page finds the report's columns by name: email, product, model, prompt, completion and cache tokens, web searches and net spend. Net spend is $0 when seats cover all usage, so the section also estimates an API-equivalent cost from each model's tokens, priced like the rest of the dashboard. Cache writes are priced at their 5-minute and 1-hour rates when the report splits them, and at the 5-minute rate when it does not. If a file is rejected, the error lists the columns it found.

## Privacy

The `npx` version sends none of your data anywhere; the page only loads its font from Google Fonts. It reads files from `~/.claude/` (or `CLAUDE_CONFIG_DIR`) on your machine and serves a dashboard on 127.0.0.1 only. The address it opens carries a random key that changes on every run, so other websites cannot read your data from it. Neither can other accounts on the same computer, unless they can see your programs' command lines: the key reaches the browser that way, and on a shared Linux machine other users can usually read it there.

The artifact reads your folder in the browser tab and uploads nothing. If you join its leaderboard, it saves only the two totals above and when you last sent them, under your claude.ai account. A shared team report saves each person's email, tokens, tokens per product, estimated cost and net spend from the admin's spend report, including former members. As with any shared artifact, its owner can see who opened it.

## License

MIT
