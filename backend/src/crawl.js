#!/usr/bin/env node
/**
 * Index the seed corpus.
 *
 *   npm run crawl                    # crawl until the default target is indexed
 *   npm run crawl -- --target=255    # index exactly 255 pages
 *   npm run crawl -- --only=youtube,wikipedia
 *   npm run crawl -- --reset         # wipe the index first
 *   npm run crawl -- --all           # ignore the target, try every seed
 *   npm run crawl -- --quiet
 *
 * Safe to re-run: pages are updated in place by url_key.
 */

import { initDatabase, getDatabasePath } from './db.js';
import { crawl, emptyIndex, indexStats } from './search/indexer.js';
import { SEEDS } from './search/seeds.js';

const args = process.argv.slice(2);
const quiet = args.includes('--quiet');
const reset = args.includes('--reset');
const all = args.includes('--all');
const onlyArg = args.find((a) => a.startsWith('--only='));
const targetArg = args.find((a) => a.startsWith('--target='));

// Default target keeps a crawl to a predictable size and runtime. Pass
// --target=0 (or --all) to crawl the whole seed list instead.
const DEFAULT_TARGET = 255;
const target = all
  ? 0
  : targetArg
    ? Math.max(0, Number.parseInt(targetArg.slice('--target='.length), 10) || 0)
    : DEFAULT_TARGET;

const log = quiet ? () => {} : (msg) => console.log(msg);

initDatabase();

let seeds = SEEDS;

if (onlyArg) {
  const wanted = onlyArg
    .slice('--only='.length)
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  seeds = SEEDS.filter((seed) => {
    const host = new URL(seed).hostname.replace(/^www\./, '');
    return wanted.some((w) => host === w || host.startsWith(`${w}.`) || host.includes(w));
  });

  if (seeds.length === 0) {
    console.error(`No seeds matched --only=${wanted.join(',')}`);
    process.exit(1);
  }
}

console.log(`Skim indexer`);
console.log(`  database: ${getDatabasePath()}`);
console.log(`  seeds:    ${seeds.length} candidates`);
console.log(`  target:   ${target > 0 ? `${target} pages` : 'all candidates'}`);
if (reset) {
  emptyIndex();
  console.log('  reset:    index cleared');
}
console.log('');

const started = Date.now();

const summary = await crawl(seeds, {
  delayMs: 120,
  concurrency: 6,
  target,
  log: (msg) => console.log(`  ${msg}`),
});

const elapsed = ((Date.now() - started) / 1000).toFixed(1);

const stats = indexStats();

console.log('');
console.log(`Crawled ${summary.crawled} candidates in ${elapsed}s`);
console.log(`  fetched successfully: ${summary.indexed}`);
console.log(`  documents stored:     ${stats.documents}`);
console.log(`  failed:               ${summary.failed}`);

if (summary.indexed !== stats.documents) {
  // Not an error: two seeds can redirect to one page, so successes and stored
  // documents legitimately differ.
  console.log(
    `  note: ${summary.indexed - stats.documents} success(es) landed on pages ` +
      `already indexed via another seed's redirect`,
  );
}

if (target > 0 && stats.documents < target) {
  console.log('');
  console.log(
    `  NOTE: reached ${stats.documents} of ${target} pages from ` +
      `${seeds.length} candidates.`,
  );
  console.log(`        Re-run with --all to try the remaining seeds.`);
}

const failed = summary.results.filter((r) => !r.ok);
if (failed.length) {
  const byReason = new Map();
  for (const f of failed) {
    byReason.set(f.reason, (byReason.get(f.reason) ?? 0) + 1);
  }
  console.log('  failures by reason:');
  for (const [reason, count] of [...byReason].sort((a, b) => b[1] - a[1])) {
    console.log(`    ${String(count).padStart(3)}  ${reason}`);
  }
}

console.log('');
console.log('Index now holds:');
console.log(`  documents:    ${stats.documents}`);
console.log(`  unique words: ${stats.uniqueWords}`);
console.log(`  unique terms: ${stats.uniqueTerms}`);
console.log(`  postings:     ${stats.postings}`);
