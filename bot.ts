#!/usr/bin/env node

import { readFileSync, writeFileSync } from 'fs';
import { execFileSync } from 'child_process';
import { BskyAgent, RichText } from '@atproto/api';

const config = {
  minScore: parseInt(process.env.MIN_SCORE || '100'),
  maxStoryAgeHours: parseFloat(process.env.MAX_STORY_AGE_HOURS || '12'),
  postIntervalMinutes: parseFloat(process.env.POST_INTERVAL_MINUTES || '15'),
  // How long a single run keeps drip-feeding before exiting. 0 = single pass.
  maxRunMinutes: parseFloat(process.env.MAX_RUN_MINUTES || '0'),
  dryRun: process.env.DRY_RUN === 'true',
  // Commit + push the state file after every post (used in CI)
  commitState: process.env.COMMIT_STATE === 'true',
  blueskyUsername: process.env.BLUESKY_USERNAME,
  blueskyPassword: process.env.BLUESKY_PASSWORD,
};

const MAX_CONSECUTIVE_POST_FAILURES = 3;
// Keep posted IDs a while beyond the age cutoff so nothing near the boundary is re-posted
const POSTED_RETENTION_MS = Math.max(config.maxStoryAgeHours, 24) * 2 * 60 * 60 * 1000;

interface Story {
  id: number;
  title: string;
  url: string;
  hnUrl: string;
  points: number;
  publishedAt: Date;
}

interface BotState {
  /** Legacy high-water mark: stories with id <= this are treated as already handled */
  lastStoryId?: number;
  /** Story ID -> ISO timestamp it was posted */
  posted: Record<string, string>;
  lastPostedAt?: string;
}

function log(message: string) {
  console.log(`[${new Date().toISOString()}] ${message}`);
}

// GitHub Actions annotations show up on the run summary
function warn(message: string) {
  log(message);
  if (process.env.GITHUB_ACTIONS) console.log(`::warning::${message}`);
}

function error(message: string) {
  log(message);
  if (process.env.GITHUB_ACTIONS) console.log(`::error::${message}`);
}

function sleep(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function retryWithBackoff<T>(
  operation: () => Promise<T>,
  maxAttempts: number,
  baseDelayMs: number,
  operationName: string
): Promise<T> {
  let lastError: Error;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await operation();
    } catch (err) {
      lastError = err as Error;
      log(`${operationName} failed (attempt ${attempt}/${maxAttempts}): ${lastError.message}`);

      if (attempt < maxAttempts) {
        const delay = baseDelayMs * Math.pow(2, attempt - 1);
        await sleep(delay);
      }
    }
  }

  throw lastError!;
}

function loadState(filepath: string): BotState {
  try {
    const raw = JSON.parse(readFileSync(filepath, 'utf8'));
    return { posted: {}, ...raw };
  } catch {
    log('No previous state found, starting from scratch');
    return { posted: {} };
  }
}

function saveState(filepath: string, state: BotState): void {
  // Prune old entries
  const cutoff = Date.now() - POSTED_RETENTION_MS;
  for (const [id, at] of Object.entries(state.posted)) {
    if (new Date(at).getTime() < cutoff) delete state.posted[id];
  }
  writeFileSync(filepath, JSON.stringify(state, null, 2) + '\n');
}

function commitState(filepath: string, message: string): void {
  const git = (...args: string[]) => execFileSync('git', args, { stdio: 'inherit' });
  git('add', filepath);
  try {
    execFileSync('git', ['diff', '--staged', '--quiet']);
    return; // nothing staged
  } catch {
    // diff --quiet exits non-zero when there are changes
  }
  git('commit', '-m', message);
  git('pull', '--rebase', '--quiet');
  git('push', '--quiet');
}

