// Local-only regression for the photo viewer: touch zoom, drag, pinch, swipe, loading errors.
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

// Touch points scale with the screen so gestures start inside it at any phone width.
const WIDTH = Number(process.env.PHONE_WIDTH || 390);
const pages = [
  { path: '/', open: '[data-portfolio-index="0"]', image: '#lightbox-img', overlay: '#lightbox', close: '#lightbox .lb-close' },
  { path: '/colour-realism-tattoo-london/', open: '#colour-gallery-grid [data-slot="0"]', image: '#lightbox-img', overlay: '#lightbox', close: '#lightbox .lb-close' },
  { path: '/black-and-grey-realism-london/', open: '#bg-gallery-grid [data-slot="0"]', image: '#lightbox-img', overlay: '#lightbox', close: '#lightbox .lb-close' },
  { path: '/portrait-tattoo-artist-london/', open: '[data-speciality-gallery] a[data-speciality-lightbox]', image: '[data-lightbox-image]', overlay: '#speciality-image-lightbox', close: '[data-lightbox-close]' },
  { path: '/large-scale-realism-tattoo-london/', open: '[data-speciality-gallery] a[data-speciality-lightbox]', image: '[data-lightbox-image]', overlay: '#speciality-image-lightbox', close: '[data-lightbox-close]' }
];

async function session(options) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await page.route('**/*', (route) => route.request().url().startsWith(base + '/') ? route.continue() : route.abort());
  return { context, page };
}

async function open(page, spec) {
  await page.goto(base + spec.path, { waitUntil: 'load' });
  const decline = page.getByRole('button', { name: /^decline$/i });
  if (await decline.count()) await decline.first().click().catch(() => {});
  await page.locator(spec.open).first().evaluate((element) => element.click()); // some grids are revealed by scrolling
  await ready(page, spec);
}

const ready = (page, spec) => page.waitForFunction((selector) => {
  const image = document.querySelector(selector);
  return image && image.complete && image.naturalWidth > 1 && image.getBoundingClientRect().width > 100;
}, spec.image);

const state = (page, spec) => page.evaluate((selector) => {
  const image = document.querySelector(selector);
  const box = image.getBoundingClientRect();
  return { src: image.getAttribute('src'), alt: image.alt, scale: new DOMMatrix(getComputedStyle(image).transform).a, x: box.x, y: box.y, width: box.width, centre: { x: box.x + box.width / 2, y: box.y + box.height / 2 } };
}, spec.image);

// Let the zoom transition finish, even on a loaded machine.
const settle = async (page) => {
  await page.waitForTimeout(350);
  await page.waitForFunction(() => document.getAnimations().every((a) => !a.transitionProperty || a.transitionProperty !== 'transform' || a.playState !== 'running'));
};

