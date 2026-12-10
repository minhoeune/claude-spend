# claude-spend

See where your Claude Code tokens go. One command, zero setup.

## Original project

This is a fork of [claude-spend](https://github.com/writetoaniketparihar-collab/claude-spend) by Aniket Parihar. Credit for the original tool goes to Aniket. This fork adds fixes to token and cost accounting and an opt-in leaderboard.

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

Or sign in with GitHub at https://constellation-claude-spend.vercel.app. It shows the command and opens your dashboard once it is running.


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

The Leaderboard tab ranks everyone who joins by tokens or estimated API cost over the last 30 days. There is no all-time view because Claude Code deletes transcripts after 30 days by default.

To join, sign in at https://constellation-claude-spend.vercel.app with GitHub or a nickname. The site then opens your dashboard, which adds you to the leaderboard. Joining sends a name and two numbers (tokens and cost for the last 30 days) and nothing else. Your totals are sent again each time you open the Leaderboard tab. Leaving deletes your entry.

GitHub sign-in is verified, so nobody else can use your GitHub name. A nickname is held by a key saved in `~/.claude-spend/` on the computer where you first used it.

### Hosting your own leaderboard

The leaderboard API is `api/leaderboard.mjs`, a Vercel Function that stores entries in Upstash Redis.

1. Import this repository into Vercel.
2. In the Vercel project, add **Upstash for Redis** from Storage (Marketplace) and connect it. This sets `KV_REST_API_URL` and `KV_REST_API_TOKEN`.
3. For GitHub sign-in, create an OAuth app at https://github.com/settings/applications/new. Use your Vercel URL as the homepage and callback URL, and select **Enable Device Flow**. Set its Client ID as `GITHUB_CLIENT_ID` in the Vercel project, then redeploy. No client secret is needed: the website and the dashboard both sign in with a code entered at github.com/login/device, relayed by `api/auth.mjs`. Without it, people can still join the leaderboard with a nickname from their dashboard.
4. Set `LEADERBOARD_URL` in `src/leaderboard.js` to your deployment URL, for example `https://your-project.vercel.app`, and commit.

To test against another deployment without editing the code, set `CLAUDE_SPEND_LEADERBOARD_URL`.

## Privacy

All data stays local unless you join the leaderboard. claude-spend reads files from `~/.claude/` (or `CLAUDE_CONFIG_DIR`) on your machine and serves a dashboard on 127.0.0.1 only. If you join the leaderboard, it sends only your name and the two totals above.

## License

MIT
