function callManagerContact(page, value) {
  if (page._managerPhoneBusy) return;
  const phoneNumber = typeof value === 'string' ? value.replace(/[ ()-]/g, '') : '';
  if (!/^\+?[0-9]{7,15}$/.test(phoneNumber)) {
    wx.showToast({ title: '联系电话不可用', icon: 'none' });
    return;
  }

  page._managerPhoneBusy = true;
  const showFailure = () => wx.showToast({ title: '暂时无法拨打，请重试', icon: 'none' });
  try {
    wx.makePhoneCall({
      phoneNumber,
      fail(error) {
        if (!/cancel/i.test(error?.errMsg || '')) showFailure();
      },
      complete() { page._managerPhoneBusy = false; }
    });
  } catch {
    page._managerPhoneBusy = false;
    showFailure();
  }
}

module.exports = { callManagerContact };
