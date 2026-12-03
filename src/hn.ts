export interface Story {
  id: number;
  title: string;
  url: string;
  hnUrl: string;
  points: number;
  publishedAt: Date;
}

interface AlgoliaHit {
  objectID: string;
  title?: string;
  url?: string | null;
  points?: number;
  created_at_i: number;
}

/** Stories with >= minScore points created within maxAgeHours, oldest first */
export async function fetchStories(minScore: number, maxAgeHours: number, now = Date.now()): Promise<Story[]> {
  const since = Math.floor((now - maxAgeHours * 3_600_000) / 1000);
  const params = new URLSearchParams({
    tags: 'story',
    numericFilters: `points>=${minScore},created_at_i>${since}`,
    hitsPerPage: '1000',
  });

  const res = await fetch(`https://hn.algolia.com/api/v1/search_by_date?${params}`, {
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Algolia fetch failed: ${res.status} ${res.statusText}`);

  const data = (await res.json()) as { hits?: AlgoliaHit[] };
  return parseHits(data.hits ?? []);
}

export function parseHits(hits: AlgoliaHit[]): Story[] {
  const stories: Story[] = [];
  for (const hit of hits) {
    const id = parseInt(hit.objectID);
    if (isNaN(id) || !hit.title) continue;
    const hnUrl = `https://news.ycombinator.com/item?id=${id}`;
    stories.push({
      id,
      title: hit.title,
      url: hit.url || hnUrl, // Ask HN etc. have no external URL
      hnUrl,
      points: hit.points ?? 0,
      publishedAt: new Date(hit.created_at_i * 1000),
    });
  }
  return stories.sort((a, b) => a.publishedAt.getTime() - b.publishedAt.getTime());
}
