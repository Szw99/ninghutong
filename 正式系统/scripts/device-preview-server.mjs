import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, request as requestHttp } from 'node:http';
import { isIPv4 } from 'node:net';
import { Transform } from 'node:stream';
import { createCareServer } from '../server/index.mjs';

const exactRoutes = new Set([
  'GET /api/health',
  'GET /api/config',
  'GET /api/hospital/prices',
  'GET /api/hospital/quote',
  'GET /api/auth/session',
  'POST /api/auth/local',
  'POST /api/auth/logout',
  'GET /api/patient/orders',
  'POST /api/patient/orders',
  'GET /api/patient/orders/by-request',
  'GET /api/manage/orders',
  'GET /api/manage/recent',
  'GET /api/manage/overview',
  'POST /api/demo/patient/hospital-orders',
]);
const orderRoutes = [
  /^GET \/api\/(?:patient|manage)\/orders\/[A-Za-z0-9-]{1,80}$/,
  /^GET \/api\/patient\/orders\/[A-Za-z0-9-]{1,80}\/agreement$/,
  /^POST \/api\/demo\/patient\/orders\/[A-Za-z0-9-]{1,80}\/refund$/,
];
const privateIPv4 = /^(?:10\.|172\.(?:1[6-9]|2[0-9]|3[01])\.|192\.168\.)/;
const requestHeaders = ['content-type', 'content-length', 'authorization', 'idempotency-key'];

function listen(server, host, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host, port }, () => {
      server.off('error', reject);
      resolve(server.address().port);
    });
  });
}

function rejectRequest(response, status, code, message) {
  if (response.destroyed) return;
  if (response.headersSent) {
    response.destroy();
    return;
  }
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'close',
  });
  response.end(JSON.stringify({ error: { code, message } }));
}

function relay(request, response, port, target, maxBytes) {
  const headers = {};
  for (const name of requestHeaders) {
    const value = request.headers[name];
    if (typeof value === 'string') headers[name] = value;
  }
  const upstream = requestHttp({
    hostname: '127.0.0.1', port, method: request.method, path: target.pathname + target.search, headers, agent: false,
  }, result => {
    if (response.destroyed) {
      result.destroy();
      return;
    }
    const contentType = result.headers['content-type'] || 'application/json; charset=utf-8';
    response.writeHead(result.statusCode, { 'Content-Type': contentType, 'Cache-Control': 'no-store' });
    result.on('error', () => response.destroy());
    result.pipe(response);
  });
  upstream.on('error', error => {
    if (error.code === 'PREVIEW_BODY_TOO_LARGE') {
      rejectRequest(response, 413, 'BODY_TOO_LARGE', '提交内容过长');
    } else {
      rejectRequest(response, 502, 'PREVIEW_UPSTREAM_UNAVAILABLE', '本机预览服务暂时不可用');
    }
  });
  upstream.setTimeout(10_000, () => upstream.destroy(new Error('预览请求超时')));
  response.once('close', () => upstream.destroy());
  request.once('error', error => upstream.destroy(error));
  if (request.method === 'GET') {
    upstream.end();
    return;
  }

  let size = 0;
  const body = new Transform({
    transform(chunk, encoding, next) {
      size += chunk.length;
      if (size > maxBytes) {
        const error = new Error('提交内容过长');
        error.code = 'PREVIEW_BODY_TOO_LARGE';
        next(error);
        return;
      }
      next(null, chunk);
    },
  });
  body.once('error', error => upstream.destroy(error));
  request.pipe(body).pipe(upstream);
}

export async function startDevicePreview({ host, port = 0, accessKey } = {}) {
  if (!isIPv4(host) || !privateIPv4.test(host)) throw new Error('真机预览仅支持指定的私有 IPv4 地址');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('真机预览端口无效');
  if (typeof accessKey !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/.test(accessKey)) {
    throw new Error('真机预览需要随机访问密钥');
  }
  const expectedKey = Buffer.from(accessKey, 'utf8');
  const app = createCareServer({
    mode: 'demo', dbPath: ':memory:', adminPassword: randomBytes(32).toString('base64url'), companyPhone: '00000000000',
  });
  try {
    const appPort = await listen(app.server, '127.0.0.1', 0);
    const preview = createServer({ requestTimeout: 15_000, headersTimeout: 5000 }, (request, response) => {
      const key = request.headers['x-care-preview-key'];
      const suppliedKey = typeof key === 'string' ? Buffer.from(key, 'utf8') : Buffer.alloc(0);
      if (suppliedKey.length !== expectedKey.length || !timingSafeEqual(suppliedKey, expectedKey)) {
        return rejectRequest(response, 401, 'PREVIEW_KEY_REQUIRED', '真机预览访问密钥无效');
      }
      const target = request.url.startsWith('/') ? URL.parse(request.url, 'http://device-preview.local') : null;
      const route = request.method + ' ' + target?.pathname;
      if (target?.origin !== 'http://device-preview.local'
          || (!exactRoutes.has(route) && !orderRoutes.some(pattern => pattern.test(route)))) {
        return rejectRequest(response, 404, 'NOT_FOUND', '未找到对应内容');
      }
      const maxBytes = target.pathname === '/api/demo/patient/hospital-orders' ? 32 * 1024 : 16 * 1024;
      const length = Number(request.headers['content-length'] ?? 0);
      if (length > maxBytes || (request.method === 'GET' && (length || request.headers['transfer-encoding']))) {
        return rejectRequest(response, 413, 'BODY_TOO_LARGE', '提交内容过长');
      }
      relay(request, response, appPort, target, maxBytes);
    });
    const previewPort = await listen(preview, host, port);
    let closing;
    return {
      origin: 'http://' + host + ':' + previewPort,
      close() {
        if (!closing) {
          closing = new Promise((resolve, reject) => preview.close(error => error ? reject(error) : resolve()))
            .finally(() => app.close());
          preview.closeAllConnections();
        }
        return closing;
      },
    };
  } catch (error) {
    await app.close();
    throw error;
  }
}
