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

## Privacy

All data stays local. claude-spend reads files from `~/.claude/` (or `CLAUDE_CONFIG_DIR`) on your machine and serves a dashboard on 127.0.0.1 only. No data is sent anywhere.

## License

MIT
