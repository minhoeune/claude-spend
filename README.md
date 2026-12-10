# claude-spend

See where your Claude Code tokens go. One command, zero setup.

## Problem

 I've been using Claude Code every day for 3 months. I hit the usage limit almost daily, but had zero visibility into which prompts were eating my tokens. So I built claude-spend. One command, zero setup. 

## How does it look


<img width="1910" height="966" alt="Screenshot 2026-02-18 092727" src="https://github.com/user-attachments/assets/11cc7149-d4dd-4e44-a3a0-0b48e935b7bc" />

<img width="1906" height="966" alt="Screenshot 2026-02-18 093529" src="https://github.com/user-attachments/assets/537c3611-5794-41d2-864e-e368e6949812" />

<img width="1908" height="969" alt="Screenshot 2026-02-18 093647" src="https://github.com/user-attachments/assets/aaaa8ce5-2025-407d-8596-ea1965748691" />

<img width="1908" height="969" alt="Screenshot 2026-02-18 093647" src="https://github.com/user-attachments/assets/a9fde5e2-6e52-4bae-9b96-03655109aef6" />



## Install

```
npx claude-spend
```

That's it. Opens a dashboard in your browser.


## What it does

- Reads your local Claude Code session files (nothing leaves your machine)
- Shows token usage per conversation, per day, and per model
- Surfaces insights like which prompts cost the most and usage patterns
- Estimates API-equivalent cost from Anthropic's published prices, including subagents, 5-minute and 1-hour cache writes, and fast mode. A model with no known price is flagged, not guessed. Subscription plans bill differently.


## Options

```
claude-spend --port 8080   # custom port (default: 3456)
claude-spend --no-open     # don't auto-open browser
```

claude-spend reads `~/.claude/` by default. If you set `CLAUDE_CONFIG_DIR` for Claude Code, it reads that directory instead.

## Leaderboard

The Leaderboard tab ranks everyone who joins by tokens or estimated API cost over the last 30 days. There is no all-time view because Claude Code deletes transcripts after 30 days by default. Joining is opt-in. It sends a name and two numbers (tokens and cost for the last 30 days) and nothing else. Your totals are sent again each time you open the tab. Leaving deletes your entry.

Join with GitHub (the server confirms your login, so nobody else can use your name) or with a nickname (a key saved in `~/.claude-spend/` keeps the name yours).

### Hosting your own leaderboard

The leaderboard API is `api/leaderboard.mjs`, a Vercel Function that stores entries in Upstash Redis.

1. Import this repository into Vercel.
2. In the Vercel project, add **Upstash for Redis** from Storage (Marketplace) and connect it. This sets `KV_REST_API_URL` and `KV_REST_API_TOKEN`.
3. For GitHub sign-in, create an OAuth app at https://github.com/settings/applications/new. Any homepage and callback URL works, for example your Vercel URL. Select **Enable Device Flow**. Set its Client ID as `GITHUB_CLIENT_ID` in the Vercel project, then redeploy. Without it, people can still join with a nickname.
4. Set `LEADERBOARD_URL` in `src/leaderboard.js` to your deployment URL, for example `https://your-project.vercel.app`, and commit.

To test against another deployment without editing the code, set `CLAUDE_SPEND_LEADERBOARD_URL`.

## Privacy

All data stays local unless you join the leaderboard. claude-spend reads files from `~/.claude/` (or `CLAUDE_CONFIG_DIR`) on your machine and serves a dashboard on 127.0.0.1 only. If you join the leaderboard, it sends only your name and the two totals above.

## License

MIT
