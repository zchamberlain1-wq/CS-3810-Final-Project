/**
 * Crawl the seed list and write the inverted index.
 *
 * Indexing is idempotent: a document is matched by url_key, its previous
 * postings are deleted, and the fresh ones are inserted. Re-running the crawl
 * therefore refreshes pages in place instead of duplicating them.
 */

import { getDb } from '../db.js';
import { fetchPage, urlKey, hostOf, faviconFor, normalizeUrl } from './fetch.js';
import { parsePage, buildSnippet } from './extract.js';
import { analyze, tokenize, stem } from './tokenize.js';

/** Count term frequencies for one field, and remember token positions. */
function fieldCounts(tokens) {
  const counts = new Map();
  const positions = new Map();

  tokens.forEach((token, index) => {
    counts.set(token, (counts.get(token) ?? 0) + 1);
    const list = positions.get(token);
    if (list) list.push(index);
    else positions.set(token, [index]);
  });

  return { counts, positions };
}

/**
 * Build the per-field term data for a document.
 *
 * Return value maps stemmed term -> { title, desc, body, positions }. Positions
 * are kept so phrase queries ("free videos") can check adjacency later.
 */
export function analyzeDocument({ title, description, text }) {
  const titleAnalysis = analyze(title);
  const descAnalysis = analyze(description);
  const bodyAnalysis = analyze(text);

  const titleData = fieldCounts(titleAnalysis.terms);
  const descData = fieldCounts(descAnalysis.terms);
  const bodyData = fieldCounts(bodyAnalysis.terms);

  // Map each stem back to the words that produced it, so autocomplete can
  // offer "google" rather than the stem "googl". `count` is how many times the
  // word appears, which is what ranks completions once doc_count ties.
  const surface = new Map();
  const collect = (pairs) => {
    for (const { surface: word, term } of pairs) {
      let entry = surface.get(term);
      if (!entry) {
        entry = new Map();
        surface.set(term, entry);
      }
      entry.set(word, (entry.get(word) ?? 0) + 1);
    }
  };
  collect(titleAnalysis.pairs);
  collect(descAnalysis.pairs);
  collect(bodyAnalysis.pairs);

  const merged = new Map();

  const add = (counts, positions, field) => {
    for (const [term, count] of counts) {
      let entry = merged.get(term);
      if (!entry) {
        entry = { title: 0, desc: 0, body: 0, positions: [] };
        merged.set(term, entry);
      }
      entry[field] = count;

      // Positions come from the body field only; title/description tokens
      // would need an offset scheme to stay comparable, which is not worth
      // the complexity while phrase boost is a nice-to-have.
      if (field === 'body' && positions.get(term)) {
        entry.positions = positions.get(term);
      }
    }
  };

  add(titleData.counts, titleData.positions, 'title');
  add(descData.counts, descData.positions, 'desc');
  add(bodyData.counts, bodyData.positions, 'body');

  return {
    terms: merged,
    surface,
    lengths: {
      title: titleAnalysis.terms.length,
      desc: descAnalysis.terms.length,
      body: bodyAnalysis.terms.length,
    },
  };
}

