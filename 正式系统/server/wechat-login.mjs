import { createHash } from 'node:crypto';
import { RequestError } from './validation.mjs';

function unavailable() {
  return new RequestError(503, 'WECHAT_LOGIN_UNAVAILABLE', '微信登录暂时不可用，请稍后重试。');
}

export function wechatLoginService({ appId = '', appSecret = '', fetch: request = globalThis.fetch } = {}) {
  if (!appId && !appSecret) return null;
  if (typeof appId !== 'string' || !/^wx[0-9a-f]{16}$/.test(appId)
      || typeof appSecret !== 'string' || !appSecret.trim()) {
    throw new Error('请同时配置有效的 CARE_WECHAT_APPID 和 CARE_WECHAT_APPSECRET');
  }

  return async function accountIdFromCode({ entry, code }) {
    if (!['patient', 'manager'].includes(entry) || typeof code !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(code)) {
      throw new RequestError(400, 'WECHAT_LOGIN_INVALID', '登录凭证无效，请重新登录。');
    }
    const url = new URL('https://api.weixin.qq.com/sns/jscode2session');
    url.search = new URLSearchParams({ appid: appId, secret: appSecret, js_code: code, grant_type: 'authorization_code' });
    let result;
    try {
      const response = await request(url, { signal: AbortSignal.timeout(5000), redirect: 'error' });
      if (!response.ok) throw unavailable();
      result = await response.json();
    } catch {
      throw unavailable();
    }
    const errorCode = Number(result?.errcode ?? 0);
    if (errorCode === 40029 || errorCode === 40163) {
      throw new RequestError(401, 'WECHAT_CODE_INVALID', '微信登录凭证已失效，请重试。');
    }
    if (errorCode === 45011) {
      throw new RequestError(429, 'WECHAT_LOGIN_BUSY', '微信登录请求过于频繁，请稍后重试。');
    }
    if (errorCode !== 0 || typeof result?.openid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(result.openid)) {
      throw unavailable();
    }
    return { accountId: createHash('sha256').update(`${appId}:${result.openid}`).digest('hex'), openid: result.openid };
  };
}
