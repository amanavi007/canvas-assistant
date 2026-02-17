# Canvas Quiz Monitor (Fast Alert)
Monitors Canvas and alerts you when a newly available quiz appears.

## What it does

- Polls Canvas every minute (or custom interval)
- Detects newly available quizzes that were not previously seen
- Sends a desktop notification
- Plays a macOS alert sound
- Can send instant phone push notifications via Telegram
- Optionally opens the quiz URL automatically

## Requirements

- Node.js 18+
- macOS (for built-in `afplay` command)
- Canvas login session (web mode) or Canvas API token (API mode)

## Setup

1. Install dependencies:
   ```bash
   npm install
   ```

2. (Recommended for web mode) install Playwright browser:
   ```bash
   npm run install:browser
   ```

3. Create env file:
   ```bash
   cp .env.example .env
   ```

4. Edit `.env` with one of the modes below.

### Mode A: Web mode (no token)

Use this if you cannot generate a Canvas API token.

- `MONITOR_MODE=web`
- `CANVAS_QUIZZES_PAGE_URL=https://school.instructure.com/courses/12345/quizzes`
- `POLL_INTERVAL_MS=60000`
- `OPEN_QUIZ_ON_ALERT=false`
- `BROWSER_HEADLESS=false`
- Optional Telegram phone push:
   - `TELEGRAM_BOT_TOKEN=...`
   - `TELEGRAM_CHAT_ID=...`

On first run, a browser window opens. Log into Canvas there once; session is saved to `.browser-profile`.

### Mode B: API mode

- `MONITOR_MODE=api`
- `CANVAS_BASE_URL=https://school.instructure.com`
- `CANVAS_API_TOKEN=...`
- `CANVAS_COURSE_IDS=12345,67890`
- `POLL_INTERVAL_MS=60000`
- `OPEN_QUIZ_ON_ALERT=false`
- Optional Telegram phone push:
   - `TELEGRAM_BOT_TOKEN=...`
   - `TELEGRAM_CHAT_ID=...`

## Telegram phone notifications (instant)

1. In Telegram, open `@BotFather` and run `/newbot`.
2. Copy the bot token into `TELEGRAM_BOT_TOKEN`.
3. Open your new bot and send it any message (like `hi`).
4. In browser, open:
    `https://api.telegram.org/bot<YOUR_BOT_TOKEN>/getUpdates`
5. Find your `chat.id` in the JSON and place it in `TELEGRAM_CHAT_ID`.

Now every new quiz detection sends a Telegram message to your phone.

## Run

```bash
npm start
```

Leave this running on your MacBook during class.

## Notes

- On first run, currently visible quizzes are treated as new and saved.
- State is stored in `.monitor-state.json`.
- Delete `.monitor-state.json` to reset detections.
- In web mode, browser session data is stored in `.browser-profile`.