function indexOne(page, url) {
  const db = getDb();
  const key = urlKey(url);
  const host = hostOf(url);
  const now = new Date().toISOString();

  const { title, description, text, linkCount } = parsePage(page.html);
  const snippet = buildSnippet(text, []);
  const analyzed = analyzeDocument({ title, description, text });

  const existing = db
    .prepare('SELECT id FROM documents WHERE url_key = ?')
    .get(key);

  let docId;

  const record = {
    url_key: key,
    url: normalizeUrl(url),
    host,
    title,
    description,
    snippet,
    favicon: faviconFor(url),
    text,
    title_len: analyzed.lengths.title,
    desc_len: analyzed.lengths.desc,
    body_len: analyzed.lengths.body,
    link_count: linkCount,
    indexed_at: now,
  };

  if (existing) {
    docId = existing.id;
    // Withdraw this document's old surface-form tallies before its postings
    // are replaced, or doc_count would climb on every re-crawl.
    withdrawSurfaceForms(docId);
    db.prepare(
      `UPDATE documents SET
         url = ?, host = ?, title = ?, description = ?, snippet = ?,
         favicon = ?, text = ?, title_len = ?, desc_len = ?, body_len = ?,
         link_count = ?, indexed_at = ?, fetch_status = 'ok'
       WHERE id = ?`,
    ).run(
      record.url, record.host, record.title, record.description,
      record.snippet, record.favicon, record.text, record.title_len,
      record.desc_len, record.body_len, record.link_count,
      record.indexed_at, docId,
    );
    db.prepare('DELETE FROM postings WHERE doc_id = ?').run(docId);
  } else {
    const info = db
      .prepare(
        `INSERT INTO documents
           (url_key, url, host, title, description, snippet, favicon, text,
            title_len, desc_len, body_len, link_count, indexed_at, fetch_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ok')`,
      )
      .run(
        record.url_key, record.url, record.host, record.title,
        record.description, record.snippet, record.favicon, record.text,
        record.title_len, record.desc_len, record.body_len,
        record.link_count, record.indexed_at,
      );
    docId = Number(info.lastInsertRowid);
  }

  const insertPosting = db.prepare(
    `INSERT INTO postings (term, doc_id, title_tf, desc_tf, body_tf, positions)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );

  for (const [term, entry] of analyzed.terms) {
    insertPosting.run(
      term,
      docId,
      entry.title,
      entry.desc,
      entry.body,
      entry.positions.join(','),
    );
  }

  writeSurfaceForms(docId, analyzed.surface);

  return {
    url: record.url,
    urlKey: key,
    host,
    title,
    terms: analyzed.terms.size,
    bodyLength: analyzed.lengths.body,
  };
}

/**
 * Remove a document's previous contribution to surface_forms.
 *
 * The exact per-word counts for the previous version of the page are stored
 * on the documents row (surface_json), because they cannot be reconstructed
 * from postings: postings are keyed by stem, and several words can share one
 * stem ("search" and "searching" both stem to "search"). Without the stored
 * counts, occurrence totals would drift upward on every re-crawl.
 */
function withdrawSurfaceForms(docId) {
  const db = getDb();
  const row = db
    .prepare('SELECT surface_json FROM documents WHERE id = ?')
    .get(docId);

  if (!row?.surface_json) return;

  let previous;
  try {
    previous = JSON.parse(row.surface_json);
  } catch {
    return;
  }

  const update = db.prepare(
    `UPDATE surface_forms
        SET doc_count  = doc_count - 1,
            occurrence = occurrence - ?
      WHERE surface = ? AND stem = ?`,
  );

  for (const { word, term, count } of previous) {
    update.run(count, word, term);
  }
}

/**
 * Add a document's surface forms. Pairs with withdrawSurfaceForms so a
 * re-index leaves counts unchanged rather than accumulating.
 */
function writeSurfaceForms(docId, surface) {
  const db = getDb();
  const upsert = db.prepare(
    `INSERT INTO surface_forms (surface, stem, doc_count, occurrence)
     VALUES (?, ?, 1, ?)
     ON CONFLICT(surface, stem) DO UPDATE SET
       doc_count  = doc_count + 1,
       occurrence = occurrence + excluded.occurrence`,
  );

  const snapshot = [];

  for (const [term, words] of surface) {
    for (const [word, count] of words) {
      upsert.run(word, term, count);
      snapshot.push({ word, term, count });
    }
  }

  // Remember exactly what this page contributed, so the next re-index can
  // withdraw it precisely.
  db.prepare('UPDATE documents SET surface_json = ? WHERE id = ?').run(
    JSON.stringify(snapshot),
    docId,
  );

  // Drop anything that has fallen to zero so suggestions stay fresh.
  db.prepare('DELETE FROM surface_forms WHERE doc_count <= 0').run();
}

/**
 * Fetch and index one seed. Never throws: every failure becomes a result row,
 * so one bad site cannot abort a crawl.
 *
 * `admit` is consulted after the fetch but before anything is written. It
 * returns false when the target is already met, which is the only safe place
 * to check: indexOne writes to the database immediately, so a check made after
 * it returns would let extra documents slip past the target.
 */
async function crawlOne(seed, log, admit = () => true) {
  let url;
  try {
    url = normalizeUrl(seed);
  } catch {
    log(`skip ${seed} (invalid URL)`);
    return { url: seed, ok: false, reason: 'invalid_url' };
  }

  const t0 = Date.now();
  const page = await fetchPage(url);

  if (!page.ok) {
    // Record the failure so the admin view can show broken sources.
    recordFailure(url, page.reason);
    return { url, ok: false, reason: page.reason };
  }

  // Another worker may have reached the target while this fetch was in flight.
  if (!admit()) {
    return { url, ok: false, reason: 'target_reached', skipped: true };
  }

  try {
    const summary = indexOne(page, page.url || url);
    summary.fetchedMs = Date.now() - t0;
    // The final URL, not the requested one: a redirect decides which document
    // this becomes, and the caller dedupes on it.
    return { url: summary.url, urlKey: summary.urlKey, ok: true, ...summary };
  } catch (err) {
    recordFailure(url, 'index_error');
    return { url, ok: false, reason: 'index_error', error: err.message };
  }
}

/**
 * Crawl `seeds` and update the index.
 *
 * Concurrency is safe and polite here because every seed is a distinct domain:
 * the rule that matters is not hammering one host, and that holds with one
 * worker per host. `results` is in completion order, not seed order, because
 * workers race — only the counts are ordered guarantees.
 *
 * `target` is the number of successfully indexed pages to stop at; 0 means
 * crawl everything. Slots are reserved before writing so the total lands
 * exactly on target rather than overshooting by the number of in-flight
 * workers.
 */
export async function crawl(
  seeds,
  { delayMs = 150, concurrency = 6, target = 0, log = () => {} } = {},
) {
  const results = [];
  const started = Date.now();
  let next = 0;
  let succeeded = 0;

  // Distinct url_keys written this run. Two seeds can redirect to the same
  // page — earthobservatory.nasa.gov and science.nasa.gov/climate-change both
  // land on science.nasa.gov — and would otherwise consume two slots while
  // producing one document.
  const writtenKeys = new Set();

  // The seed list is deliberately longer than the target so failures can be
  // absorbed. Stopping at `target` successes keeps the corpus at a known size
  // instead of "however many happened to work today".
  const reachedTarget = () => target > 0 && succeeded >= target;

  // Reserve a slot for this worker, synchronously. Because indexOne writes to
  // the database as soon as it is called, the reservation has to happen before
  // the write — checking afterwards lets documents overshoot the target.
  const admit = () => {
    if (target > 0 && succeeded >= target) return false;
    succeeded++;
    return true;
  };

  const worker = async () => {
    while (!reachedTarget()) {
      const index = next++;
      if (index >= seeds.length) return;

      const seed = seeds[index];

      // Set by admit() during crawlOne, so the worker knows whether a slot was
      // consumed and can give it back if indexing failed.
      let reserved = false;
      const reserve = () => {
        reserved = admit();
        return reserved;
      };

      const result = await crawlOne(seed, log, reserve);

      if (result.skipped) return; // target met mid-flight, nothing written

      if (!result.ok && reserved) succeeded--; // failed: return the slot

      if (result.ok) {
        // A redirect onto a page already indexed this run leaves the document
        // count unchanged, so give that slot back too.
        const key = result.urlKey;
        if (key) {
          if (writtenKeys.has(key)) succeeded--;
          else writtenKeys.add(key);
        }
      }

      results.push(result);

      const label = result.ok
        ? `indexed: "${result.title.slice(0, 46)}" (${result.terms} terms)`
        : `failed: ${result.reason}`;
      const progress = target > 0 ? `${succeeded}/${target}` : `${results.length}`;
      log(`[${progress}] ${label}`);

      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    }
  };

  const workers = Array.from(
    { length: Math.max(1, Math.min(concurrency, seeds.length)) },
    () => worker(),
  );
  await Promise.all(workers);

  const ok = results.filter((r) => r?.ok).length;

  // `ok` counts successful fetches, which can exceed the number of documents:
  // two seeds that redirect to the same url_key both succeed but produce one
  // row. Report what is actually in the database so the target and the corpus
  // size never disagree.
  const stored = indexStats().documents;

  return {
    crawled: results.length,
    indexed: ok,
    documentsStored: stored,
    failed: results.length - ok,
    targetReached: target > 0 ? ok >= target : undefined,
    durationMs: Date.now() - started,
    results,
  };
}

function recordFailure(url, reason) {
  try {
    const db = getDb();
    const key = urlKey(url);
    db.prepare(
      `INSERT INTO documents
         (url_key, url, host, favicon, indexed_at, fetch_status)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(url_key) DO UPDATE SET
         fetch_status = excluded.fetch_status,
         indexed_at   = excluded.indexed_at`,
    ).run(
      key,
      normalizeUrl(url),
      hostOf(url),
      faviconFor(url),
      new Date().toISOString(),
      reason,
    );
  } catch {
    // Failure bookkeeping must never break a crawl.
  }
}

/** Which documents each term appears in — handy when debugging relevance. */
export function explainTerm(term) {
  const db = getDb();
  return db
    .prepare(
      `SELECT d.host, d.title, p.title_tf, p.desc_tf, p.body_tf
         FROM postings p JOIN documents d ON d.id = p.doc_id
        WHERE p.term = ?
        ORDER BY p.body_tf DESC`,
    )
    .all(stem(term));
}

export function emptyIndex() {
  const db = getDb();
  db.exec('DELETE FROM postings; DELETE FROM documents; DELETE FROM surface_forms;');
}

export function indexStats() {
  const db = getDb();
  const docs = db.prepare('SELECT COUNT(*) AS n FROM documents WHERE fetch_status = ?').get('ok');
  const terms = db.prepare('SELECT COUNT(DISTINCT term) AS n FROM postings').get();
  const postings = db.prepare('SELECT COUNT(*) AS n FROM postings').get();
  const failed = db.prepare('SELECT COUNT(*) AS n FROM documents WHERE fetch_status <> ?').get('ok');
  const words = db.prepare('SELECT COUNT(*) AS n FROM surface_forms').get();
  return {
    documents: docs.n,
    uniqueTerms: terms.n,
    postings: postings.n,
    failedDocuments: failed.n,
    uniqueWords: words.n,
  };
}

export { tokenize };
