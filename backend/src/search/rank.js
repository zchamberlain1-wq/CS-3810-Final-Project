/**
 * Query scoring.
 *
 * Base score is BM25 (the algorithm behind Lucene/Elasticsearch defaults),
 * applied per field with different weights, then adjusted by a handful of
 * explicit signals:
 *
 *   field weights   a term in the title says more about a page than the same
 *                   term buried in body text
 *   domain match    "youtube" should reach youtube.com. Without this, a page
 *                   that merely mentions YouTube can outrank YouTube itself,
 *                   which is the classic failure for navigational queries.
 *   exact title     the whole query equals the title
 *   phrase          query words appear adjacent, in order
 *
 * Every contribution is returned separately so the UI (and step 5's admin
 * view) can explain why a result ranked where it did.
 */

import { getDb } from '../db.js';
import { analyze, stem } from './tokenize.js';
import { buildSnippet } from './extract.js';

const K1 = 1.2; // term-frequency saturation
const B = 0.75; // length-normalisation strength

const FIELD_WEIGHTS = { title: 3.0, desc: 2.0, body: 1.0 };

const DOMAIN_MATCH_BOOST = 12.0;
const EXACT_TITLE_BOOST = 4.0;
const PHRASE_BOOST = 1.5;
const ALL_TERMS_BOOST = 2.0;

/**
 * IDF across the *live* index rather than a stored value, so adding a page
 * immediately changes how rare every other term is. The +1 inside the log
 * keeps the value positive for terms that appear in most documents.
 */
function idf(docFreq, docCount) {
  return Math.log(1 + (docCount - docFreq + 0.5) / (docFreq + 0.5));
}

function bm25Term(tf, length, avgLength, termIdf) {
  if (tf <= 0) return 0;
  const norm = length > 0 ? length / Math.max(avgLength, 1) : 1;
  return termIdf * ((tf * (K1 + 1)) / (tf + K1 * (1 - B + B * norm)));
}

/**
 * Score a page's fields for one stemmed term.
 * Summing per field (rather than merging counts) is what lets a title hit
 * outweigh a body hit.
 */
function scoreTerm(row, termIdf, lengths, avgLengths) {
  return (
    FIELD_WEIGHTS.title *
      bm25Term(row.title_tf, lengths.title, avgLengths.title, termIdf) +
    FIELD_WEIGHTS.desc *
      bm25Term(row.desc_tf, lengths.desc, avgLengths.desc, termIdf) +
    FIELD_WEIGHTS.body *
      bm25Term(row.body_tf, lengths.body, avgLengths.body, termIdf)
  );
}

/**
 * Does a query term name the site itself? "youtube" -> youtube.com
 *
 * The tiering matters once the corpus is large. A bare brand match treats
 * pages.github.com and github.com identically, so a content-heavy subdomain
 * can outrank the site the user actually named. Returning a graded score keeps
 * the real site ahead:
 *
 *   1.00  the host's own name matches            github.com
 *   0.60  a "www"-like prefix on that same name  www.github.com
 *   0.35  some other subdomain of that brand     pages.github.com
 */
function domainMatchScore(queryTerms, host) {
  const labels = host.split('.');
  const isSubdomain = labels.length >= 3;

  // The registerable-ish label: github.com -> "github", en.wikipedia.org -> "wikipedia"
  const brand = labels.length >= 2 ? labels[labels.length - 2] : labels[0];
  const brandStem = stem(brand.toLowerCase());

  let strength = 0;
  for (const term of queryTerms) {
    if (term === brandStem) {
      strength = 1;
      break;
    }
    if (brandStem.startsWith(term) && term.length >= 3) {
      strength = Math.max(strength, 0.5);
    }
  }

  if (strength === 0) return 0;

  if (!isSubdomain) return strength;

  // Subdomains that only pick a locale or a device still mean "the site":
  // en.wikipedia.org is Wikipedia's English home page, not a sub-page of it.
  // Recognising those keeps a real homepage from being penalised.
  const sub = labels.slice(0, -2).join('.');
  const isLocaleOrSurface =
    /^(www|m|mobile)$/.test(sub) ||
    /^[a-z]{2,3}(-[a-z]{2,4})?$/.test(sub) ||
    /^(en|www\.en|m\.en)$/.test(sub);

  return strength * (isLocaleOrSurface ? 0.85 : 0.35);
}

function phrasePresent(positionsCsv, phrasePositions) {
  if (!positionsCsv || phrasePositions.length < 2) return false;
  const positions = new Set(positionsCsv.split(',').map(Number));
  const start = phrasePositions[0];
  // True if the first term sits immediately before the second, repeating.
  for (const p of positions) {
    let ok = true;
    for (let i = 1; i < phrasePositions.length; i++) {
      if (!positions.has(p + i - start)) { ok = false; break; }
    }
    if (ok) return true;
  }
  return false;
}

const EMPTY = {
  query: '',
  total: 0,
  tookMs: 0,
  results: [],
  suggestions: [],
};

