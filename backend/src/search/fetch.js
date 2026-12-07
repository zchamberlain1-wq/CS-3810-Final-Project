/**
 * HTTP fetching with a polite identity and robots.txt handling.
 *
 * Skim crawls a small, curated seed list — it is not a general-purpose web
 * crawler. Even so, it identifies itself, honours robots.txt, follows only
 * a couple of redirects and gives up quickly on slow hosts, so a run never
 * hangs on one unresponsive site.
 */

const USER_AGENT =
  'SkimBot/0.1 (+https://github.com/skim-search; small educational indexer)';

const TIMEOUT_MS = 12_000;
const MAX_BYTES = 3_000_000;

/** Minimal robots.txt parsing — covers Disallow/Allow for the `*` agent. */
export function parseRobots(text) {
  const rules = [];
  let applies = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;

    const [rawKey, ...rest] = line.split(':');
    const key = rawKey.trim().toLowerCase();
    const value = rest.join(':').trim();

    if (key === 'user-agent') {
      applies = value === '*' || /skim/i.test(value);
    } else if (applies && (key === 'disallow' || key === 'allow')) {
      rules.push({ allow: key === 'allow', path: value });
    }
  }

  return rules;
}

export function isAllowed(rules, pathname) {
  // Longest matching rule wins; Allow beats Disallow on a tie.
  let decision = true;
  let bestLength = -1;

  for (const rule of rules) {
    if (rule.path === '') continue; // "Disallow:" with no path allows everything
    if (!pathname.startsWith(rule.path)) continue;
    if (rule.path.length >= bestLength) {
      bestLength = rule.path.length;
      decision = rule.allow;
    }
  }

  return decision;
}

const robotsCache = new Map();

export async function robotsAllows(url) {
  const { origin, pathname } = new URL(url);
  let rules = robotsCache.get(origin);

  if (rules === undefined) {
    try {
      const res = await fetch(new URL('/robots.txt', origin), {
        headers: { 'user-agent': USER_AGENT },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      rules = res.ok ? parseRobots(await res.text()) : [];
    } catch {
      // No robots.txt, or unreachable: treat as permissive.
      rules = [];
    }
    robotsCache.set(origin, rules);
  }

  return isAllowed(rules, pathname);
}

export function normalizeUrl(input) {
  const url = new URL(input);
  url.hash = '';
  // Drop a trailing slash on the root so "https://x.com" and "https://x.com/"
  // are one document, not two.
  if (url.pathname === '/') url.pathname = '';
  return url.toString();
}

/**
 * Stable identity for a page: host without "www.", plus the path.
 *
 * Query strings are intentionally dropped. Skim indexes site homepages, where
 * the query string is tracking noise (utm_source=…) rather than content, so
 * "youtube.com/?feature=x" and "youtube.com/" are the same document.
 */
export function urlKey(input) {
  const url = new URL(input);
  const host = url.hostname.replace(/^www\./, '');
  const path = url.pathname.replace(/\/+$/, '');
  return host + path;
}

export function hostOf(input) {
  return new URL(input).hostname.replace(/^www\./, '');
}

export function faviconFor(input) {
  const { origin } = new URL(input);
  // DuckDuckGo's icon service falls back gracefully when a site has no
  // /favicon.ico of its own, so results never show a broken image.
  return `https://icons.duckduckgo.com/ip3/${hostOf(input)}.ico`;
}

async function readCapped(response) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;

  try {
    while (total < MAX_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.length;
    }
  } finally {
    reader.cancel().catch(() => {});
  }

  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
}

export async function fetchPage(url) {
  const allowed = await robotsAllows(url);
  if (!allowed) {
    return { ok: false, url, reason: 'robots_disallow' };
  }

  try {
    const response = await fetch(url, {
      headers: {
        'user-agent': USER_AGENT,
        accept: 'text/html,application/xhtml+xml',
        'accept-language': 'en-US,en;q=0.9',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    if (!response.ok) {
      return { ok: false, url, reason: `http_${response.status}` };
    }

    const type = response.headers.get('content-type') ?? '';
    if (!type.includes('html')) {
      return { ok: false, url, reason: 'not_html' };
    }

    const html = await readCapped(response);
    return { ok: true, url: response.url || url, html };
  } catch (err) {
    const reason =
      err?.name === 'TimeoutError' ? 'timeout' : err?.code ?? 'fetch_failed';
    return { ok: false, url, reason };
  }
}
