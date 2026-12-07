/**
 * Relevance regression check.
 *
 * Run after any crawl or ranking change: `node check-relevance.mjs`
 * Verifies the sites a user would name still land first, and prints how many
 * documents the index holds.
 */
import { initDatabase } from './src/db.js';
import { indexStats } from './src/search/indexer.js';
import { search } from './src/search/rank.js';

initDatabase();

const stats = indexStats();
console.log(
  `Index: ${stats.documents} documents, ${stats.uniqueWords} words, ` +
    `${stats.postings} postings, ${stats.failedDocuments} failed sources`,
);
console.log('');

// Queries with an unambiguous right answer.
const EXPECTED = [
  ['Youtube', 'youtube.com'],
  ['Google', 'google.com'],
  ['github', 'github.com'],
  ['wikipedia', 'en.wikipedia.org'],
  ['spotify', 'open.spotify.com'],
  ['amazon', 'amazon.com'],
  ['espn', 'espn.com'],
  ['nasa', 'nasa.gov'],
  ['twitch', 'twitch.tv'],
  ['stripe', 'stripe.com'],
  ['duolingo', 'duolingo.com'],
  ['ikea', 'ikea.com'],
  ['khan academy', 'khanacademy.org'],
  ['bbc', 'bbc.com'],
  ['airbnb', 'airbnb.com'],
  ['netflix', 'netflix.com'],
  ['reddit', 'reddit.com'],
  ['tesla', 'tesla.com'],
  ['figma', 'figma.com'],
  ['nytimes', 'nytimes.com'],
];

let pass = 0;
const failures = [];

for (const [query, expectedHost] of EXPECTED) {
  const result = search(query, { limit: 3 });
  const top = result.results[0];
  const topHost = top?.host ?? '(none)';

  if (topHost === expectedHost) {
    pass++;
    console.log(`  PASS  ${query.padEnd(16)} -> ${topHost}`);
  } else {
    // Distinguish a ranking bug from a coverage gap: if the expected host is
    // not indexed at all, the engine cannot possibly return it.
    const blocked = result.blockedBrand;
    const note = blocked
      ? `not indexed (${blocked.reason})`
      : 'INDEXED BUT LOST — ranking bug';
    failures.push({ query, expectedHost, topHost, note });
    console.log(
      `  MISS  ${query.padEnd(16)} -> ${topHost.padEnd(20)} ${note}`,
    );
  }
}

console.log('');
console.log(`Returned the named site first: ${pass}/${EXPECTED.length}`);

const rankingBugs = failures.filter((f) => f.note.includes('ranking'));
if (rankingBugs.length === 0) {
  console.log('No ranking bugs: every miss is a site the crawler could not fetch.');
} else {
  console.log('');
  console.log('RANKING BUGS (expected site is indexed but not first):');
  for (const f of rankingBugs) {
    console.log(`  ${f.query}: wanted ${f.expectedHost}, got ${f.topHost}`);
    for (const r of search(f.query, { limit: 3 }).results) {
      console.log(`      ${r.host} ${r.score} ${JSON.stringify(r.reasons)}`);
    }
  }
}

console.log('');
console.log('Broad queries:');
for (const q of ['news', 'javascript', 'video', 'music', 'travel', 'shopping']) {
  const r = search(q, { limit: 3 });
  console.log(
    `  ${q.padEnd(12)} ${String(r.total).padStart(3)} results, ${r.tookMs}ms: ` +
      r.results.map((x) => x.host).join(', '),
  );
}