/**
 * Run a query. Returns scored, ordered results plus the timing the stats page
 * needs.
 */
export function search(rawQuery, { limit = 10, offset = 0 } = {}) {
  const started = performance.now();
  const db = getDb();

  const query = String(rawQuery ?? '').trim();
  if (!query) return { ...EMPTY, query };

  const { terms: rawTerms, tokens } = analyze(query);
  if (rawTerms.length === 0) {
    // Everything was a stopword ("the and of"): fall back to the raw words so
    // the user gets *something* rather than a silent empty page.
    const fallback = tokens.filter((t) => t.length > 1).map(stem);
    if (fallback.length === 0) return { ...EMPTY, query };
    rawTerms.push(...fallback);
  }

  // Dedupe while keeping order; weight repeats slightly by counting them.
  const termWeights = new Map();
  for (const term of rawTerms) {
    termWeights.set(term, (termWeights.get(term) ?? 0) + 1);
  }
  const distinctTerms = [...termWeights.keys()];

  const docCount = db
    .prepare("SELECT COUNT(*) AS n FROM documents WHERE fetch_status = 'ok'")
    .get().n;

  if (docCount === 0) {
    return { ...EMPTY, query, tookMs: performance.now() - started };
  }

  const placeholders = distinctTerms.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT p.term, p.doc_id, p.title_tf, p.desc_tf, p.body_tf, p.positions
         FROM postings p
        WHERE p.term IN (${placeholders})`,
    )
    .all(...distinctTerms);

  // Document frequencies, for IDF.
  const docFreq = new Map();
  for (const row of rows) {
    docFreq.set(row.term, (docFreq.get(row.term) ?? 0) + 1);
  }

  // Averages for length normalisation.
  const avgs = db
    .prepare(
      `SELECT AVG(title_len) AS title, AVG(desc_len) AS desc, AVG(body_len) AS body
         FROM documents WHERE fetch_status = 'ok'`,
    )
    .get();
  const avgLengths = {
    title: avgs.title || 1,
    desc: avgs.desc || 1,
    body: avgs.body || 1,
  };

  // Group postings by document.
  const byDoc = new Map();
  for (const row of rows) {
    let entry = byDoc.get(row.doc_id);
    if (!entry) {
      entry = { rows: new Map(), matched: new Set() };
      byDoc.set(row.doc_id, entry);
    }
    entry.rows.set(row.term, row);
    entry.matched.add(row.term);
  }

  const termIdf = new Map(
    distinctTerms.map((t) => [t, idf(docFreq.get(t) ?? 0, docCount)]),
  );

  const scored = [];

  // One query for every candidate, not one per candidate. The full `text`
  // column is deliberately omitted: it is the largest field and only the
  // handful of documents that end up on this page need it. Fetching it for
  // hundreds of matches dominated query time on a 255-document corpus.
  const docIds = [...byDoc.keys()];
  const docsById = new Map();
  const DOC_CHUNK = 400;

  for (let i = 0; i < docIds.length; i += DOC_CHUNK) {
    const chunk = docIds.slice(i, i + DOC_CHUNK);
    const placeholders = chunk.map(() => '?').join(', ');
    const fetched = db
      .prepare(
        `SELECT id, url, host, title, description, snippet, favicon,
                title_len, desc_len, body_len
           FROM documents WHERE id IN (${placeholders})`,
      )
      .all(...chunk);

    for (const doc of fetched) docsById.set(doc.id, doc);
  }

  for (const [docId, entry] of byDoc) {
    const doc = docsById.get(docId);
    if (!doc) continue;

    const lengths = {
      title: doc.title_len,
      desc: doc.desc_len,
      body: doc.body_len,
    };

    let score = 0;
    for (const term of entry.matched) {
      score +=
        scoreTerm(entry.rows.get(term), termIdf.get(term), lengths, avgLengths) *
        (termWeights.get(term) ?? 1);
    }

    const reasons = { bm25: score };

    const domainHits = domainMatchScore(distinctTerms, doc.host);
    if (domainHits > 0) {
      const boost = DOMAIN_MATCH_BOOST * domainHits;
      score += boost;
      reasons.domain = boost;
    }

    const loweredTitle = doc.title.toLowerCase().trim();
    if (loweredTitle && loweredTitle === query.toLowerCase()) {
      score += EXACT_TITLE_BOOST;
      reasons.exactTitle = EXACT_TITLE_BOOST;
    } else if (loweredTitle.startsWith(query.toLowerCase())) {
      score += EXACT_TITLE_BOOST / 2;
      reasons.titlePrefix = EXACT_TITLE_BOOST / 2;
    }

    if (distinctTerms.length > 1) {
      if (entry.matched.size === distinctTerms.length) {
        score += ALL_TERMS_BOOST;
        reasons.allTerms = ALL_TERMS_BOOST;
      } else {
        // Reward pages covering more of the query, without zeroing the rest.
        const coverage = entry.matched.size / distinctTerms.length;
        score *= 0.5 + 0.5 * coverage;
        reasons.coverage = coverage;
      }

      const phraseTerms = analyze(query).tokens;
      const phraseStems = distinctTerms;
      if (phraseTerms.length >= 2 && phraseStems.length >= 2) {
        for (let i = 0; i < phraseStems.length - 1; i++) {
          const first = entry.rows.get(phraseStems[i]);
          if (first && phrasePresent(first.positions, [0, 1])) {
            score += PHRASE_BOOST;
            reasons.phrase = (reasons.phrase ?? 0) + PHRASE_BOOST;
            break;
          }
        }
      }
    }

    // Whether the description mentions the query decides where the snippet
    // comes from, but body text is only loaded for the documents actually
    // returned (see below), so the decision is deferred to buildSnippets().
    const descriptionMentions = tokens.some((t) =>
      doc.description.toLowerCase().includes(t.toLowerCase()),
    );
    const snippetSource = descriptionMentions
      ? doc.description || doc.snippet
      : null;

    scored.push({
      id: doc.id,
      url: doc.url,
      host: doc.host,
      title: doc.title || doc.host,
      favicon: doc.favicon,
      snippetSource,
      snippet: snippetSource ? buildSnippet(snippetSource, tokens) : '',
      score: Number(score.toFixed(4)),
      matchedTerms: entry.matched.size,
      reasons,
    });
  }

  scored.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));

  const total = scored.length;
  const results = scored.slice(offset, offset + limit);

  // Only now load body text, and only for the page being returned. This is the
  // one place `text` is read during a search.
  const needsBody = results.filter((r) => !r.snippetSource);
  if (needsBody.length > 0) {
    const placeholders = needsBody.map(() => '?').join(', ');
    const bodies = db
      .prepare(`SELECT id, text, description, snippet FROM documents
                 WHERE id IN (${placeholders})`)
      .all(...needsBody.map((r) => r.id));

    const bodyById = new Map(bodies.map((b) => [b.id, b]));
    for (const result of needsBody) {
      const body = bodyById.get(result.id);
      const source = body?.text || body?.description || body?.snippet || '';
      result.snippet = buildSnippet(source, tokens);
    }
  }

  for (const result of results) delete result.snippetSource;

  return {
    query,
    terms: distinctTerms,
    total,
    tookMs: Number((performance.now() - started).toFixed(2)),
    results,
    suggestions: total === 0 ? suggest(query) : [],
    // The query may name a site we know about but could not index. Saying so
    // turns "why did searching netflix return npr.org?" into an explanation.
    blockedBrand: unindexedBrandMatch(distinctTerms, results),
  };
}

/**
 * If the query *is* the name of a site that failed to crawl, report it so the
 * UI can explain the gap rather than presenting unrelated results as though
 * they were the best available answer.
 *
 * Only a bare brand query counts. Requiring a single distinct term keeps
 * "apple pie recipe" from being told that apple.com is missing — there the
 * user wants a recipe, not the company.
 */
function unindexedBrandMatch(terms, results) {
  if (terms.length !== 1) return null;

  // Already answered properly — the real site is in the results.
  if (results.some((r) => domainMatchScore(terms, r.host) >= 0.6)) return null;

  const db = getDb();
  const failed = db
    .prepare(
      `SELECT host, fetch_status FROM documents
        WHERE fetch_status <> 'ok'`,
    )
    .all();

  for (const row of failed) {
    const labels = row.host.split('.');
    const brand = labels.length >= 2 ? labels[labels.length - 2] : labels[0];
    const brandStem = stem(brand.toLowerCase());

    if (terms.includes(brandStem)) {
      return {
        brand: brand.charAt(0).toUpperCase() + brand.slice(1),
        host: row.host,
        reason: row.fetch_status,
      };
    }
  }

  return null;
}

/**
 * Cheap "did you mean" — words one edit away from what the user typed.
 *
 * Works on surface forms rather than stems, because the answer is shown to the
 * user: typing "goog" must come back as "google", not the stem "googl".
 */
function suggest(query) {
  const db = getDb();
  const typed = analyze(query).tokens[0];
  if (!typed || typed.length < 3) return [];

  const candidates = db
    .prepare(
      `SELECT surface, SUM(occurrence) AS hits
         FROM surface_forms
        WHERE LENGTH(surface) BETWEEN ? AND ?
        GROUP BY surface
        ORDER BY hits DESC
        LIMIT 4000`,
    )
    .all(typed.length - 1, typed.length + 1);

  const close = [];
  for (const { surface } of candidates) {
    if (surface === typed) continue;
    if (editDistanceWithinOne(typed, surface)) close.push(surface);
    if (close.length >= 5) break;
  }
  return close;
}

function editDistanceWithinOne(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;

  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    edits++;
    if (edits > 1) return false;
    if (a.length > b.length) i++;
    else if (a.length < b.length) j++;
    else { i++; j++; }
  }

  return edits + (a.length - i) + (b.length - j) <= 1;
}
