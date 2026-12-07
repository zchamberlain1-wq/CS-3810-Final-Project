/**
 * Statistics API — the data behind step 5's admin page.
 *
 *   GET /api/stats/overview?days=30   traffic, top queries, failures
 *   GET /api/stats/recent?limit=50    the most recent searches
 */

import { Router } from 'express';
import { queryStats, recentQueries, lifetimeStats } from '../search/querylog.js';
import { indexStats } from '../search/indexer.js';
import { getDb } from '../db.js';

const router = Router();

router.get('/stats/overview', (req, res) => {
  const days = Math.min(Math.max(Number.parseInt(req.query.days, 10) || 30, 1), 365);
  const usage = queryStats({ days });

  const db = getDb();
  const failures = db
    .prepare(
      `SELECT url, host, fetch_status, indexed_at
         FROM documents
        WHERE fetch_status <> 'ok'
        ORDER BY indexed_at DESC`,
    )
    .all();

  const slowest = db
    .prepare(
      `SELECT query, took_ms, result_count, created_at
         FROM query_log
        WHERE normalized NOT LIKE 'click:%'
        ORDER BY took_ms DESC
        LIMIT 10`,
    )
    .all();

  res.json({
    ...usage,
    lifetime: lifetimeStats(),
    index: indexStats(),
    failures,
    slowestQueries: slowest,
  });
});

router.get('/stats/recent', (req, res) => {
  const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 50, 1), 200);
  res.json({ queries: recentQueries(limit) });
});

export default router;
