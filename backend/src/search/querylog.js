/**
 * Query logging — the data behind step 5's statistics page and the admin's
 * only real view of what users are actually asking for.
 *
 * Logging must never break a search, so every write is best-effort.
 */

import { getDb } from '../db.js';

const MAX_RESULTS_MEMO = new Set();

export function normalizeQuery(query) {
  return String(query ?? '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function logQuery({ query, resultCount, topResult, tookMs, kind = 'search' }) {
  try {
    getDb()
      .prepare(
        `INSERT INTO query_log (query, normalized, result_count, top_result, took_ms, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        String(query ?? '').slice(0, 500),
        `${kind}:${normalizeQuery(query).slice(0, 500)}`,
        resultCount,
        topResult ? String(topResult).slice(0, 300) : null,
        tookMs,
        new Date().toISOString(),
      );
  } catch {
    // Never let analytics take down a search.
  }
}

/** A click is counted as a separate row so searches and clicks stay distinct. */
export function logClick(query, url) {
  logQuery({ query, resultCount: 1, topResult: url, tookMs: 0, kind: 'click' });
}

export function queryStats({ days = 30 } = {}) {
  const db = getDb();
  const since = new Date(Date.now() - days * 86_400_000).toISOString();

  const totals = db
    .prepare(
      `SELECT
         COUNT(*)                                              AS total,
         SUM(CASE WHEN normalized LIKE 'click:%' THEN 1 ELSE 0 END) AS clicks,
         SUM(CASE WHEN result_count = 0 AND normalized NOT LIKE 'click:%' THEN 1 ELSE 0 END) AS zero_results,
         AVG(CASE WHEN normalized NOT LIKE 'click:%' THEN took_ms END) AS avg_ms
       FROM query_log
       WHERE created_at >= ?`,
    )
    .get(since);

  // UTC midnight, not local: created_at is written in UTC, so measuring "today"
  // from local midnight would shift the window by the machine's offset and
  // disagree with the per-day buckets below.
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const searchesToday = db
    .prepare(
      `SELECT COUNT(*) AS n FROM query_log
        WHERE created_at >= ? AND normalized NOT LIKE 'click:%'`,
    )
    .get(today.toISOString()).n;

  const topQueries = db
    .prepare(
      `SELECT query, COUNT(*) AS count
         FROM query_log
        WHERE created_at >= ? AND normalized NOT LIKE 'click:%'
        GROUP BY normalized
        ORDER BY count DESC, query ASC
        LIMIT 15`,
    )
    .all(since);

  const zeroResultQueries = db
    .prepare(
      `SELECT query, COUNT(*) AS count
         FROM query_log
        WHERE created_at >= ? AND result_count = 0
          AND normalized NOT LIKE 'click:%'
        GROUP BY normalized
        ORDER BY count DESC, query ASC
        LIMIT 15`,
    )
    .all(since);

  const topResults = db
    .prepare(
      `SELECT top_result AS url, COUNT(*) AS count
         FROM query_log
        WHERE created_at >= ? AND top_result IS NOT NULL
          AND normalized NOT LIKE 'click:%'
        GROUP BY top_result
        ORDER BY count DESC
        LIMIT 10`,
    )
    .all(since);

  const daily = db
    .prepare(
      // SUBSTR, not DATE(): DATE() converts to the host's local timezone, which
      // moves late-evening UTC searches onto the following day. The stored value
      // is always ISO-8601 UTC, so its first ten characters are the UTC date.
      `SELECT SUBSTR(created_at, 1, 10) AS day, COUNT(*) AS searches
         FROM query_log
        WHERE created_at >= ?
          AND normalized NOT LIKE 'click:%'
        GROUP BY day
        ORDER BY day ASC`,
    )
    .all(since);

  return {
    windowDays: days,
    totalSearches: (totals.total ?? 0) - (totals.clicks ?? 0),
    totalClicks: totals.clicks ?? 0,
    zeroResultSearches: totals.zero_results ?? 0,
    searchesToday,
    averageMs: totals.avg_ms ? Number(totals.avg_ms.toFixed(2)) : 0,
    topQueries,
    zeroResultQueries,
    topResults,
    daily: fillGaps(daily, days),
  };
}

/**
 * Every day in the window gets a row, zero if nothing happened.
 *
 * SQLite only returns days that have searches. A chart drawn from that would
 * squeeze a quiet day out of existence and make a flat week look busy, so the
 * missing days are filled here.
 */
function fillGaps(rows, days) {
  const counts = new Map(rows.map((r) => [r.day, r.searches]));
  const filled = [];

  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);

  for (let i = days - 1; i >= 0; i--) {
    const date = new Date(today);
    date.setUTCDate(date.getUTCDate() - i);
    const key = date.toISOString().slice(0, 10);
    filled.push({ day: key, searches: counts.get(key) ?? 0 });
  }

  return filled;
}

/**
 * Lifetime usage figures, independent of the reporting window.
 * Answers "how much has this engine been used at all".
 */
export function lifetimeStats() {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT
         COUNT(*) AS searches,
         SUM(CASE WHEN result_count > 0 THEN 1 ELSE 0 END) AS with_results,
         SUM(CASE WHEN result_count = 0 THEN 1 ELSE 0 END) AS without_results
       FROM query_log
       WHERE normalized NOT LIKE 'click:%'`,
    )
    .get();

  const searches = row.searches ?? 0;

  return {
    searches,
    withResults: row.with_results ?? 0,
    withoutResults: row.without_results ?? 0,
    successRate:
      searches > 0
        ? Number((((row.with_results ?? 0) / searches) * 100).toFixed(1))
        : 0,
    firstSearchAt:
      db.prepare('SELECT MIN(created_at) AS t FROM query_log').get()?.t ?? null,
  };
}

export function recentQueries(limit = 50) {
  return getDb()
    .prepare(
      `SELECT id, query, result_count, top_result, took_ms, created_at
         FROM query_log
        WHERE normalized NOT LIKE 'click:%'
        ORDER BY id DESC
        LIMIT ?`,
    )
    .all(limit);
}
