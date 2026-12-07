/**
 * First-boot indexing.
 *
 * A fresh container has an empty database, so search would return nothing
 * until someone ran the crawler by hand. That makes "docker compose up" look
 * broken. Instead the server starts serving immediately and, if the index is
 * empty, crawls the seed list in the background: the UI is responsive at once
 * and results fill in as pages land.
 *
 * Set AUTO_CRAWL=off to disable (useful for tests, or when a crawl would be
 * unwanted traffic).
 */

import { indexStats, crawl } from './indexer.js';
import { SEEDS } from './seeds.js';
import { needsRebuild, clearRebuildFlag } from '../db.js';

let running = false;
let lastRun = null;

export function getIndexJobState() {
  return { running, lastRun };
}

export function startBackgroundIndex({ log = console.log } = {}) {
  if (process.env.AUTO_CRAWL === 'off' || process.env.AUTO_CRAWL === 'false') {
    log('  index:  auto-crawl disabled (AUTO_CRAWL=off)');
    return;
  }

  let stats;
  try {
    stats = indexStats();
  } catch {
    return;
  }

  // A schema migration can invalidate derived data (autocomplete tallies, for
  // example) without the documents themselves being stale. Re-crawl even
  // though the corpus looks populated.
  const rebuild = needsRebuild();
  if (rebuild) {
    log('  index:  derived data outdated after a schema change — re-crawling');
  }

  if (stats.documents > 0 && !rebuild) {
    log(`  index:  ${stats.documents} documents already indexed`);
    return;
  }

  if (running) return;
  running = true;

  // Matches the CLI default in crawl.js: a predictable corpus size rather than
  // "however many candidates happened to work". AUTO_CRAWL_TARGET=0 crawls all.
  const target = Math.max(
    0,
    Number.parseInt(process.env.AUTO_CRAWL_TARGET ?? '255', 10) || 0,
  );

  log(
    stats.documents === 0
      ? `  index:  empty — crawling up to ${target || SEEDS.length} pages in the background`
      : `  index:  re-indexing ${stats.documents} documents in the background`,
  );
  log('          (search returns results as pages are indexed)');

  const started = Date.now();

  crawl(SEEDS, {
    delayMs: 120,
    concurrency: 6,
    target,
    log: (msg) => log(`          ${msg}`),
  })
    .then((summary) => {
      lastRun = {
        ...summary,
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - started,
      };
      clearRebuildFlag();
      log(
        `  index:  ready — ${summary.indexed} of ${summary.crawled} pages in ` +
          `${(summary.durationMs / 1000).toFixed(1)}s`,
      );
    })
    .catch((err) => {
      lastRun = { error: err.message, finishedAt: new Date().toISOString() };
      log(`  index:  crawl failed: ${err.message}`);
    })
    .finally(() => {
      running = false;
    });
}