try {
  const phone = await session({ viewport: { width: WIDTH, height: 844 }, isMobile: true, hasTouch: true });
  const cdp = await phone.context.newCDPSession(phone.page);
  const touch = async (frames) => {
    const points = (list) => list.map(([x, y], id) => ({ x, y, id }));
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points(frames[0]) });
    for (let step = 1; step <= 6; step += 1) {
      const at = frames[0].map(([x, y], i) => [x + (frames[1][i][0] - x) * step / 6, y + (frames[1][i][1] - y) * step / 6]);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points(at) });
      await phone.page.waitForTimeout(16);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await settle(phone.page);
  };

  for (const spec of pages) {
    const page = phone.page;
    await open(page, spec);
    const first = await state(page, spec);
    assert.equal(first.scale, 1, spec.path + ' opens unzoomed');
    assert.doesNotMatch(first.alt, /fullscreen|preview$/i, spec.path + ' describes the photo');
    const { x, y } = first.centre;

    await page.touchscreen.tap(x, y);
    await settle(page);
    const zoomed = await state(page, spec);
    assert.equal(zoomed.scale, 2, spec.path + ' tap zooms');

    await touch([[[x, y]], [[x - 90, y - 60]]]);
    const panned = await state(page, spec);
    assert.equal(panned.src, first.src, spec.path + ' drag while zoomed keeps the photo');
    assert.equal(panned.scale, 2, spec.path + ' drag keeps zoom');
    assert.ok(panned.x < zoomed.x - 50, spec.path + ' drag moves the photo');

    for (let i = 0; i < 5; i += 1) await touch([[[WIDTH * 0.23, y]], [[WIDTH * 0.87, y]]]);
    const edge = await state(page, spec);
    assert.ok(edge.x <= 1, spec.path + ' cannot be dragged past its edge: ' + edge.x);
    assert.equal(edge.src, first.src, spec.path + ' edge drag keeps the photo');

    await page.touchscreen.tap(x, y);
    await settle(page);
    assert.equal((await state(page, spec)).scale, 1, spec.path + ' second tap zooms out');

    await touch([[[x - 30, y], [x + 30, y]], [[x - 75, y], [x + 75, y]]]);
    const pinched = await state(page, spec);
    assert.ok(pinched.scale > 2 && pinched.scale <= 3, spec.path + ' pinch scales: ' + pinched.scale);
    assert.equal(pinched.src, first.src, spec.path + ' pinch keeps the photo');
    await touch([[[x - 100, y], [x + 100, y]], [[x - 10, y], [x + 10, y]]]);
    assert.equal((await state(page, spec)).scale, 1, spec.path + ' pinch out returns to fit');

    // Either finger may land on an arrow: that is still a pinch, not a page turn.
    const arrow = await page.locator(spec.overlay + (spec.overlay === '#lightbox' ? ' .lb-nav--prev' : ' [data-gallery-prev]')).boundingBox();
    const onArrow = [arrow.x + arrow.width / 2, arrow.y + arrow.height / 2];
    for (const order of [[onArrow, [x + 20, y]], [[x + 20, y], onArrow]]) {
      const spread = order.map(([px, py]) => (px === onArrow[0] ? [px, py] : [WIDTH - 10, py]));
      await touch([order, spread]);
      const state_ = await state(page, spec);
      assert.ok(state_.scale > 1, spec.path + ' pinch starting on an arrow zooms: ' + state_.scale);
      assert.equal(state_.src, first.src, spec.path + ' pinch on an arrow keeps the photo');
      await page.waitForTimeout(400);
      await page.touchscreen.tap(x, y);
      await settle(page);
      assert.equal((await state(page, spec)).scale, 1);
    }

    await touch([[[WIDTH * 0.75, y]], [[WIDTH * 0.2, y]]]);
    await ready(page, spec);
    const next = await state(page, spec);
    assert.notEqual(next.src, first.src, spec.path + ' swipe at fit goes to the next photo');
    assert.equal(next.scale, 1, spec.path + ' next photo is unzoomed');

    await page.waitForTimeout(700); // emulated Chrome can drop a tap sent right after a swipe
    await page.locator(spec.close).tap();
    assert.equal(await page.locator(spec.overlay).getAttribute('aria-hidden'), 'true', spec.path + ' closes');
    console.log('ok touch', spec.path);
  }

  // Homepage: WebP first, the original JPEG if it fails, a message if both fail.
  const home = pages[0];
  // A tap on a photo that is still loading keeps the viewer open and unzoomed.
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await phone.page.route('**/assets/portfolio/02.*', async (route) => { await held; await route.continue(); });
  await open(phone.page, home);
  const spot = (await state(phone.page, home)).centre;
  await phone.page.evaluate(() => window.navLb(1));
  await phone.page.touchscreen.tap(spot.x, spot.y);
  assert.equal(await phone.page.locator(home.overlay).getAttribute('aria-hidden'), 'false', 'tap while loading keeps the viewer open');
  release();
  await ready(phone.page, home);
  assert.equal((await state(phone.page, home)).scale, 1, 'photo loaded after a tap is unzoomed');
  await phone.page.unroute('**/assets/portfolio/02.*');

  // Healed previews have no custom zoom, so native pinch must stay available.
  await phone.page.goto(base + '/healed-tattoos/', { waitUntil: 'load' });
  await phone.page.locator('a[data-speciality-lightbox]').first().evaluate((element) => element.click());
  assert.equal(await phone.page.evaluate(() => getComputedStyle(document.querySelector('[aria-hidden="false"]')).touchAction), 'auto', 'healed preview keeps native gestures');

  await open(phone.page, home);
  assert.match((await state(phone.page, home)).src, /01\.webp$/);
  await phone.page.route('**/assets/portfolio/01.webp', (route) => route.abort());
  await open(phone.page, home);
  assert.match((await state(phone.page, home)).src, /01\.jpg$/);
  await phone.page.route('**/assets/portfolio/01.jpg', (route) => route.abort());
  await phone.page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await phone.page.waitForLoadState('load');
  await phone.page.locator(home.open).evaluate((element) => element.click());
  await phone.page.waitForSelector('#lightbox [data-lightbox-status]:has-text("could not be loaded")');
  console.log('ok loading fallback and error');
  await phone.context.close();

  const desktop = await session({ viewport: { width: 1280, height: 900 } });
  for (const spec of pages) {
    const page = desktop.page;
    await open(page, spec);
    const first = await state(page, spec);
    const { x, y } = first.centre;
    await page.mouse.click(x, y);
    await settle(page);
    assert.equal((await state(page, spec)).scale, 2, spec.path + ' click zooms');
    const before = await state(page, spec);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y - 150, { steps: 5 });
    await page.mouse.up();
    await settle(page);
    const after = await state(page, spec);
    assert.equal(after.scale, 2, spec.path + ' mouse drag keeps zoom');
    assert.ok(after.y < before.y - 100, spec.path + ' mouse drag moves the photo');
    await page.keyboard.press('ArrowRight');
    await ready(page, spec);
    const next = await state(page, spec);
    assert.notEqual(next.src, first.src, spec.path + ' arrow key moves on');
    assert.equal(next.scale, 1);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator(spec.overlay).getAttribute('aria-hidden'), 'true', spec.path + ' Escape closes');
    console.log('ok mouse', spec.path);
  }
  await desktop.context.close();
} finally {
  await browser.close();
  server.close();
}
