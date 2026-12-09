const { request } = require('./api');
const { environment } = require('./config');
const { resetPatientState } = require('./patient-state');

const pending = {};
const patientIdentities = ['patient', 'patient-other'];
const accountIdPattern = /^[a-f0-9]{64}$/;
let wechatPatient = null;

function keyFor(role, { local, preview } = environment()) {
  const scope = preview ? 'preview.' + preview.id : (local ? 'local' : 'wechat');
  return 'care.session.' + scope + '.' + role;
}

function observePatient(identity) {
  if (wechatPatient && wechatPatient !== identity) resetPatientState();
  wechatPatient = identity;
}

function get(role) {
  const settings = environment();
  const saved = wx.getStorageSync(keyFor(role, settings));
  if (!saved || saved.role !== role || !saved.token) return null;
  if (!settings.local && role === 'patient') {
    if (!accountIdPattern.test(saved.identity)) return null;
    observePatient(saved.identity);
  }
  return saved;
}

function patientIdentity() {
  return get('patient')?.identity || (environment().local ? null : wechatPatient);
}

function store(role, identity, result) {
  if (!result.token || result.role !== role) {
    throw { code: 'ROLE', message: '当前身份没有此入口的使用权限。' };
  }
  const value = { token: result.token, role, identity };
  wx.setStorageSync(keyFor(role), value);
  return value;
}

async function localLogin(identity) {
  if (!environment().local) {
    throw { code: 'LOCAL_ONLY', message: '请使用微信登录。' };
  }
  if (!patientIdentities.includes(identity) && identity !== 'manager') {
    throw { code: 'ROLE', message: '请选择有效的账号。' };
  }
  const role = identity === 'manager' ? 'manager' : 'patient';
  const old = get(role);
  if (old && old.identity === identity) {
    return old;
  }
  const result = await request('/auth/local', { method: 'POST', data: { identity } });
  return store(role, identity, result);
}

function loginCode() {
  return new Promise((resolve, reject) => {
    wx.login({
      success(result) {
        if (result.code) resolve(result.code);
        else reject({ code: 'WECHAT_LOGIN', message: '微信登录未完成，请重试。' });
      },
      fail() { reject({ code: 'WECHAT_LOGIN', message: '微信登录未完成，请重试。' }); }
    });
  });
}

function storeWechat(role, result) {
  if (typeof result.accountId !== 'string' || !accountIdPattern.test(result.accountId)) {
    throw { code: 'WECHAT_LOGIN', message: '微信登录未完成，请重试。' };
  }
  const saved = store(role, result.accountId, result);
  if (role === 'patient') observePatient(saved.identity);
  return saved;
}

function authorize(role) {
  const saved = get(role);
  if (saved) return Promise.resolve(saved);
  const { origin, local } = environment();
  if (local) return Promise.reject({ code: 'LOCAL_LOGIN_REQUIRED', message: '请登录后继续。' });
  if (!origin) return Promise.reject({ code: 'NO_API', message: '服务暂未开放，请稍后再试。' });
  if (!pending[role]) {
    pending[role] = loginCode().then(code => request('/auth/wechat', {
      method: 'POST',
      data: { code, entry: role }
    })).then(result => storeWechat(role, result)).finally(() => {
      delete pending[role];
    });
  }
  return pending[role];
}

async function authorizePatientForSubmission(localIdentity = 'patient') {
  if (environment().local) return get('patient') || localLogin(localIdentity);
  return authorize('patient');
}

function accountChanged() {
  return { status: 401, code: 'ACCOUNT_CHANGED', message: '微信账号已切换，请重试。' };
}

async function requestForSession(role, path, options, saved, local) {
  let result;
  try {
    result = await request(path, { ...options, token: saved.token });
  } catch (error) {
    if (error.status !== 401) throw error;
    if (get(role)?.token === saved.token) wx.removeStorageSync(keyFor(role));
    throw {
      ...error,
      code: local ? 'LOCAL_LOGIN_REQUIRED' : 'SESSION_EXPIRED',
      message: '登录已失效，请重新登录。'
    };
  }
  if (!local && role === 'patient' && patientIdentity() !== saved.identity) throw accountChanged();
  return result;
}

async function authenticated(role, path, { expectedIdentity, ...options } = {}) {
  const { local } = environment();
  const saved = await authorize(role);
  if (expectedIdentity && saved.identity !== expectedIdentity) throw accountChanged();
  try {
    return await requestForSession(role, path, options, saved, local);
  } catch (error) {
    const read = !options.method || options.method === 'GET';
    if (local || role !== 'patient' || !read || error.code !== 'SESSION_EXPIRED') throw error;
    const renewed = await authorize(role).catch(failure => { throw { ...failure, status: 401 }; });
    if (renewed.identity !== saved.identity) throw accountChanged();
    return requestForSession(role, path, options, renewed, local);
  }
}

function openIdentity(role) {
  wx.navigateTo({ url: '/pages/identity/index?role=' + role });
}

async function logout(role) {
  const saved = get(role);
  if (!saved) return;
  try {
    await request('/auth/logout', { method: 'POST', token: saved.token });
  } catch (error) {
    if (error.status !== 401) throw error;
  }
  const current = get(role);
  if (current && current.token === saved.token) wx.removeStorageSync(keyFor(role));
}

module.exports = { authenticated, authorize, authorizePatientForSubmission, get, localLogin, logout, openIdentity, patientIdentity };
