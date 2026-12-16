import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { publicFiles } from './build.mjs';
import portal from './api/portal.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const types = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8', png: 'image/png', jpg: 'image/jpeg',
};

export function createPortalServer() {
  return createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://127.0.0.1');
      if (url.pathname === '/api/portal') return portal(request, response);
      const name = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
      const path = resolve(root, name);
      if (!publicFiles.includes(name.split('/')[0]) || !path.startsWith(resolve(root) + sep)) {
        return response.writeHead(404).end('Not found');
      }
      const body = await readFile(path);
      response.writeHead(200, {
        'Content-Type': types[name.split('.').at(-1)] || 'application/octet-stream',
        'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      }).end(body);
    } catch {
      response.writeHead(404).end('Not found');
    }
  });
}

if (process.argv[1]?.endsWith('server.mjs')) {
  createPortalServer().listen(3000, '127.0.0.1', () => console.log('MLCC portal at http://127.0.0.1:3000'));
}
