const { dial } = require('./order');

function windowInfo() {
  return (wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync?.()) || {};
}

function statusInset() {
  return windowInfo().statusBarHeight || 0;
}

function patientLayout(titleLength = 0) {
  const { statusBarHeight = 0, windowHeight, windowWidth } = windowInfo();
  const capsule = wx.getMenuButtonBoundingClientRect?.() || {};
  const headerBottom = statusBarHeight + 44;
  const viewportHeight = windowHeight > headerBottom
    ? (windowHeight - headerBottom) + 'px' : 'calc(100vh - ' + headerBottom + 'px)';
  let headerTitleShift = 0;
  if (titleLength && windowWidth > 0) {
    const capsuleLeft = capsule.left > windowWidth / 2 && capsule.left < windowWidth ? capsule.left : windowWidth - 94;
    const titleFontSize = Math.max(16, Math.min(20, windowWidth * 0.048));
    const centeredTitleRight = (windowWidth + titleFontSize * titleLength) / 2;
    headerTitleShift = Math.min(0, Math.floor(capsuleLeft - centeredTitleRight - 8));
  }
  return {
    statusInset: statusBarHeight,
    viewportHeight,
    windowHeight: windowHeight > 0 ? windowHeight + 'px' : '100vh',
    headerTitleShift,
    dialogTop: Math.max(headerBottom + 6, (Number(capsule.bottom) || 0) + 8)
  };
}

function backToHome() {
  wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/home/index' }) });
}

function openPatientPage(page, options) {
  if (page.patientNavigating) return;
  page.patientNavigating = true;
  page.setData({ openingPage: true });
  wx.navigateTo({
    ...options,
    fail: () => wx.showToast({ title: '页面暂时无法打开，请重试', icon: 'none' }),
    complete: result => {
      page.patientNavigating = false;
      page.setData({ openingPage: false });
      options.complete?.(result);
    }
  });
}

const consultation = {
  callService() {
    if (this.data.companyPhone) {
      dial(this.data.companyPhone);
    } else {
      this.setData({ consultationOpen: true });
    }
  },
  closeConsultation() {
    this.setData({ consultationOpen: false });
  },
};

module.exports = { statusInset, patientLayout, backToHome, consultation, openPatientPage };
