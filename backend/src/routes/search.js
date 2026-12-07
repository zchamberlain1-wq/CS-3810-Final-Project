/**
 * Search API.
 *
 *   GET  /api/search?q=...&page=1&limit=10
 *   POST /api/click        record that a user visited a result
 *   GET  /api/index/stats  corpus size, for the statistics page
 *   GET  /api/suggest?q=   query completions
 */

import { Router } from 'express';
import { search } from '../search/rank.js';
import { logQuery, logClick } from '../search/querylog.js';
import { indexStats } from '../search/indexer.js';
import { getDb } from '../db.js';

const router = Router();

const MAX_LIMIT = 25;
const DEFAULT_LIMIT = 10;

function clampInt(value, fallback, min, max) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

router.get('/search', (req, res) => {
  const query = String(req.query.q ?? '').trim();
  const page = clampInt(req.query.page, 1, 1, 1000);
  const limit = clampInt(req.query.limit, DEFAULT_LIMIT, 1, MAX_LIMIT);
  const offset = (page - 1) * limit;

  if (!query) {
    return res.status(400).json({ error: 'missing_query' });
  }

  const outcome = search(query, { limit, offset });

  logQuery({
    query,
    resultCount: outcome.total,
    topResult: outcome.results[0]?.url ?? null,
    tookMs: outcome.tookMs,
  });

  res.json({
    query: outcome.query,
    terms: outcome.terms ?? [],
    page,
    limit,
    total: outcome.total,
    totalPages: Math.max(1, Math.ceil(outcome.total / limit)),
    tookMs: outcome.tookMs,
    results: outcome.results.map((r) => ({
      url: r.url,
      host: r.host,
      title: r.title,
      favicon: r.favicon,
      snippet: r.snippet,
      score: r.score,
    })),
    suggestions: outcome.suggestions,
    blockedBrand: outcome.blockedBrand ?? null,
  });
});

router.post('/click', (req, res) => {
  const { q, url } = req.body ?? {};
  if (!q || !url) return res.status(400).json({ error: 'missing_fields' });
  logClick(String(q), String(url));
  res.status(204).end();
});

router.get('/index/stats', (_req, res) => {
  res.json(indexStats());
});

/**
 * Completions from words already indexed — no external service.
 *
 * Reads surface_forms rather than postings, because postings hold stems:
 * typing "goog" must offer "google", not "googl". Ordered by how many
 * documents use the word, so common terms come first.
 */
router.get('/suggest', (req, res) => {
  const raw = String(req.query.q ?? '').trim().toLowerCase();
  if (raw.length < 2) return res.json({ suggestions: [] });

  // Complete the last word, not the whole string: typing "javascript tut"
  // should offer "tutorial", not words starting with "javascript tut".
  const parts = raw.split(/\s+/);
  const lastWord = parts[parts.length - 1];
  const prefix = parts.slice(0, -1);

  if (lastWord.length < 2) return res.json({ suggestions: [] });

  const rows = getDb()
    .prepare(
      `SELECT surface, SUM(doc_count) AS docs, SUM(occurrence) AS hits
         FROM surface_forms
        WHERE surface LIKE ?
        GROUP BY surface
        -- Rank by how often the word is used across the corpus. doc_count
        -- alone ties constantly on a small index, so occurrence is the signal
        -- that puts "javascript" above "javier".
        ORDER BY hits DESC, docs DESC, LENGTH(surface) ASC, surface ASC
        LIMIT 20`,
    )
    .all(`${lastWord}%`);

  // Drop tokens that are not words a person would type: things with digits
  // ("java4shell"), or long runs of junk characters the tokenizer kept.
  const completions = rows
    .map((r) => r.surface)
    .filter((word) => {
      if (/\d/.test(word)) return false;
      if (word.length > 30) return false;
      if (!/[aeiou]/.test(word)) return false;
      if (word === lastWord) return false;
      return true;
    })
    .slice(0, 8);

  // Rebuild the full query for each completion, so picking one replaces only
  // the word being typed.
  const suggestions = completions.map((word) =>
    [...prefix, word].join(' '),
  );

  res.json({ suggestions });
});

export default router;
