import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCHEMA_SQL, SCHEMA_VERSION } from './search/schema.js';

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, '..');

const dbPath = process.env.DB_PATH ?? resolve(projectRoot, 'data', 'skim.db');

let db;
let status = 'uninitialized';

export function initDatabase() {
  try {
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }

    db = new DatabaseSync(dbPath);

    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA foreign_keys = ON');

    db.exec(SCHEMA_SQL);
    migrate(db);

    db.prepare(
      `INSERT INTO meta (key, value) VALUES ('schema_version', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).run(String(SCHEMA_VERSION));

    status = 'connected';
    return db;
  } catch (err) {
    status = 'error';
    // SQLite reports permission problems as a bare "unable to open database
    // file", which sends people hunting for the wrong bug. Say what is wrong.
    if (err?.errcode === 14 || /unable to open database file/i.test(err?.message ?? '')) {
      console.error(
        `\nCould not open the SQLite database at:\n  ${dbPath}\n\n` +
          `The directory exists but is not writable by the current user ` +
          `(uid ${process.getuid?.() ?? 'n/a'}).\n` +
          `If you are mounting a volume or tmpfs here, it must be owned by ` +
          `that uid. For example, in Docker:\n` +
          `  --tmpfs /app/data:rw,uid=1000,gid=1000,mode=755\n` +
          `or use a named volume, which inherits ownership from the image.\n`,
      );
    }
    throw err;
  }
}

/**
 * Bring an older database up to the current schema.
 *
 * CREATE TABLE IF NOT EXISTS creates missing tables but never adds a column to
 * a table that already exists, so columns added later are applied here. Each
 * step is idempotent: it checks before altering, so running twice is harmless.
 */
function migrate(connection) {
  const columns = (table) =>
    new Set(
      connection.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name),
    );

  const surfaceColumns = columns('surface_forms');
  const docColumns = columns('documents');

  let surfaceChanged = false;

  if (surfaceColumns.size > 0 && !surfaceColumns.has('occurrence')) {
    connection.exec(
      'ALTER TABLE surface_forms ADD COLUMN occurrence INTEGER NOT NULL DEFAULT 0',
    );
    surfaceChanged = true;
  }

  if (docColumns.size > 0 && !docColumns.has('surface_json')) {
    connection.exec(
      "ALTER TABLE documents ADD COLUMN surface_json TEXT NOT NULL DEFAULT ''",
    );
    surfaceChanged = true;
  }

  if (surfaceChanged) {
    // Stored tallies cannot be trusted after the shape changes, and there is
    // no way to rebuild them without re-reading every page. Clear them so
    // autocomplete is empty rather than wrong.
    connection.exec('DELETE FROM surface_forms');

    // Record that the corpus now needs re-reading. Auto-crawl checks this flag,
    // so an upgraded database rebuilds itself instead of silently shipping an
    // index with no autocomplete data.
    markNeedsRebuild(connection);
  }
}

const REBUILD_FLAG = 'needs_surface_rebuild';

/** Flag the corpus for a re-crawl, because derived data is out of date. */
function markNeedsRebuild(connection) {
  connection
    .prepare(
      `INSERT INTO meta (key, value) VALUES (?, '1')
       ON CONFLICT(key) DO UPDATE SET value = '1'`,
    )
    .run(REBUILD_FLAG);
}

export function needsRebuild() {
  try {
    const row = getDb()
      .prepare('SELECT value FROM meta WHERE key = ?')
      .get(REBUILD_FLAG);
    return row?.value === '1';
  } catch {
    return false;
  }
}

export function clearRebuildFlag() {
  try {
    getDb().prepare('DELETE FROM meta WHERE key = ?').run(REBUILD_FLAG);
  } catch {
    // Best effort.
  }
}

export function getDb() {
  if (!db) throw new Error('Database not initialized — call initDatabase() first');
  return db;
}

export function getDatabaseStatus() {
  return status;
}

export function getDatabasePath() {
  return dbPath;
}
