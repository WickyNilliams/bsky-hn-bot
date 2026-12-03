import { fetchStories } from './hn.ts';
import { PermanentPostError, postStory } from './bluesky.ts';
import { STATE_KEY, isHandled, markPosted, parseState, pruneState, selectNext } from './state.ts';

export interface Env {
  STATE: KVNamespace;
  MIN_SCORE: string;
  MAX_STORY_AGE_HOURS: string;
  POST_INTERVAL_MINUTES: string;
  DRY_RUN: string;
  BLUESKY_SERVICE: string;
  BLUESKY_USERNAME: string;
  BLUESKY_PASSWORD: string;
}

export async function run(env: Env, now = new Date()): Promise<void> {
  const minScore = parseInt(env.MIN_SCORE || '100');
  const maxAgeHours = parseFloat(env.MAX_STORY_AGE_HOURS || '12');
  const intervalMs = parseFloat(env.POST_INTERVAL_MINUTES || '15') * 60_000;
  const dryRun = env.DRY_RUN === 'true';
  // Keep posted IDs well beyond the age cutoff so nothing near the boundary is re-posted
  const retentionMs = Math.max(maxAgeHours, 24) * 2 * 3_600_000;

  const state = parseState(await env.STATE.get(STATE_KEY));

  // Guard against cron double-fires / manual triggers posting too close together.
  // 1 minute slack so the regular 15-min cron isn't skipped due to jitter.
  if (state.lastPostedAt && !dryRun) {
    const since = now.getTime() - new Date(state.lastPostedAt).getTime();
    if (since < intervalMs - 60_000) {
      console.log(`Last post ${Math.round(since / 1000)}s ago, skipping`);
      return;
    }
  }

  let stories;
  try {
    stories = await fetchStories(minScore, maxAgeHours, now.getTime());
  } catch (err) {
    // Source outage: nothing lost, next tick will catch up
    console.warn(`Could not fetch stories, will retry next tick: ${(err as Error).message}`);
    return;
  }

  const story = selectNext(state, stories);
  const pending = stories.filter(s => !isHandled(state, s)).length;
  console.log(`${stories.length} stories >= ${minScore} points in last ${maxAgeHours}h, ${pending} pending`);
  if (!story) return;

  const ageHours = (now.getTime() - story.publishedAt.getTime()) / 3_600_000;
  console.log(`Next: "${story.title}" (ID: ${story.id}, ${story.points} points, ${ageHours.toFixed(1)}h old)`);

  if (dryRun) {
    console.log('Dry run: not posting, state not updated');
    return;
  }

  try {
    const uri = await postStory(env.BLUESKY_SERVICE, env.BLUESKY_USERNAME, env.BLUESKY_PASSWORD, story);
    console.log(`Posted story ${story.id}: ${uri}`);
  } catch (err) {
    if (err instanceof PermanentPostError) {
      // Mark as handled so one bad story can't block the queue
      console.error(`Bluesky rejected story ${story.id}, skipping it: ${err.message}`);
      state.posted[String(story.id)] = now.toISOString();
      await env.STATE.put(STATE_KEY, JSON.stringify(pruneState(state, retentionMs, now.getTime())));
    }
    throw err; // surfaces as a failed invocation in Cloudflare logs
  }

  markPosted(state, story, now);
  await env.STATE.put(STATE_KEY, JSON.stringify(pruneState(state, retentionMs, now.getTime())));
}

export default {
  async scheduled(_controller: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
    await run(env);
  },
} satisfies ExportedHandler<Env>;
