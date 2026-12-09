function navigationMetrics() {
  const windowInfo = (typeof wx.getWindowInfo === 'function' ? wx.getWindowInfo() : wx.getSystemInfoSync?.()) || {};
  const capsule = wx.getMenuButtonBoundingClientRect?.() || {};
  const statusBarHeight = Number.isFinite(windowInfo.statusBarHeight) ? windowInfo.statusBarHeight : 20;
  const top = capsule.top >= statusBarHeight && capsule.top > 0 ? capsule.top : statusBarHeight + 4;
  const height = capsule.height > 0 ? capsule.height : 32;
  return { top, height, statusBarHeight, windowWidth: windowInfo.windowWidth || 320, windowHeight: windowInfo.windowHeight, capsuleLeft: capsule.left };
}

function managerNavigationLayout() {
  const { top, height, statusBarHeight, windowWidth, windowHeight, capsuleLeft } = navigationMetrics();
  const rowHeight = 44;
  const capsuleStart = capsuleLeft > windowWidth / 2 && capsuleLeft < windowWidth ? capsuleLeft : windowWidth - 94;
  const capsuleGap = 4;
  const noticeIconWidth = 21;
  const noticeIconInset = 10;
  const titleGap = 6;
  const titleHalfWidth = windowWidth <= 350 ? 32 : 36;
  const noticeRight = windowWidth - capsuleStart + capsuleGap;
  // The title may share the bell button's empty padding, while the actual icon stays clear of the text.
  const titleLimit = capsuleStart - capsuleGap - noticeIconInset - noticeIconWidth - titleGap - titleHalfWidth;
  const navigationTop = Math.max(statusBarHeight, top + (height - rowHeight) / 2);
  const systemHeight = navigationTop + rowHeight;
  return {
    navigationTop,
    systemHeight,
    viewportHeight: windowHeight > systemHeight ? (windowHeight - systemHeight) + 'px' : '',
    titleCenter: Math.min(windowWidth / 2, titleLimit),
    noticeRight
  };
}

function goBack() {
  wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/home/index' }) });
}

module.exports = { managerNavigationLayout, goBack };
