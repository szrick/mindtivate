// Backup research source for stage 1: Reddit's own public JSON listings
// (https://www.reddit.com/r/<sub>/new.json), read without logging in.
// No app, approval, or account needed — the same read-only data a browser
// sees when it visits the subreddit.
//
// Only used when Arctic Shift (scripts/lib/arcticshift.mjs) is failing,
// because Arctic Shift is still the primary source: it has no tight
// per-minute limit, while Reddit's logged-out limit is low and Reddit may
// refuse requests from cloud servers (GitHub Actions runners included)
// outright. If that happens, every call here fails and stage 1 fails the
// same way it did before this file existed — nothing gets worse.
//
// Returns posts in the same shape arcticshift.mjs does (id, title,
// selftext, score, num_comments, created_utc, subreddit, author), so the
// caller can treat both sources the same.

const API_BASE = 'https://www.reddit.com';

// Reddit asks logged-out clients to keep to a modest request rate. A pause
// before every request keeps a full 40-subreddit scan to a few minutes
// while staying well under that.
const MIN_GAP_MS = 6000;
let lastRequestAt = 0;

async function throttle() {
  const wait = lastRequestAt + MIN_GAP_MS - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastRequestAt = Date.now();
}

function userAgent() {
  return process.env.REDDIT_USER_AGENT || 'mindtivate-research/0.1 (read-only research script)';
}

async function redditGet(path, params, { retryOn429 = true } = {}) {
  const url = new URL(`${API_BASE}${path}`);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
  }
  await throttle();
  const res = await fetch(url, {
    headers: { 'User-Agent': userAgent(), Accept: 'application/json' },
    redirect: 'follow',
  });
  if (res.status === 429 && retryOn429) {
    const retryAfter = Number(res.headers.get('retry-after')) || 30;
    await new Promise((resolve) => setTimeout(resolve, Math.min(retryAfter, 60) * 1000));
    return redditGet(path, params, { retryOn429: false });
  }
  if (!res.ok) {
    const body = (await res.text()).slice(0, 200);
    throw new Error(`Reddit GET ${path} failed: ${res.status} ${body}`);
  }
  const contentType = res.headers.get('content-type') ?? '';
  if (!contentType.includes('json')) {
    // A block page or login wall comes back as HTML with a 200.
    throw new Error(`Reddit GET ${path} returned ${contentType || 'no content type'}, not JSON (likely blocked)`);
  }
  const json = await res.json();
  const children = json?.data?.children ?? [];
  return children
    .filter((child) => child?.kind === 't3' && child.data)
    .map(({ data }) => ({
      id: data.id,
      title: data.title,
      selftext: data.selftext ?? '',
      score: data.score,
      num_comments: data.num_comments,
      created_utc: data.created_utc,
      subreddit: data.subreddit,
      author: data.author,
    }));
}

/**
 * Newest posts in a subreddit (Reddit caps a listing page at 100).
 */
export async function fetchSubredditPostsPublic(subreddit, { limit = 100 } = {}) {
  return redditGet(`/r/${encodeURIComponent(subreddit)}/new.json`, {
    limit: Math.min(limit, 100),
    raw_json: 1,
  });
}

/**
 * Keyword search within a subreddit, newest first.
 */
export async function searchSubredditPublic(subreddit, query, { limit = 100 } = {}) {
  return redditGet(`/r/${encodeURIComponent(subreddit)}/search.json`, {
    q: query,
    restrict_sr: 1,
    sort: 'new',
    limit: Math.min(limit, 100),
    raw_json: 1,
  });
}
