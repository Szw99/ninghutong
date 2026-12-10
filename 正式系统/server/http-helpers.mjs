import { createHash, randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';
import { realpath, readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { RequestError } from './validation.mjs';

export const sessionCookie = 'care_session';
export const defaultAdmin = { username: 'dev-admin', password: 'dev-care-2026' };
export const localIdentities = new Map([
  ['patient', { key: 'local-patient', role: 'patient' }],
  ['patient-other', { key: 'local-patient-other', role: 'patient' }],
  ['manager', { key: 'local-manager', role: 'manager' }],
]);

const hashPassword = promisify(scrypt);
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const types = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'], ['.mjs', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'], ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'], ['.webp', 'image/webp'], ['.jpg', 'image/jpeg'],
  ['.ico', 'image/x-icon'], ['.woff2', 'font/woff2'],
]);

export function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

export function notFound() {
  return new RequestError(404, 'NOT_FOUND', '未找到对应内容');
}

export async function rawBodyFrom(request, maxBytes) {
  if (Number(request.headers['content-length']) > maxBytes) {
    throw new RequestError(413, 'BODY_TOO_LARGE', '提交内容过长');
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) {
      request.resume();
      throw new RequestError(413, 'BODY_TOO_LARGE', '提交内容过长');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function bodyFrom(request, maxBytes = 16 * 1024) {
  const raw = await rawBodyFrom(request, maxBytes);
  try {
    const body = JSON.parse(raw.toString('utf8'));
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch {
    // The API accepts a JSON object with named form fields.
  }
  throw new RequestError(400, 'INVALID_JSON', '请求格式无效');
}

export function isLoopback(address) {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

export function localRequest(request) {
  return isLoopback(request.socket.remoteAddress)
    && /^(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]+)?$/i.test(request.headers.host ?? '');
}

export function adminLoginAddress(request, trustLocalProxy) {
  const address = request.socket.remoteAddress;
  const forwarded = request.headers['x-forwarded-for'];
  return trustLocalProxy && isLoopback(address) && typeof forwarded === 'string' && isIP(forwarded)
    ? forwarded : address;
}

export function verifyOrigin(request) {
  if (!request.headers.origin) return;
  try {
    const origin = new URL(request.headers.origin);
    if ((origin.protocol === 'http:' || origin.protocol === 'https:')
      && origin.host.toLowerCase() === request.headers.host?.toLowerCase()) return;
  } catch {
    // Reject opaque and malformed origins for browser writes.
  }
  throw new RequestError(403, 'ORIGIN_NOT_ALLOWED', '当前页面不能执行该操作');
}

export function tokenFrom(request) {
  if (request.headers.authorization) {
    const token = /^Bearer (\S+)$/i.exec(request.headers.authorization)?.[1];
    return token && tokenPattern.test(token) ? token : '';
  }
  for (const item of (request.headers.cookie ?? '').split(';')) {
    const cookie = item.trim();
    if (cookie.startsWith(sessionCookie + '=')) {
      const token = cookie.slice(sessionCookie.length + 1);
      return tokenPattern.test(token) ? token : '';
    }
  }
  return '';
}

export function makeCookie(token, maxAge, mode) {
  return sessionCookie + '=' + token + '; Path=/api; HttpOnly; SameSite=Strict; Max-Age=' + maxAge
    + (mode === 'production' ? '; Secure' : '');
}

export async function mustAuthenticate(store, request, allowed) {
  const session = await store.session(tokenFrom(request));
  if (!session) throw new RequestError(401, 'UNAUTHENTICATED', '请先登录');
  if (allowed && !allowed.includes(session.role)) {
    throw new RequestError(403, 'FORBIDDEN', '当前账号没有操作权限');
  }
  return session;
}

export function checkAdminFactory(username, password) {
  const limit = 8;
  const windowMs = 15 * 60 * 1000;
  const buckets = new Map();
  const pending = new Map();
  const salt = randomBytes(16);
  const secret = scryptSync(password, salt, 32);
  const usernameHash = createHash('sha256').update(username).digest();
  async function checkCredentials(address, input) {
    const now = Date.now();
    for (const [key, bucket] of buckets) {
      if (bucket.until <= now) buckets.delete(key);
    }
    const current = buckets.get(address);
    if (current?.failures >= limit) {
      throw new RequestError(429, 'TOO_MANY_ATTEMPTS', '登录尝试过多，请稍后重试');
    }
    const enteredName = typeof input.username === 'string' ? input.username.trim() : '';
    const enteredPassword = typeof input.password === 'string' ? input.password : '';
    const matchName = timingSafeEqual(usernameHash, createHash('sha256').update(enteredName).digest());
    const matchPassword = timingSafeEqual(secret, await hashPassword(enteredPassword.slice(0, 1024), salt, 32));
    if (!matchName || !matchPassword || enteredPassword.length > 1024) {
      buckets.set(address, { failures: (current?.failures ?? 0) + 1, until: current?.until ?? now + windowMs });
      throw new RequestError(401, 'INVALID_CREDENTIALS', '账号或密码不正确，请重新输入');
    }
    buckets.delete(address);
  }
  return async (address, input) => {
    // Keep the order of checks for each address so concurrent requests count toward the same failure limit.
    const previous = pending.get(address);
    const check = (previous ? previous.catch(() => {}) : Promise.resolve()).then(() => checkCredentials(address, input));
    pending.set(address, check);
    try {
      await check;
    } finally {
      if (pending.get(address) === check) pending.delete(address);
    }
  };
}

export async function staticView(request, response, pathname, prefix, root) {
  if (request.method !== 'GET' && request.method !== 'HEAD') throw notFound();
  if (pathname === '/' || pathname === prefix) {
    response.writeHead(302, { Location: prefix + '/' });
    response.end();
    return;
  }
  if (!pathname.startsWith(prefix + '/')) throw notFound();
  let asset;
  try {
    asset = decodeURIComponent(pathname.slice(prefix.length + 1)) || 'index.html';
  } catch {
    throw notFound();
  }
  if (asset.includes('\\') || asset.includes(':') || asset === 'package.json'
      || asset.split('/').some((part) => part.startsWith('.'))) {
    throw notFound();
  }
  const contentType = types.get(extname(asset));
  if (!contentType) throw notFound();

  let content;
  try {
    const directory = await realpath(root);
    const path = await realpath(resolve(directory, asset));
    const rel = relative(directory, path);
    if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw notFound();
    content = await readFile(path);
  } catch (error) {
    if (error instanceof RequestError || ['ENOENT', 'EISDIR', 'ENOTDIR'].includes(error.code)) throw notFound();
    throw error;
  }

  response.writeHead(200, {
    'Cache-Control': 'no-cache',
    'Content-Length': content.length,
    'Content-Type': contentType,
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  });
  response.end(request.method === 'HEAD' ? undefined : content);
}
