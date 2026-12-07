import express from 'express';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initDatabase, getDatabaseStatus } from './db.js';
import { indexStats } from './search/indexer.js';
import { startBackgroundIndex, getIndexJobState } from './search/autocrawl.js';
import searchRoutes from './routes/search.js';
import statsRoutes from './routes/stats.js';

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, '..');

const pkg = JSON.parse(
  readFileSync(resolve(projectRoot, 'package.json'), 'utf8'),
);

const PORT = Number(process.env.PORT ?? 3000);

// Where the built Angular app lives. In dev it is absent (ng serve handles the
// UI); in the Docker image it is copied in at /app/static.
const STATIC_DIR =
  process.env.STATIC_DIR ?? resolve(projectRoot, '..', 'frontend', 'dist', 'frontend', 'browser');

initDatabase();

const app = express();

app.use(express.json());

app.get('/api/health', (_req, res) => {
  let index = null;
  try {
    index = indexStats();
  } catch {
    index = null;
  }

  res.json({
    status: 'ok',
    service: 'skim-backend',
    database: getDatabaseStatus(),
    documents: index?.documents ?? 0,
    indexing: getIndexJobState().running,
    version: pkg.version,
    time: new Date().toISOString(),
  });
});

app.use('/api', searchRoutes);
app.use('/api', statsRoutes);

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'not_found' });
});

// Serve the Angular app when a build is present. API routes above take
// precedence, so /api/* never falls through to the SPA.
const indexHtml = resolve(STATIC_DIR, 'index.html');
const hasUi = existsSync(indexHtml);

if (hasUi) {
  app.use(
    express.static(STATIC_DIR, {
      // Angular emits content-hashed filenames (main-RRDLIQHD.js). Those URLs
      // can never change contents, so cache them for a year. Everything else
      // (index.html, favicon) must stay revalidated.
      setHeaders(res, path) {
        if (/[-.][A-Z0-9]{8}\.(js|css)$/i.test(path)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        } else if (path.endsWith('index.html')) {
          res.setHeader('Cache-Control', 'no-cache');
        }
      },
    }),
  );

  // SPA fallback: any non-API GET resolves to index.html so client-side
  // routes like /search and /stats survive a hard refresh.
  app.get(/.*/, (_req, res) => {
    res.sendFile(indexHtml);
  });
}

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: 'internal_error' });
});

const server = app.listen(PORT, () => {
  console.log(`Skim backend listening on http://localhost:${PORT}`);
  console.log(`  health: http://localhost:${PORT}/api/health`);
  console.log(
    hasUi
      ? `  ui:     serving built app from ${STATIC_DIR}`
      : '  ui:     no build found (run ng serve for local dev)',
  );

  startBackgroundIndex({ log: console.log });
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
