import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import { openDb } from './db.ts';
import { handleApi, seedProfiles } from './app.ts';
import { seedDemo } from './seed.ts';

const root = resolve(import.meta.dirname, '..');
const dist = join(root, 'dist');
const db = openDb(process.env.DB_FILE ?? join(root, 'data', 'lollyfresh.db'));
seedProfiles(db);
if (process.env.SEED !== '0') seedDemo(db);

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon',
};

createServer((req, res) => {
  if (req.url?.startsWith('/api/')) return void handleApi(db, req, res);
  // Built frontend, with SPA fallback. Path is normalised and must stay inside dist/.
  let pathname: string;
  try { pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname); } catch { res.writeHead(400); return void res.end('Bad request'); }
  const path = resolve(dist, '.' + pathname);
  const rel = relative(dist, path);
  const inside = rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
  const file = inside && existsSync(path) && statSync(path).isFile() ? path : join(dist, 'index.html');
  if (!existsSync(file)) { res.writeHead(503); return void res.end('Frontend not built. Run npm run build, or use npm run dev.'); }
  res.writeHead(200, {
    'content-type': types[extname(file)] ?? 'application/octet-stream',
    'cache-control': file.includes(`${join('dist', 'assets')}`) ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  createReadStream(file).pipe(res);
}).listen(Number(process.env.PORT ?? 8787), '0.0.0.0', () => console.log(`LollyFresh on http://localhost:${process.env.PORT ?? 8787}`));
