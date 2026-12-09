import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);

test('后台沿用客户定版 Demo 的页面样式文件', async () => {
  for (const filename of ['styles.css', 'admin.css']) {
    const [reference, current] = await Promise.all([
      readFile(new URL('../../陪护原型/' + filename, import.meta.url)),
      readFile(new URL('../web-admin/' + filename, import.meta.url)),
    ]);
    assert.deepEqual(current, reference, filename);
  }
});

test('患者端热线及咨询图标使用定版电话图形', async () => {
  const reference = await readFile(new URL('../../陪护原型/app.js', import.meta.url), 'utf8');
  const drawing = reference.match(/^\s*phone: '(<path [^\n]+)',\s*$/m)?.[1];
  assert.ok(drawing);
  for (const filename of ['phone-white.svg', 'phone.svg']) {
    const asset = await readFile(new URL('../miniapp/assets/patient/' + filename, import.meta.url), 'utf8');
    assert.ok(asset.includes(drawing), filename);
  }
});

test('患者首页状态栏沿用照片，首页填满视口并以薄波浪收尾', async () => {
  const paths = ['pages/home/index.wxml', 'pages/home/index.wxss', 'assets/patient/home-footer-waves.svg'];
  const [markup, styles, footer] = await Promise.all(paths.map(path =>
    readFile(new URL('../miniapp/' + path, import.meta.url), 'utf8')
  ));
  assert.doesNotMatch(markup, /class="home-status"/);
  assert.match(markup, /class="care-introduction"[^>]+--home-status-inset:\s*\{\{statusInset\}\}px/);
  assert.match(styles, /\.care-introduction\s*\{[^}]*padding-top:\s*var\(--home-status-inset/);
  assert.match(styles, /\.home-screen\s*\{[^}]*min-height:\s*var\(--home-viewport-height,\s*100vh\)/);
  assert.match(styles, /\.care-introduction\s*\{[^}]*flex-grow:\s*[1-9]/);
  assert.match(markup, /<view class="home-footer"[^>]*>\s*<image class="home-footer-waves"/);
  assert.match(styles, /\.home-footer\s*\{[^}]*flex-grow:\s*1[^}]*margin-top:\s*auto[^}]*max-height:\s*48px/);
  assert.match(styles, /\.home-footer-waves\s*\{[^}]*position:\s*absolute[^}]*height:\s*100%/);
  const pageBackground = styles.match(/^page\s*\{\s*background:\s*(#[\da-f]{6})/im)?.[1];
  const footerFade = footer.match(/<linearGradient id="home-footer-fade"[^>]*>([\s\S]*?)<\/linearGradient>/)?.[1];
  assert.ok(pageBackground && footerFade);
  assert.equal(pageBackground, '#c4dfb5');
  assert.ok(footerFade.includes(`<stop offset="1" stop-color="${pageBackground}"`));
  assert.ok(footer.includes('fill="url(#home-footer-fade)"'));
});

test('小程序各页面的原生底边与页面和操作栏收边一致', async () => {
  const read = file => readFile(new URL('../miniapp/' + file, import.meta.url), 'utf8');
  const [settings, styles, homeConfig, formStyles] = await Promise.all(
    ['app.json', 'app.wxss', 'pages/home/index.json', 'common/patient-form.wxss'].map(read)
  );
  const { window, pages } = JSON.parse(settings);
  const sharedEdge = styles.match(/--page-edge-color:\s*(#[\da-f]{6})/i)?.[1];
  assert.equal(sharedEdge, '#e6f0e4');
  assert.equal(window.backgroundColorBottom, sharedEdge);
  const homeWindow = JSON.parse(homeConfig);
  assert.equal(homeWindow.backgroundColor, '#c4dfb5');
  assert.equal(homeWindow.backgroundColorBottom, homeWindow.backgroundColor);
  assert.equal(homeWindow.backgroundColorContent, homeWindow.backgroundColor + 'ff');
  assert.match(styles, /\.bottom-bar\s*\{[^}]*background:\s*var\(--page-edge-fill\)/);
  assert.match(formStyles, /\.patient-booking-dock\s*\{[^}]*background:\s*var\(--page-edge-fill\)/);
  for (const page of pages.filter(page => page !== 'pages/home/index')) {
    const config = JSON.parse(await read(page + '.json'));
    assert.equal(config.backgroundColorBottom ?? window.backgroundColorBottom, sharedEdge, page);
  }
});

test('患者首页关闭整页下拉回弹，短屏仍可在首页内纵向滚动', async () => {
  const files = ['index.json', 'index.wxml', 'index.wxss'];
  const [settings, markup, styles] = await Promise.all(files.map(file =>
    readFile(new URL('../miniapp/pages/home/' + file, import.meta.url), 'utf8')
  ));
  assert.equal(JSON.parse(settings).disableScroll, true);
  const scrollView = markup.match(/<scroll-view\s+class="home-viewport"[^>]*>/)?.[0] || '';
  assert.match(scrollView, /scroll-y="\{\{true\}\}"/);
  assert.match(scrollView, /enhanced="\{\{true\}\}"/);
  assert.match(scrollView, /bounces="\{\{false\}\}"/);
  assert.match(scrollView, /style="--home-viewport-height:\s*\{\{viewportHeight\}\}"/);
  assert.match(styles, /\.home-viewport\s*\{[^}]*height:\s*var\(--home-viewport-height,\s*100vh\)/);
});

test('所有小程序页面关闭整页回弹，内容区保留独立滚动', async () => {
  const readMiniapp = file => readFile(new URL('../miniapp/' + file, import.meta.url), 'utf8');
  const { pages } = JSON.parse(await readMiniapp('app.json'));
  for (const page of pages) {
    const [settings, markup] = await Promise.all([readMiniapp(page + '.json'), readMiniapp(page + '.wxml')]);
    assert.equal(JSON.parse(settings).disableScroll, true, page);
    const scrollViews = [...markup.matchAll(/<scroll-view\b[^>]*>/g)].map(([view]) => view);
    assert.ok(scrollViews.some(view => /class="[^"]*(?:home|page)-viewport/.test(view)), page);
    for (const view of scrollViews) {
      assert.match(view, /\benhanced(?:\s|=)/, page);
      assert.match(view, /\bbounces="\{\{false\}\}"/, page);
    }
  }
});

test('表单定位根据内容区的位置和内部滚动量换算', t => {
  const { scrollPage } = require('../miniapp/common/page-scroll.js');
  const calls = [];
  const measurements = [{ node: { scrollTo: options => calls.push(options) } }, { top: 70, scrollTop: 100 }, { top: 120 }];
  globalThis.wx = { pageScrollTo() { assert.fail('应当滚动内容区'); } };
  t.after(() => { delete globalThis.wx; });
  const page = {
    createSelectorQuery: () => ({
      select: () => ({ node() {}, fields() {}, boundingClientRect() {} }),
      exec: done => done(measurements)
    })
  };
  scrollPage(page, { selector: '#field-address', offsetTop: -12, duration: 0, complete: () => calls.push('complete') });
  assert.deepEqual(calls, [{ top: 138, duration: 0, animated: false }, 'complete']);
});
