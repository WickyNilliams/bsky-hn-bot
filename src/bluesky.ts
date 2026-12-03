// Minimal Bluesky client over raw XRPC. Avoids @atproto/api to stay well
// inside the Workers free plan's 10ms CPU budget.

import type { Story } from './hn.ts';

export const MAX_GRAPHEMES = 300;
const DISPLAY_URL_MAX = 40;

interface Facet {
  index: { byteStart: number; byteEnd: number };
  features: { $type: 'app.bsky.richtext.facet#link'; uri: string }[];
}

export interface Post {
  text: string;
  facets: Facet[];
}

/** HTTP 4xx from Bluesky other than auth/rate-limit: retrying won't help */
export class PermanentPostError extends Error {}

const segmenter = new Intl.Segmenter();
function graphemes(s: string): string[] {
  return Array.from(segmenter.segment(s), seg => seg.segment);
}
function graphemeLength(s: string): number {
  return graphemes(s).length;
}

/** Display form of a URL: no scheme/www, truncated with an ellipsis */
export function displayUrl(url: string, max = DISPLAY_URL_MAX): string {
  const short = url.replace(/^https?:\/\//, '').replace(/^www\./, '');
  const g = graphemes(short);
  return g.length <= max ? short : g.slice(0, max - 1).join('') + '…';
}

/**
 * Builds post text + link facets:
 *
 *   📰 {title}
 *
 *   🔗 {url}
 *
 *   💬 Discuss on HN
 *
 * If over the 300 grapheme limit, the displayed URL is shortened first
 * (the facet still links the full URL), then the title is truncated.
 */
export function buildPost(story: Story): Post {
  const discuss = 'Discuss on HN';
  const render = (title: string, urlText: string) => `📰 ${title}\n\n🔗 ${urlText}\n\n💬 ${discuss}`;

  let title = story.title;
  let urlText = story.url;

  if (graphemeLength(render(title, urlText)) > MAX_GRAPHEMES) {
    urlText = displayUrl(story.url);
  }
  const overflow = graphemeLength(render(title, urlText)) - MAX_GRAPHEMES;
  if (overflow > 0) {
    const g = graphemes(title);
    title = g.slice(0, Math.max(0, g.length - overflow - 1)).join('').trimEnd() + '…';
  }

  const text = render(title, urlText);
  const enc = new TextEncoder();
  const facetFor = (needle: string, uri: string, from: number): Facet => {
    const start = text.indexOf(needle, from);
    const byteStart = enc.encode(text.slice(0, start)).length;
    return {
      index: { byteStart, byteEnd: byteStart + enc.encode(needle).length },
      features: [{ $type: 'app.bsky.richtext.facet#link', uri }],
    };
  };

  const urlFrom = text.indexOf('🔗 ');
  return {
    text,
    facets: [facetFor(urlText, story.url, urlFrom), facetFor(discuss, story.hnUrl, text.lastIndexOf(discuss))],
  };
}

async function xrpc<T>(service: string, method: string, body: unknown, token?: string, canBePermanent = false): Promise<T> {
  const res = await fetch(`${service}/xrpc/${method}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    const msg = `${method} failed: ${res.status} ${detail.slice(0, 300)}`;
    const permanent = canBePermanent && (res.status === 400 || res.status === 413 || res.status === 422);
    throw permanent ? new PermanentPostError(msg) : new Error(msg);
  }
  return res.json() as Promise<T>;
}

export async function postStory(
  service: string,
  identifier: string,
  password: string,
  story: Story
): Promise<string> {
  const session = await xrpc<{ did: string; accessJwt: string }>(
    service,
    'com.atproto.server.createSession',
    { identifier, password }
  );

  const { text, facets } = buildPost(story);
  const result = await xrpc<{ uri: string }>(
    service,
    'com.atproto.repo.createRecord',
    {
      repo: session.did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text,
        facets,
        createdAt: new Date().toISOString(),
      },
    },
    session.accessJwt,
    true // a rejected record (e.g. invalid content) won't succeed on retry
  );
  return result.uri;
}
