import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

const host = '127.0.0.1';
const port = Number(process.env.PORT ?? 4174);

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535.');
}

const html = ['index.html', 'text/html; charset=utf-8'];
const assets = new Map([
  ['/', html],
  ['/index.html', html],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/hero-care.webp', ['hero-care.webp', 'image/webp']],
]);

function reply(request, response, status, content, headers = {}) {
  response.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(content),
    'Cache-Control': 'no-store',
    ...headers,
  });
  response.end(request.method === 'HEAD' ? undefined : content);
}

const server = createServer(async (request, response) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    reply(request, response, 405, 'Method not allowed', { Allow: 'GET, HEAD' });
    return;
  }

  const path = request.url?.split('?', 1)[0];
  if (path === '/favicon.ico') {
    response.writeHead(204).end();
    return;
  }

  const asset = assets.get(path);
  if (!asset) {
    reply(request, response, 404, 'Not found');
    return;
  }

  const [filename, contentType] = asset;
  try {
    const content = await readFile(new URL(filename, import.meta.url));
    reply(request, response, 200, content, { 'Content-Type': contentType });
  } catch (error) {
    if (error.code === 'ENOENT') {
      reply(request, response, 404, 'Not found');
      return;
    }
    console.error('Unable to read ' + filename + ':', error.message);
    reply(request, response, 500, 'Unable to read this asset');
  }
});

server.on('error', (error) => {
  console.error('Unable to start the prototype at http://' + host + ':' + port + ':', error.message);
  process.exitCode = 1;
});

server.listen(port, host, () => {
  console.log('Care prototype ready at http://' + host + ':' + port + '/');
});
