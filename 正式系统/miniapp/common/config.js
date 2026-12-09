const developmentOrigin = 'http://127.0.0.1:17862';
const devicePreview = null;

// 体验版和正式版只读取已经获准的小程序 HTTPS 业务域名。
const releaseOrigin = '';

function environment() {
  const account = wx.getAccountInfoSync ? wx.getAccountInfoSync() : {};
  const miniProgram = account.miniProgram || {};
  const device = wx.getDeviceInfo ? wx.getDeviceInfo() : (wx.getSystemInfoSync ? wx.getSystemInfoSync() : {});
  const development = miniProgram.envVersion === 'develop';
  const preview = development ? devicePreview : null;
  const local = development && (device.platform === 'devtools' || Boolean(preview));
  return {
    development,
    local,
    preview,
    origin: preview?.origin || (local ? developmentOrigin : (/^https:\/\/[^/]+$/.test(releaseOrigin) ? releaseOrigin : ''))
  };
}

module.exports = {
  environment,
  hospitalName: '平煤集团总医院',
  defaultCompanyPhone: '13694770135'
};
