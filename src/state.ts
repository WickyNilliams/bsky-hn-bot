import type { Story } from './hn.ts';

export interface BotState {
  /** Legacy high-water mark: stories with id <= this are treated as already handled */
  lastStoryId?: number;
  /** Story ID -> ISO timestamp it was posted (or skipped) */
  posted: Record<string, string>;
  lastPostedAt?: string;
}

export const STATE_KEY = 'state';

export function parseState(raw: string | null): BotState {
  if (!raw) return { posted: {} };
  return { posted: {}, ...JSON.parse(raw) };
}

/** Drop posted entries older than retentionMs, mutating and returning state */
export function pruneState(state: BotState, retentionMs: number, now = Date.now()): BotState {
  const cutoff = now - retentionMs;
  for (const [id, at] of Object.entries(state.posted)) {
    if (new Date(at).getTime() < cutoff) delete state.posted[id];
  }
  return state;
}

export function isHandled(state: BotState, story: Story): boolean {
  return String(story.id) in state.posted || story.id <= (state.lastStoryId ?? 0);
}

/** Oldest story not yet posted, or undefined. Expects stories sorted oldest first. */
export function selectNext(state: BotState, stories: Story[]): Story | undefined {
  return stories.find(s => !isHandled(state, s));
}

export function markPosted(state: BotState, story: Story, now = new Date()): void {
  const at = now.toISOString();
  state.posted[String(story.id)] = at;
  state.lastPostedAt = at;
}
