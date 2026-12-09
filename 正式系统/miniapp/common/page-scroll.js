const viewportSelector = '.page-viewport';

function selectPageViewport(query) {
  return typeof query.select === 'function' ? query.select(viewportSelector) : query.selectViewport();
}

function scrollPage(page, options) {
  const query = page.createSelectorQuery?.() || wx.createSelectorQuery?.();
  const viewport = query?.select?.(viewportSelector);
  if (typeof viewport?.node !== 'function') return wx.pageScrollTo?.(options);

  viewport.node();
  const { selector, offsetTop = 0, scrollTop = 0, duration = 300, complete } = options;
  if (selector) {
    query.select(viewportSelector).fields({ rect: true, scrollOffset: true });
    query.select(selector).boundingClientRect();
  }
  query.exec(([component, viewportRect, target] = []) => {
    const scroller = component?.node;
    if (!scroller?.scrollTo) return wx.pageScrollTo?.(options);
    if (selector && (!viewportRect || !target)) return complete?.();
    const top = selector
      ? (viewportRect.scrollTop || 0) + target.top - viewportRect.top + offsetTop
      : scrollTop;
    scroller.scrollTo({ top: Math.max(0, top), duration, animated: duration > 0 });
    complete?.();
  });
}

module.exports = { scrollPage, selectPageViewport };
