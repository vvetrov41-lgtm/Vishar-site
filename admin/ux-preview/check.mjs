// Keyboard, focus and contrast checks of the preview in a real browser.
// Usage: node ux-preview/check.mjs [layout|paths]
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright-core';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const admin = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const server = await createServer({
  configFile: false, root: join(admin, 'ux-preview'), publicDir: join(admin, 'public'), plugins: [react()], logLevel: 'error',
  server: { port: 0, fs: { allow: [admin] } },
});
await server.listen();
const executablePath = '/opt/pw-browsers/chromium';
const browser = await chromium.launch(existsSync(executablePath) ? { executablePath } : {});
const part = process.argv[2];
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed += 1; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`); };

/** Text on its nearest painted background, WCAG 2 ratio, below 4.5 (3 for large text). */
const lowContrast = () => {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const pen = canvas.getContext('2d', { willReadFrequently: true });
  const rgba = (value) => { pen.clearRect(0, 0, 1, 1); pen.fillStyle = value; pen.fillRect(0, 0, 1, 1); return [...pen.getImageData(0, 0, 1, 1).data]; };
  const over = (top, base) => top.slice(0, 3).map((c, i) => c * (top[3] / 255) + base[i] * (1 - top[3] / 255));
  const background = (node) => {
    const chain = [];
    for (let el = node; el; el = el.parentElement) chain.push(rgba(getComputedStyle(el).backgroundColor));
    return chain.reverse().reduce((base, top) => over(top, base), [0, 0, 0]);
  };
  const luminance = (rgb) => rgb.map((c) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; })
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const found = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const el = walker.currentNode.parentElement;
    if (!walker.currentNode.textContent.trim() || !el.checkVisibility() || el.closest(':disabled, script, style, option')) continue;
    const style = getComputedStyle(el);
    const base = background(el);
    const a = luminance(over(rgba(style.color), base)); const b = luminance(base);
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    const size = parseFloat(style.fontSize);
    if (ratio < (size >= 24 ? 3 : 4.5)) found.add(`${ratio.toFixed(2)} "${walker.currentNode.textContent.trim().slice(0, 30)}" .${el.className}`);
  }
  return [...found];
};

try {
  const open = async (width, path, isMobile = false) => {
    const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile, hasTouch: isMobile, timezoneId: 'Europe/London' });
    const page = await context.newPage();
    await page.clock.setFixedTime('2026-10-14T08:20:00Z');
    await page.goto(`${server.resolvedUrls.local[0]}?path=${encodeURIComponent(path)}`);
    await page.locator('#main').waitFor();
    await page.waitForTimeout(900);
    return page;
  };
  if (part !== 'paths') {
  for (const path of ['/', '/inbox/d0000000-0000-4000-8000-000000000001', '/appointments', '/projects', '/clients', '/enquiries', '/payments',
    '/clients/c0000000-0000-4000-8000-000000000000', '/projects/b0000000-0000-4000-8000-000000000000']) {
    const page = await open(1440, path);
    const low = await page.evaluate(lowContrast);
    check(`contrast ${path}`, low.length === 0, low.slice(0, 5).join(' | '));
    await page.context().close();
  }
  {
    const page = await open(1440, '/payments');
    await page.locator('#main button', { hasText: 'Vladimir' }).click();
    await page.waitForTimeout(900);
    const low = await page.evaluate(lowContrast);
    check('contrast deposits', low.length === 0, low.slice(0, 5).join(' | '));
    await page.context().close();
  }
  for (const width of [320, 375, 768, 1024, 1180, 1280]) {
    for (const path of ['/', '/inbox', '/appointments', '/projects']) {
      const page = await open(width, path, width < 900);
      const state = await page.evaluate(() => {
        const bar = document.querySelector('.topbar'); const title = bar.querySelector('h1');
        return { wide: document.documentElement.scrollWidth - innerWidth, bar: bar.offsetHeight, cut: title.scrollWidth > title.clientWidth + 1 };
      });
      check(`${width}px ${path}`, state.wide <= 0 && state.bar <= 80 && !state.cut, JSON.stringify(state));
      await page.context().close();
    }
  }
  }
  if (part !== 'layout') {
  const focus = (page) => page.evaluate(() => { const e = document.activeElement; return e.id || e.className || e.tagName; });
  let page = await open(1440, '/');
  await page.keyboard.press('Control+k');
  await page.keyboard.type('Priya');
  // The synthetic client does not filter, so walk to the row by keyboard.
  await page.getByRole('option', { name: /Priya Raman/ }).waitFor();
  for (let n = 0; n < 7 && !(await page.getByRole('option', { name: /Priya Raman/, selected: true }).count()); n += 1) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.locator('.quick-dialog').waitFor({ state: 'detached' });
  await page.locator('#main', { hasText: 'Next action' }).waitFor();
  check('Ctrl K, name, Enter opens the client', await page.locator('#main', { hasText: 'Priya Raman' }).count() === 1);

  page = await open(1440, '/inbox');
  await page.locator('.msg-row').nth(2).focus();
  const outline = await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle);
  await page.keyboard.press('Enter');
  await page.locator('.inbox-split-main .chat-head').waitFor();
  const chatTop = await page.evaluate(() => {
    scrollTo(0, 400);
    return document.querySelector('.chat-head').getBoundingClientRect().top - document.querySelector('.topbar').getBoundingClientRect().bottom;
  });
  check('conversation opens beside the list from the keyboard', await page.locator('.inbox-split-list .msg-row').count() > 3);
  check('conversation header stays below the app bar', chatTop >= -1, `${chatTop}px`);
  console.log('     focus outline on a row (programmatic focus):', outline);

  // Touch, as a finger sends it: a short drag cancels, a long one commits.
  const drag = async (from, to, steps = 8) => {
    const touch = await page.context().newCDPSession(page);
    const send = (type, x, y) => touch.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    await send('touchStart', ...from);
    for (let n = 1; n <= steps; n += 1) {
      await send('touchMove', from[0] + ((to[0] - from[0]) * n) / steps, from[1] + ((to[1] - from[1]) * n) / steps);
      await page.waitForTimeout(30);
    }
    await send('touchEnd');
    await page.waitForTimeout(900);
  };
  page = await open(390, '/appointments', true);
  const month = () => page.locator('.calendar-toolbar h3').innerText();
  const box = await page.locator('.calendar-grid').boundingBox();
  const mid = box.y + box.height / 2;
  await drag([220, mid], [190, mid]);
  check('a short sideways drag keeps the month', await month() === 'October 2026', await month());
  await drag([320, mid], [90, mid]);
  check('a swipe opens the next month', await month() === 'November 2026', await month());
  await page.getByRole('button', { name: 'Previous month' }).click();
  await page.waitForTimeout(900);
  check('the button does the same and keeps focus', await month() === 'October 2026'
    && await page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Previous month'));

  const more = page.getByRole('button', { name: /^More actions/ }).first();
  await more.click();
  await page.waitForTimeout(400);
  const sheet = page.getByRole('dialog');
  const small = await sheet.evaluate((node) => [...node.querySelectorAll('button')].filter((b) => b.offsetHeight < 44).length);
  check('booking actions open as a sheet with full-size targets', small === 0 && await sheet.getByRole('button', { name: /^Cancel:/ }).count() === 1);
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, 'phone-sheet-en.png') });
  const head = await sheet.locator('.more-actions-head').boundingBox();
  await drag([195, head.y + 20], [195, head.y + 50]);
  check('a short pull keeps the sheet', await sheet.count() === 1);
  await drag([195, head.y + 20], [195, head.y + 190]);
  check('a long pull closes it and focus returns', await sheet.count() === 0
    && await page.evaluate(() => document.activeElement?.classList.contains('more-actions-trigger')));
  await more.click();
  await sheet.getByRole('button', { name: /^Cancel:/ }).click();
  const question = page.getByRole('alertdialog', { name: 'Cancel this booking?' });
  await question.waitFor();
  check('cancelling asks first, with the safe answer focused', await page.evaluate(() => document.activeElement?.textContent) === 'Keep booking');
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, 'phone-cancel-en.png') });
  await page.keyboard.press('Escape');
  await question.waitFor({ state: 'detached' });
  check('Escape keeps the booking, frees the page and returns focus', await page.evaluate(() =>
    document.body.style.overflow === '' && document.activeElement?.classList.contains('more-actions-trigger')));

  // On a wide screen the sheet's own close button is hidden, so the keyboard
  // must cycle through the items that are actually there.
  page = await open(1440, '/appointments', false);
  const trigger = page.getByRole('button', { name: /^More actions/ }).first();
  await trigger.click();
  const items = await page.getByRole('dialog').locator('button:visible').allInnerTexts();
  const focused = () => page.evaluate(() => document.activeElement?.textContent);
  const press = async (key) => { await page.keyboard.press(key); return focused(); };
  const [first, last] = [items[0], items.at(-1)];
  const forward = [];
  for (const key of ['Tab', 'ArrowDown']) {
    for (let n = 1; n < items.length; n += 1) await press(key);
    forward.push(await focused() === last && await press(key) === first);
  }
  check('menu keys go from the last item to the first', items.length > 1 && forward.every(Boolean), items.join(', '));
  const back = [await press('Shift+Tab') === last, await press('ArrowDown') === first, await press('ArrowUp') === last];
  check('menu keys go from the first item to the last', back.every(Boolean), back.join(' '));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  check('a resize closes the menu and returns focus', await page.evaluate(() =>
    document.activeElement?.classList.contains('more-actions-trigger') && document.body.style.overflow === ''));

  for (const [width, mobile] of [[1440, false], [390, true]]) {
    page = await open(width, '/appointments', mobile);
    await page.getByRole('button', { name: 'New booking' }).click();
    await page.locator('#new-booking button', { hasText: 'Vladimir' }).click();
    await page.waitForTimeout(1200);
    const at = await page.evaluate(() => document.getElementById('new-booking').getBoundingClientRect().top);
    check(`New booking at ${width}px ends on the client field`, (await focus(page)) === 'smart-booking-client-search' && at >= 0 && at < 600, `${await focus(page)}, section at ${Math.round(at)}px`);
  }
  }
} catch (error) { failed += 1; console.error(String(error)); } finally {
  await browser.close();
  await server.close();
}
if (failed) process.exitCode = 1;