async function fetchStories(): Promise<Story[]> {
  const since = Math.floor((Date.now() - config.maxStoryAgeHours * 60 * 60 * 1000) / 1000);
  const params = new URLSearchParams({
    tags: 'story',
    numericFilters: `points>=${config.minScore},created_at_i>${since}`,
    hitsPerPage: '1000',
  });

  const response = await fetch(`https://hn.algolia.com/api/v1/search_by_date?${params}`, {
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(`Algolia fetch failed: ${response.status} ${response.statusText}`);
  }

  const data = await response.json();
  const stories: Story[] = [];

  for (const hit of data.hits || []) {
    const id = parseInt(hit.objectID);
    if (isNaN(id) || !hit.title) continue;
    const hnUrl = `https://news.ycombinator.com/item?id=${id}`;
    stories.push({
      id,
      title: hit.title,
      url: hit.url || hnUrl, // Ask HN etc. have no external URL
      hnUrl,
      points: hit.points,
      publishedAt: new Date(hit.created_at_i * 1000),
    });
  }

  return stories.sort((a, b) => a.publishedAt.getTime() - b.publishedAt.getTime()); // oldest first
}

async function postToBluesky(story: Story): Promise<void> {
  if (!config.blueskyUsername || !config.blueskyPassword) {
    throw new Error('Bluesky credentials not configured');
  }

  const agent = new BskyAgent({ service: 'https://bsky.social' });

  await agent.login({
    identifier: config.blueskyUsername,
    password: config.blueskyPassword,
  });

  const postText = `📰 ${story.title}

🔗 ${story.url}

💬 Discuss on HN`;

  const richText = new RichText({ text: postText });
  await richText.detectFacets(agent);

  // Manually add facet for "Discuss on HN" link (byte offsets)
  const discussText = 'Discuss on HN';
  const discussStart = postText.lastIndexOf(discussText);
  const encoder = new TextEncoder();
  const byteStart = encoder.encode(postText.slice(0, discussStart)).length;
  const byteEnd = byteStart + encoder.encode(discussText).length;

  if (!richText.facets) richText.facets = [];
  richText.facets.push({
    index: { byteStart, byteEnd },
    features: [{ $type: 'app.bsky.richtext.facet#link', uri: story.hnUrl }],
  });

  await agent.post({ text: richText.text, facets: richText.facets });
}

function isHandled(state: BotState, story: Story): boolean {
  return String(story.id) in state.posted || story.id <= (state.lastStoryId ?? 0);
}

type TickResult = 'posted' | 'idle' | 'fetch-failed' | 'post-failed' | 'commit-failed';

async function tick(state: BotState, stateFile: string): Promise<TickResult> {
  let stories: Story[];
  try {
    stories = await retryWithBackoff(fetchStories, 3, 2000, 'Fetching stories');
  } catch (err) {
    warn(`Could not fetch stories, will retry later: ${(err as Error).message}`);
    return 'fetch-failed';
  }

  const pending = stories.filter(s => !isHandled(state, s));
  log(`${stories.length} stories >= ${config.minScore} points in last ${config.maxStoryAgeHours}h, ${pending.length} not yet posted`);

  if (pending.length === 0) return 'idle';

  const story = pending[0];
  const ageHours = (Date.now() - story.publishedAt.getTime()) / 3_600_000;
  log(`Next: "${story.title}" (ID: ${story.id}, ${story.points} points, ${ageHours.toFixed(1)}h old)`);

  if (config.dryRun) {
    log('Dry run: not posting, state not updated');
    return 'posted';
  }

  try {
    await retryWithBackoff(() => postToBluesky(story), 3, 2000, 'Posting to Bluesky');
  } catch (err) {
    error(`Failed to post story ${story.id}: ${(err as Error).message}`);
    return 'post-failed';
  }
  log(`Post successful: "${story.title}" (ID: ${story.id})`);

  const now = new Date().toISOString();
  state.posted[String(story.id)] = now;
  state.lastPostedAt = now;
  saveState(stateFile, state);

  if (config.commitState) {
    try {
      commitState(stateFile, `Posted HN story ${story.id}`);
    } catch (err) {
      error(`Failed to commit state: ${(err as Error).message}`);
      return 'commit-failed';
    }
  }

  return 'posted';
}

async function main() {
  const startedAt = Date.now();
  const deadline = startedAt + config.maxRunMinutes * 60_000;
  const intervalMs = config.postIntervalMinutes * 60_000;

  log('Starting HN to Bluesky bot');
  log(`Config: minScore=${config.minScore}, maxAge=${config.maxStoryAgeHours}h, interval=${config.postIntervalMinutes}m, maxRun=${config.maxRunMinutes}m, dryRun=${config.dryRun}`);

  const stateFile = process.argv[2] || 'last-processed.json';
  const state = loadState(stateFile);

  // Respect spacing from a previous run's last post
  if (state.lastPostedAt && !config.dryRun) {
    const wait = new Date(state.lastPostedAt).getTime() + intervalMs - Date.now();
    if (wait > 0) {
      if (Date.now() + wait > deadline) {
        log('Previous post too recent and no time left in this run, exiting');
        return;
      }
      log(`Last post was recent, waiting ${Math.ceil(wait / 1000)}s`);
      await sleep(wait);
    }
  }

  let consecutivePostFailures = 0;
  let hadErrors = false;

  while (true) {
    const result = await tick(state, stateFile);

    if (result === 'post-failed') {
      hadErrors = true;
      if (++consecutivePostFailures >= MAX_CONSECUTIVE_POST_FAILURES) {
        error(`${consecutivePostFailures} consecutive post failures, giving up`);
        break;
      }
    } else {
      consecutivePostFailures = 0;
    }
    if (result === 'commit-failed') {
      // State can't be persisted; stop to avoid re-posting on the next run
      hadErrors = true;
      break;
    }

    if (config.dryRun || Date.now() + intervalMs > deadline) break;
    await sleep(intervalMs);
  }

  log('Done');
  if (hadErrors) process.exit(1);
}

main().catch(err => {
  error(`Unhandled error: ${err.message}`);
  process.exit(1);
});
