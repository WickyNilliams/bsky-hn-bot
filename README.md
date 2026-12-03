# bsky-hn-bot

A Cloudflare Worker that posts high-scoring Hacker News stories to Bluesky, drip-fed one post every 15 minutes.

## How It Works

Every 15 minutes (cron trigger) the worker:

1. **Fetches** stories with at least `MIN_SCORE` points created in the last `MAX_STORY_AGE_HOURS` from the [HN Algolia API](https://hn.algolia.com/api)
2. **Posts** the oldest story not yet posted to Bluesky
3. **Records** the posted story ID in Workers KV

One post per invocation keeps posts evenly spaced. Posted IDs (rather than a single cursor) are tracked so stories that cross the points threshold late are still picked up. Entries are pruned after 48h.

Failure handling:

- **HN API down**: logs a warning and does nothing; the next tick catches up
- **Bluesky error (auth, 5xx, network)**: invocation fails, story is retried next tick
- **Bluesky rejects the post (400)**: story is marked handled so it can't block the queue
- **Double-fires / manual triggers**: skipped if the last post was less than `POST_INTERVAL_MINUTES` ago

Bluesky is called directly over XRPC rather than via `@atproto/api`, keeping CPU time well inside the free plan's 10ms limit.

## Post Format

```
📰 Amazing AI Breakthrough Announced

🔗 https://example.com/article

💬 Discuss on HN
```

The URL and "Discuss on HN" are link facets. If a post would exceed Bluesky's 300 grapheme limit, the displayed URL is shortened (it still links to the full URL), then the title is truncated.

## Setup

Requires Node.js 22.6+ and a Cloudflare account.

```bash
npm install
npx wrangler login

# Create the KV namespace, then put the printed id into wrangler.jsonc
npx wrangler kv namespace create STATE

# Bluesky credentials (use an app password)
npx wrangler secret put BLUESKY_USERNAME
npx wrangler secret put BLUESKY_PASSWORD

npm run deploy
```

### Migrating from the GitHub Actions version

The old workflow must be stopped first or both will post.

1. On GitHub, **Actions → HN to Bluesky Bot → ⋯ → Disable workflow**, and cancel any in-progress run
2. `git pull` so `last-processed.json` is current
3. Seed KV with it: `npx wrangler kv key put --remote --binding=STATE state --path=last-processed.json`
4. `npm run deploy`
5. Delete `last-processed.json` once the worker is posting

## Configuration

Set in `vars` in `wrangler.jsonc`:

| Variable | Default | Description |
|----------|---------|-------------|
| `MIN_SCORE` | 100 | Minimum story points to post |
| `MAX_STORY_AGE_HOURS` | 12 | Skip stories created longer ago than this |
| `POST_INTERVAL_MINUTES` | 15 | Minimum spacing between posts (match the cron) |
| `DRY_RUN` | false | Log what would be posted without posting or saving state |
| `BLUESKY_SERVICE` | https://bsky.social | PDS / entryway URL |

Secrets: `BLUESKY_USERNAME`, `BLUESKY_PASSWORD`.

## Development

```bash
npm test          # unit tests (node:test)
npm run typecheck

# Local worker with local KV; trigger a tick with:
#   curl localhost:8787/__scheduled
npm run dev -- --var DRY_RUN:true
```

For local runs, put credentials in `.dev.vars` (gitignored):

```
BLUESKY_USERNAME=...
BLUESKY_PASSWORD=...
```

## Operations

- **Logs**: Cloudflare dashboard → Workers → bsky-hn-bot → Logs (observability is enabled), or `npx wrangler tail`
- **Inspect state**: `npx wrangler kv key get --remote --binding=STATE state`
- **Pause**: remove the cron from `wrangler.jsonc` and redeploy, or disable the trigger in the dashboard

## License

MIT
