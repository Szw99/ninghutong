import { createHash } from 'node:crypto';

const api = 'https://api.weixin.qq.com';
const serviceText = {
  home: ['居家陪护', '居家预约已提交'],
  hospital: ['医院陪护', '住院陪护付款成功'],
};
const dateFormat = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const fieldSources = new Set(['serviceType', 'occurredAt', 'summary', 'orderReference']);
const staleToken = new Set([40001, 40014, 42001]);
const temporaryRejection = new Set([-1, 45009, 45011]);

function templateForNotice(template, name) {
  if (typeof template?.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(template.id)) {
    throw new Error('请配置' + name + '模板 ID。');
  }
  const pairs = Object.entries(template.fields || {});
  const keys = new Set(pairs.map(([, key]) => key));
  if (!pairs.length || keys.size !== pairs.length
      || pairs.some(([name, key]) => !fieldSources.has(name)
        || typeof key !== 'string' || !/^[a-z][a-z_]*[0-9]+$/.test(key))) {
    throw new Error('请检查' + name + '的模板字段映射。');
  }
  return { id: template.id, pairs };
}

function noticeData(event) {
  const { orderId, type, occurredAt } = event || {};
  if (typeof orderId !== 'string' || !/^[A-Za-z0-9-]{1,80}$/.test(orderId)
      || !Object.hasOwn(serviceText, type) || typeof occurredAt !== 'string') return null;
  const time = new Date(occurredAt);
  if (!Number.isFinite(time.getTime())) return null;
  const [serviceType, summary] = serviceText[type];
  return { serviceType, summary, orderReference: orderId, occurredAt: dateFormat.format(time) };
}

async function post(fetch, path, body, token) {
  const url = new URL(path, api);
  if (token) url.searchParams.set('access_token', token);
  const response = await fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  if (response.status === 429) return { errcode: 45011 };
  if (!response.ok) throw new Error('WeChat endpoint unavailable');
  return response.json();
}

export function createWechatOrderNotices({
  appId, appSecret, recipientOpenids = [], templates, miniprogramState = 'trial',
  managerAccess, fetch = globalThis.fetch, now = Date.now
} = {}) {
  if (!templates && Array.isArray(recipientOpenids) && !recipientOpenids.length) return null;
  if (typeof appId !== 'string' || !/^wx[0-9a-f]{16}$/.test(appId)
      || typeof appSecret !== 'string' || !appSecret.trim()
      || !['developer', 'trial', 'formal'].includes(miniprogramState) || typeof managerAccess !== 'function') {
    throw new Error('请检查微信订阅消息的 AppID、凭据、版本和权限校验配置。');
  }
  if (!Array.isArray(recipientOpenids) || !recipientOpenids.length
      || recipientOpenids.some(openid => typeof openid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(openid))) {
    throw new Error('请配置有效的值守账号 OpenID。');
  }
  const configured = {
    home: templateForNotice(templates?.home, '居家陪护'),
    hospital: templateForNotice(templates?.hospital, '医院陪护'),
  };
  const recipientMap = new Map(recipientOpenids.map(openid => [
    'wechat:' + createHash('sha256').update(appId + ':' + openid).digest('hex'), openid,
  ]));
  const recipientKeys = Object.freeze([...recipientMap.keys()]);
  let cachedToken;
  let refresh;

  async function accessToken(rejected) {
    if (cachedToken && cachedToken.value !== rejected && now() < cachedToken.until) return cachedToken.value;
    if (!refresh) {
      refresh = (async () => {
        const result = await post(fetch, '/cgi-bin/stable_token', {
          grant_type: 'client_credential', appid: appId, secret: appSecret, force_refresh: !!rejected,
        });
        if (typeof result?.access_token !== 'string' || !result.access_token
            || !Number.isFinite(result.expires_in) || result.expires_in <= 0) {
          throw new Error('WeChat token unavailable');
        }
        const until = now() + (result.expires_in - Math.min(60, result.expires_in / 10)) * 1000;
        cachedToken = { value: result.access_token, until };
        return cachedToken.value;
      })().finally(() => { refresh = null; });
    }
    return refresh;
  }

  async function recipientBlock(recipientKey) {
    try {
      if (await managerAccess(recipientKey) !== true) return { status: 'skipped', code: 'manager_not_authorized' };
    } catch {
      return { status: 'retry', code: 'manager_access_unavailable' };
    }
    return null;
  }

  return {
    recipientKeys,
    templateIds: [...new Set(Object.values(configured).map(template => template.id))],
    async recipients() {
      const authorized = await Promise.all(recipientKeys.map(key => managerAccess(key)));
      return recipientKeys.filter((_, index) => authorized[index] === true);
    },
    async send(recipientKey, event) {
      const values = noticeData(event);
      if (!values) return { status: 'failed', code: 'invalid_event' };
      const openid = recipientMap.get(recipientKey);
      if (!openid) return { status: 'skipped', code: 'recipient_not_configured' };
      const blocked = await recipientBlock(recipientKey);
      if (blocked) return blocked;
      const { id: template_id, pairs } = configured[event.type];
      const data = Object.fromEntries(pairs.map(([source, key]) => [key, { value: values[source] }]));
      const body = {
        touser: openid, template_id, page: 'pages/detail/index?role=manager&id=' + encodeURIComponent(event.orderId),
        data, miniprogram_state: miniprogramState, lang: 'zh_CN',
      };
      let rejected;
      for (let attempt = 0; attempt < 2; attempt++) {
        let token;
        try {
          token = await accessToken(rejected);
        } catch {
          return { status: 'retry', code: 'token_unavailable' };
        }
        const blocked = await recipientBlock(recipientKey);
        if (blocked) return blocked;
        let result;
        try {
          result = await post(fetch, '/cgi-bin/message/subscribe/send', body, token);
        } catch {
          // A timeout or gateway failure may arrive after WeChat accepted the message.
          return { status: 'uncertain', code: 'delivery_unconfirmed' };
        }
        if (!Number.isInteger(result?.errcode)) return { status: 'uncertain', code: 'delivery_unconfirmed' };
        const code = 'wechat_' + result.errcode;
        if (result.errcode === 0) return { status: 'sent', code };
        if (result.errcode === 43101) return { status: 'skipped', code };
        if (temporaryRejection.has(result.errcode)) return { status: 'retry', code };
        if (!staleToken.has(result.errcode)) return { status: 'failed', code };
        rejected = token;
      }
      return { status: 'retry', code: 'token_rejected' };
    },
  };
}
