const { environment } = require('./config');

function request(path, { method = 'GET', data, token, key } = {}) {
  const { origin, preview } = environment();
  if (!origin) {
    return Promise.reject({ code: 'NO_API', message: '服务暂未开放，请稍后再试。' });
  }
  const header = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (preview) header['X-Care-Preview-Key'] = preview.accessKey;
  if (token) header.Authorization = 'Bearer ' + token;
  if (key) header['Idempotency-Key'] = key;
  return new Promise((resolve, reject) => {
    wx.request({
      url: origin + '/api' + path,
      method,
      data,
      header,
      timeout: 10000,
      success(response) {
        const body = response.data;
        const status = response.statusCode;
        if (status >= 200 && status < 300 && body && typeof body === 'object') {
          resolve(body);
          return;
        }
        const error = (body && body.error) || {};
        reject({
          status,
          code: error.code || 'RESPONSE',
          message: error.message || '服务暂时未响应，请重试。',
          fields: error.fields || {}
        });
      },
      fail(error) {
        const timeout = /timeout/i.test(error?.errMsg || '');
        reject(timeout
          ? { code: 'TIMEOUT', message: '请求超时，请检查网络后重试。' }
          : { code: 'NETWORK', message: '网络连接失败，请检查网络后重试。' });
      }
    });
  });
}

function queryString(params) {
  return Object.keys(params).map(key => key + '=' + encodeURIComponent(params[key])).join('&');
}

let configRequest;
function getConfig() {
  if (!configRequest) {
    const pending = request('/config').finally(() => { configRequest = null; });
    configRequest = pending;
  }
  return configRequest;
}

module.exports = { request, queryString, getConfig };
