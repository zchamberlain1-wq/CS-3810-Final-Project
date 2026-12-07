/**
 * Schema for Skim's inverted index.
 *
 * documents  one row per indexed page (the "forward" store)
 * postings   one row per (term, document): the inverted index itself, holding
 *            the term frequency the scorer needs
 * meta       schema version and crawl bookkeeping
 *
 * Field weights are stored as separate term frequencies rather than being
 * folded into one number. That way BM25 can score title, description and body
 * matches independently, and changing a weight is a code change, not a
 * re-crawl.
 */

export const SCHEMA_VERSION = 4;

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS documents (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  url_key       TEXT    NOT NULL UNIQUE,
  url           TEXT    NOT NULL,
  host          TEXT    NOT NULL,
  title         TEXT    NOT NULL DEFAULT '',
  description   TEXT    NOT NULL DEFAULT '',
  snippet       TEXT    NOT NULL DEFAULT '',
  favicon       TEXT    NOT NULL DEFAULT '',
  text          TEXT    NOT NULL DEFAULT '',

  -- Term counts per field, used for document length normalisation.
  title_len     INTEGER NOT NULL DEFAULT 0,
  desc_len      INTEGER NOT NULL DEFAULT 0,
  body_len      INTEGER NOT NULL DEFAULT 0,

  link_count    INTEGER NOT NULL DEFAULT 0,
  indexed_at    TEXT    NOT NULL,
  fetched_ms    INTEGER NOT NULL DEFAULT 0,
  fetch_status  TEXT    NOT NULL DEFAULT 'ok',

  -- Per-word tallies for this document, kept so a re-index can withdraw
  -- exactly what it previously contributed to surface_forms.
  surface_json  TEXT    NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS postings (
  term        TEXT    NOT NULL,
  doc_id      INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  title_tf    INTEGER NOT NULL DEFAULT 0,
  desc_tf     INTEGER NOT NULL DEFAULT 0,
  body_tf     INTEGER NOT NULL DEFAULT 0,
  positions   TEXT    NOT NULL DEFAULT '',
  PRIMARY KEY (term, doc_id)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS query_log (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  query         TEXT    NOT NULL,
  normalized    TEXT    NOT NULL,
  result_count  INTEGER NOT NULL DEFAULT 0,
  top_result    TEXT,
  took_ms       REAL    NOT NULL DEFAULT 0,
  created_at    TEXT    NOT NULL
);

-- Surface forms keep the word a user would actually type next to the stem the
-- index uses. Postings store "googl"; autocomplete needs "google".
--
-- doc_count   documents containing the word — how widely used it is
-- occurrence  total times it appears — how central it is to those pages
--
-- Both matter: on a 36-page corpus most words tie on doc_count alone, so
-- occurrence is what separates "javascript" from "javier".
CREATE TABLE IF NOT EXISTS surface_forms (
  surface    TEXT    NOT NULL,
  stem       TEXT    NOT NULL,
  doc_count  INTEGER NOT NULL DEFAULT 0,
  occurrence INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (surface, stem)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_surface_prefix ON surface_forms(surface);
CREATE INDEX IF NOT EXISTS idx_surface_stem   ON surface_forms(stem);

CREATE INDEX IF NOT EXISTS idx_postings_doc  ON postings(doc_id);
CREATE INDEX IF NOT EXISTS idx_documents_host ON documents(host);
CREATE INDEX IF NOT EXISTS idx_documents_url  ON documents(url_key);

-- Every search filters on fetch_status = 'ok'. Without this the planner scans
-- the whole table, dragging along the large body-text column, which dominated
-- query time once the corpus passed a couple of hundred pages. Partial, because
-- only successful documents are ever searched.
CREATE INDEX IF NOT EXISTS idx_documents_ok
  ON documents(fetch_status, title_len, desc_len, body_len)
  WHERE fetch_status = 'ok';
CREATE INDEX IF NOT EXISTS idx_query_log_time ON query_log(created_at);
CREATE INDEX IF NOT EXISTS idx_query_log_norm ON query_log(normalized);
`;
