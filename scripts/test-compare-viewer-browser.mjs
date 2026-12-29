// Local-only regression for zoom in the before/after (cover-up) and fresh/healed comparisons.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
const root = resolve('.');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.svg': 'image/svg+xml' };
const server = createServer(async (req, res) => {
  try {
    let path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (path.endsWith('/')) path += 'index.html';
    const file = resolve(root, '.' + path);
    if (!file.startsWith(root + sep)) throw Error('outside');
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': types[extname(file).toLowerCase()] ?? 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const base = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE || undefined });

const WIDTH = Number(process.env.PHONE_WIDTH || 390);
const pages = [
  { path: '/cover-up-tattoo-london/', triggers: 'button[data-coverup-state]', count: 34, overlay: '#coverup-pair-lightbox', image: '[data-coverup-image]', close: '[data-coverup-close]', badge: '[data-coverup-state-badge]', states: ['Before', 'After'] },
  { path: '/healed-tattoos/', triggers: 'a[data-speciality-lightbox]', count: 50, overlay: '#speciality-image-lightbox', image: '[data-lightbox-image]', close: '[data-lightbox-close]', badge: '[data-pair-state-badge]', states: ['Fresh', 'Healed'] }
];

async function session(options) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await page.route('**/*', (route) => route.request().url().startsWith(base + '/') ? route.continue() : route.abort());
  return { context, page };
}

const ready = (page, spec) => page.waitForFunction((selector) => {
  const image = document.querySelector(selector);
  return image && image.complete && image.naturalWidth > 1 && image.getBoundingClientRect().width > 100;
}, spec.image);
const open = async (page, spec, index) => {
  await page.locator(spec.triggers).nth(index).evaluate((element) => element.click());
  await ready(page, spec);
};
const state = (page, spec) => page.evaluate(({ image, badge, overlay }) => {
  const element = document.querySelector(image);
  const box = element.getBoundingClientRect();
  // Any touch-action on the way up that forbids pinch blocks Safari zoom unless the viewer handles it.
  const actions = [];
  for (let node = element; node; node = node.parentElement) actions.push(getComputedStyle(node).touchAction);
  return { src: element.getAttribute('src'), scale: new DOMMatrix(getComputedStyle(element).transform).a, x: box.x, actions, badge: document.querySelector(badge).textContent, hidden: document.querySelector(overlay).getAttribute('aria-hidden'), centre: { x: box.x + box.width / 2, y: box.y + box.height / 2 } };
}, spec);
const settle = async (page) => {
  await page.waitForTimeout(250);
  await page.waitForFunction(() => document.getAnimations().every((a) => a.transitionProperty !== 'transform' || a.playState !== 'running'));
};

try {
  for (const spec of pages) {
    const phone = await session({ viewport: { width: WIDTH, height: 844 }, isMobile: true, hasTouch: true });
    const { page } = phone;
    const cdp = await phone.context.newCDPSession(page);
    const touch = async (from, to) => {
      const points = (list) => list.map(([x, y], id) => ({ x, y, id }));
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points(from) });
      for (let step = 1; step <= 6; step += 1) {
        const at = from.map(([x, y], i) => [x + (to[i][0] - x) * step / 6, y + (to[i][1] - y) * step / 6]);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points(at) });
        await page.waitForTimeout(16);
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await settle(page);
    };
    await page.goto(base + spec.path, { waitUntil: 'load' });
    const decline = page.getByRole('button', { name: /^decline$/i });
    if (await decline.count()) await decline.first().click().catch(() => {});
    const pageAction = () => page.evaluate(() => getComputedStyle(document.body).touchAction);
    const before = await pageAction();
    assert.equal(await page.locator(spec.triggers).count(), spec.count);

    // Every photo that opens can be zoomed.
    for (let index = 0; index < spec.count; index += 1) {
      await open(page, spec, index);
      const fit = await state(page, spec);
      assert.equal(fit.scale, 1, spec.path + index + ' opens unzoomed');
      await page.touchscreen.tap(fit.centre.x, fit.centre.y);
      await settle(page);
      assert.equal((await state(page, spec)).scale, 2, spec.path + index + ' tap zooms');
      await page.locator(spec.close).evaluate((element) => element.click());
      assert.equal((await state(page, spec).catch(() => ({ hidden: 'true' }))).hidden, 'true');
    }

    await open(page, spec, 0);
    const first = await state(page, spec);
    const { x, y } = first.centre;
    assert.ok(first.actions.includes('none'), 'viewer takes over gestures: ' + first.actions);
    assert.equal(first.badge, spec.states[0]);

    await touch([[x - 30, y], [x + 30, y]], [[x - 110, y], [x + 110, y]]);
    const pinched = await state(page, spec);
    assert.ok(pinched.scale > 2, spec.path + ' pinch zooms: ' + pinched.scale);
    assert.equal(pinched.badge, spec.states[0], spec.path + ' pinch does not switch the comparison');
    await touch([[x + 60, y]], [[x - 60, y]]);
    const panned = await state(page, spec);
    assert.equal(panned.badge, spec.states[0], spec.path + ' drag while zoomed does not switch');
    assert.ok(panned.x < pinched.x - 50, spec.path + ' drag moves the photo');
    await touch([[x - 110, y], [x + 110, y]], [[x - 20, y], [x + 20, y]]);
    assert.equal((await state(page, spec)).scale, 1, spec.path + ' pinch returns to fit');

    await touch([[WIDTH * 0.75, y]], [[WIDTH * 0.2, y]]);
    await ready(page, spec);
    const swiped = await state(page, spec);
    assert.equal(swiped.badge, spec.states[1], spec.path + ' swipe left compares');
    assert.equal(swiped.scale, 1);
    assert.notEqual(swiped.src, first.src);
    await page.waitForTimeout(700); // emulated Chrome can drop a tap sent right after a swipe
    await touch([[WIDTH * 0.2, y]], [[WIDTH * 0.75, y]]);
    await ready(page, spec);
    assert.equal((await state(page, spec)).badge, spec.states[0], spec.path + ' swipe right compares back');

    await page.waitForTimeout(700);
    await page.locator(spec.close).tap();
    assert.equal((await state(page, spec).catch(() => ({ hidden: 'true' }))).hidden, 'true', spec.path + ' closes');
    assert.equal(await pageAction(), before, spec.path + ' page gestures are untouched after closing');
    await phone.context.close();

    // Mouse: a click still switches the comparison, as before.
    const desktop = await session({ viewport: { width: 1280, height: 900 } });
    await desktop.page.goto(base + spec.path, { waitUntil: 'load' });
    await open(desktop.page, spec, 0);
    const mouse = await state(desktop.page, spec);
    await desktop.page.mouse.click(mouse.centre.x, mouse.centre.y);
    await ready(desktop.page, spec);
    const clicked = await state(desktop.page, spec);
    assert.equal(clicked.badge, spec.states[1], spec.path + ' click compares');
    assert.equal(clicked.scale, 1);
    await desktop.context.close();
    console.log('ok', spec.path, spec.count, 'photos');
  }
} finally {
  await browser.close();
  server.close();
}
