# bsky-hn-bot

A GitHub Actions bot that automatically posts high-scoring Hacker News stories to Bluesky, drip-fed one post every 15 minutes.

## How It Works

1. **Fetches** stories above the point threshold created in the last 12 hours from the [HN Algolia API](https://hn.algolia.com/api)
2. **Posts** the oldest not-yet-posted story to Bluesky with rich formatting and HN discussion link
3. **Tracks** posted story IDs in a JSON state file, committed and pushed after every post
4. **Waits** 15 minutes, then repeats, for up to 5.5 hours per run

GitHub's cron scheduler is best-effort and frequently drops runs, so rather than relying on it for spacing, each run drip-feeds for several hours itself. The workflow is scheduled hourly with a `concurrency` group, so a new run queues behind the current one and picks up where it left off. Spacing between posts is preserved across runs via `lastPostedAt`.

If the HN API is unavailable the bot logs a warning and retries on the next tick instead of failing the run.

## Features

 **Zero infrastructure costs** - runs entirely on GitHub Actions
- **Configurable thresholds** - set minimum story scores via environment variables
- **Age filtering** - skips stories older than 12 hours after downtime
- **Retry logic** - handles temporary failures gracefully
- **Dry run mode** - test safely without posting
- **Rich formatting**

## Post Format

```
📰 Amazing AI Breakthrough Announced

🔗 https://example.com/article

💬 [Discuss on HN](https://news.ycombinator.com/item?id=12345)
```

## Setup

### 1. Fork This Repository

Click the "Fork" button to create your own copy of this bot.

### 2. Configure Bluesky Credentials

In your fork, go to **Settings → Secrets and variables → Actions** and add:

- `BLUESKY_USERNAME`: Your Bluesky username (e.g. your email `whatever@example.ory`)
- `BLUESKY_PASSWORD`: An app password from your Bluesky account settings

### 3. Create Initial State File

Create `last-processed.json` in the repository root:

```json
{"posted": {}}
```

### 4. Customize Configuration (Optional)

Edit the `env` section in `.github/workflows/bot.yml`:

```yaml
env:
  MIN_SCORE: 100              # Only post stories with 100+ points
  MAX_STORY_AGE_HOURS: 12     # Skip stories older than 12 hours
  POST_INTERVAL_MINUTES: 15   # Spacing between posts
  MAX_RUN_MINUTES: 330        # How long each run keeps drip-feeding
  DRY_RUN: false              # Set to true for testing
```

### 5. Enable and Test

- Push your changes to activate the workflow
- Go to **Actions** tab to monitor runs
- Use **Run workflow** button for manual testing

## Local Development

```bash
# Install Node.js 22.6+ then:

# Test without posting
npm run dev

# Test with custom state
npm run test

# Run normally
npm start
```

## Configuration Reference

| Variable | Default | Description |
|----------|---------|-------------|
| `MIN_SCORE` | 100 | Minimum story points to post |
| `MAX_STORY_AGE_HOURS` | 12 | Skip stories created longer ago than this |
| `POST_INTERVAL_MINUTES` | 15 | Minimum spacing between posts |
| `MAX_RUN_MINUTES` | 0 | How long a run keeps drip-feeding (0 = single pass) |
| `COMMIT_STATE` | false | Commit and push the state file after each post |
| `DRY_RUN` | false | Test mode - no posting, single pass |

## Troubleshooting

**Bot not posting?**
- Check Actions tab for error logs
- Verify Bluesky credentials in repository secrets
- Ensure `last-processed.json` exists

**Want to pause the bot?**
- Go to Actions → "HN to Bluesky Bot" → "..." → "Disable workflow"

**Need to reset state?**
- Edit `last-processed.json` to remove entries from `posted`
- Or delete the file to start fresh (anything in the last 12h will be posted)

## Architecture

- **Runtime**: Node.js 22+ with experimental TypeScript support
- **Hosting**: GitHub Actions (free for public repos)
- **Data**: Simple JSON state file committed to git
- **Dependencies**: `@atproto/api`

## License

MIT
