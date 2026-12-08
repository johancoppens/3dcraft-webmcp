// A static server for local work: web/ over vendor/3dcraft-web, so the page
// sits beside the module, its worker, fonts/ and environments/ as the Embed
// recipe asks. 127.0.0.1 only; localhost is a secure context, which WebMCP
// and WebGPU both need.
//
//   node scripts/serve.mjs [port]            (default 8765)
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(import.meta.url), '../..');
const roots = [join(root, 'web'), join(root, 'vendor', '3dcraft-web')];
const port = Number(process.argv[2] ?? 8765);

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
  '.hdr': 'application/octet-stream',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
};

async function find(path) {
  for (const base of roots) {
    const file = normalize(join(base, path));
    if (file !== base && !file.startsWith(base + sep)) continue;
    const info = await stat(file).catch(() => null);
    if (info?.isFile()) return { file, info };
  }
  return null;
}

createServer(async (request, response) => {
  let path;
  try {
    path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
  } catch {
    response.writeHead(400).end();
    return;
  }
  if (path.endsWith('/')) path += 'index.html';
  const found = (request.method === 'GET' || request.method === 'HEAD') && (await find(path));
  if (!found) {
    response.writeHead(404, { 'Content-Type': 'text/plain' }).end('not found');
    return;
  }
  // The module and worker carry a content hash; everything else is ours and changes.
  const hashed = /-[0-9a-f]{16}(_bg)?\.(wasm|js)$/.test(found.file);
  response.writeHead(200, {
    'Content-Type': types[extname(found.file)] ?? 'application/octet-stream',
    'Content-Length': found.info.size,
    'Cache-Control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  });
  if (request.method === 'HEAD') response.end();
  else createReadStream(found.file).pipe(response);
}).listen(port, '127.0.0.1', () => {
  console.log(`http://localhost:${port}/`);
});
