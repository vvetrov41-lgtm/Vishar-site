// Statistics on a phone: the four headline figures and "Needs attention"
// above the bottom tab bar, in English and Russian, with no horizontal scroll.
//
// The fixture raises all five attention items at once, the worst case.
// * Full height (Safari's toolbar collapsed): every item must fit.
// * Safari's toolbar showing (visible area about 664 / 659 / 746 px tall on
//   iPhone 13-14 / 15-16 / Pro Max): the figures, the heading and the first
//   four items must fit (all five on Pro Max). Five 44px tap rows do not fit
//   a 6.1" phone with the toolbar out, and tap targets are not shrunk for it.
// The CRM has no web app manifest, so it always runs inside Safari.
//
// Renders layout-check/ (the real App over the test fixtures) with Vite and
// measures it in Chromium. Uses playwright-core, which downloads no browser:
// a local Playwright Chromium is used when present (PLAYWRIGHT_BROWSERS_PATH),
// otherwise the runner's installed Google Chrome.
//
// Usage: npm run check:mobile-layout [-- --browser webkit] [--screenshots <dir>]
// WebKit is a separate fixture-only check; the existing Chromium default is unchanged.

import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { chromium, webkit } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const admin = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const browserArg = process.argv.indexOf('--browser');
const engine = browserArg >= 0 ? process.argv[browserArg + 1] : 'chromium';
if (!['chromium', 'webkit'].includes(engine)) throw new Error('Unsupported layout browser');
const shotsArg = process.argv.indexOf('--screenshots');
const shots = shotsArg > 0 ? resolve(process.argv[shotsArg + 1]) : null;
if (shots) mkdirSync(shots, { recursive: true });

const DEVICES = [
  { name: 'iPhone 13/14', width: 390, height: 844, items: 5 },
  { name: 'iPhone 15/16', width: 393, height: 852, items: 5 },
  { name: 'iPhone Pro Max', width: 430, height: 932, items: 5 },
  { name: 'iPhone 13/14 Safari toolbar', width: 390, height: 664, items: 4 },
  { name: 'iPhone 15/16 Safari toolbar', width: 393, height: 659, items: 4 },
  { name: 'iPhone Pro Max Safari toolbar', width: 430, height: 746, items: 5 },
];
// The "Needs attention" heading proves which language actually rendered.
const LANGUAGES = [
  { code: 'en', attention: 'Needs attention' },
  { code: 'ru', attention: 'Требует внимания' },
];

async function launch() {
  // Do not silently fall back to Chromium when the WebKit check is requested.
  if (engine === 'webkit') return webkit.launch();
  try {
    return await chromium.launch();
  } catch {
    return chromium.launch({ channel: 'chrome' });
  }
}

const server = await createServer({
  configFile: false,
  root: join(admin, 'layout-check'),
  plugins: [react()],
  logLevel: 'error',
  server: { port: 0, strictPort: false, fs: { allow: [admin] } },
});
await server.listen();
const url = server.resolvedUrls.local[0];

const browser = await launch();
console.log(`Layout browser: ${engine} ${browser.version()}`);
const failures = [];
try {
  for (const device of DEVICES) {
    for (const { code: language, attention: attentionHeading } of LANGUAGES) {
      const label = `${device.name} ${device.width}x${device.height} ${language}`;
      const context = await browser.newContext({
        viewport: { width: device.width, height: device.height },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
      });
      await context.addInitScript((lang) => {
        window.localStorage.setItem('vishar-crm-language', lang);
      }, language);
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(String(error)));
      page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
      await page.goto(url, { waitUntil: 'networkidle' });
      await page.waitForSelector('.stats-headline .stats-kpi');
      await page.waitForSelector('.stats-attention li');

      const m = await page.evaluate(() => {
        const rect = (el) => el.getBoundingClientRect();
        const tabbar = document.querySelector('.tabbar');
        const fold = tabbar ? rect(tabbar).top : window.innerHeight;
        const kpis = [...document.querySelectorAll('.stats-headline .stats-kpi')];
        const attention = document.querySelector('.stats-attention');
        const items = [...document.querySelectorAll('.stats-attention li')];
        const tooWide = [...document.querySelectorAll('body *')]
          .filter((el) => {
            const r = rect(el);
            if (r.width === 0 || r.height === 0) return false;
            // Elements inside a horizontally scrolling box may extend past it.
            for (let p = el.parentElement; p; p = p.parentElement) {
              const o = getComputedStyle(p).overflowX;
              if (o === 'auto' || o === 'scroll' || o === 'hidden') return false;
            }
            return r.right > window.innerWidth + 1 || r.left < -1;
          })
          .slice(0, 5)
          .map((el) => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')}`);
        return {
          fold,
          tabbarVisible: Boolean(tabbar) && getComputedStyle(tabbar).display !== 'none',
          kpiCount: kpis.length,
          kpiBottom: Math.max(...kpis.map((el) => rect(el).bottom)),
          attentionTop: attention ? rect(attention).top : null,
          attentionBottom: attention ? rect(attention).bottom : null,
          clamped: [...document.querySelectorAll('.stats-headline .stats-kpi-detail')]
            .filter((el) => el.scrollHeight > el.clientHeight + 1).map((el) => el.textContent),
          attentionItems: items.length,
          itemsAboveFold: items.filter((el) => rect(el).bottom <= fold).length,
          headingAboveFold: attention ? rect(attention.querySelector('h2')).bottom <= fold : false,
          attentionHeading: attention?.querySelector('h2')?.textContent ?? '',
          kpisBeforeAttention: attention ? Math.max(...kpis.map((el) => rect(el).bottom)) <= rect(attention).top : false,
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          tooWide,
        };
      });
      if (shots) await page.screenshot({ path: join(shots, `statistics-${device.width}x${device.height}-${language}.png`) });

      // Statistics text is operational information, including caveats and zeroes.
      // Measure the rendered cascade, compositing the real ancestor backgrounds.
      const contrast = await page.evaluate(() => {
        const selectors = ['.stats-kpi-detail', '.stats-change.flat', '.stats-change-previous',
          '.stats-caveat', '.stats-chart-tick', '.stats-funnel-rate', '.stats-money-none', '.stats-diary-tick'];
        const rgba = value => {
          if (value === 'transparent') return [0, 0, 0, 0];
          const match = /^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)$/.exec(value);
          if (!match) throw new Error('Unsupported computed color: ' + value);
          return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] === undefined ? 1 : Number(match[4])];
        };
        const over = (front, back) => front.slice(0, 3).map((v, i) => v * front[3] + back[i] * (1 - front[3]));
        const linear = n => (n /= 255) <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4;
        const lum = rgb => .2126 * linear(rgb[0]) + .7152 * linear(rgb[1]) + .0722 * linear(rgb[2]);
        return selectors.map(selector => {
          const elements = [...document.querySelectorAll(selector)].filter(el => el.getClientRects().length && el.textContent.trim());
          return { selector, ratios: elements.map(el => {
            const chain = [];
            for (let node = el; node; node = node.parentElement) chain.unshift(getComputedStyle(node));
            let background = [255, 255, 255];
            for (const style of chain) {
              if (style.backgroundImage !== 'none' || Number(style.opacity) !== 1) throw new Error('Complex statistics background needs explicit contrast review');
              background = over(rgba(style.backgroundColor), background);
            }
            const foreground = over(rgba(getComputedStyle(el).color), background);
            const l1 = lum(foreground), l2 = lum(background);
            return (Math.max(l1, l2) + .05) / (Math.min(l1, l2) + .05);
          }) };
        });
      });
      const problems = [];
      if (!contrast.find(x => x.selector === '.stats-kpi-detail')?.ratios.length) problems.push('statistics contrast fixture has no KPI details');
      for (const { selector, ratios } of contrast) {
        if (ratios.some(r => r < 4.5)) problems.push(selector + ' text contrast below 4.5:1: ' + Math.min(...ratios).toFixed(2));
      }
      if (m.attentionHeading !== attentionHeading) problems.push(`rendered "${m.attentionHeading}", not the ${language} screen`);
      if (!m.tabbarVisible) problems.push('the bottom tab bar is not shown');
      if (m.kpiCount !== 4) problems.push(`${m.kpiCount} headline figures instead of 4`);
      if (m.kpiBottom > m.fold) problems.push(`headline figures end at ${Math.round(m.kpiBottom)}px, below the tab bar at ${Math.round(m.fold)}px`);
      if (m.attentionItems < 5) problems.push(`only ${m.attentionItems} attention items rendered; the fixture has 5`);
      if (m.clamped.length > 0) problems.push(`headline detail cut off: ${m.clamped.join(' | ')}`);
      if (!m.headingAboveFold) problems.push('the Needs attention heading is below the tab bar');
      if (m.itemsAboveFold < device.items) {
        problems.push(`${m.itemsAboveFold} attention items above the tab bar at ${Math.round(m.fold)}px; ${device.items} required`);
      }
      if (!m.kpisBeforeAttention) problems.push('the headline figures do not come before Needs attention');
      if (m.scrollWidth > m.innerWidth) problems.push(`horizontal scroll: page is ${m.scrollWidth}px wide in a ${m.innerWidth}px viewport`);
      if (m.tooWide.length > 0) problems.push(`elements past the screen edge: ${m.tooWide.join(', ')}`);
      if (errors.length > 0) problems.push(`console errors: ${errors.slice(0, 3).join(' | ')}`);

      console.log(`${problems.length === 0 ? 'ok  ' : 'FAIL'} ${label}: figures end ${Math.round(m.kpiBottom)}px, attention ${Math.round(m.attentionTop)}-${Math.round(m.attentionBottom)}px (${m.itemsAboveFold}/${m.attentionItems} items visible), tab bar ${Math.round(m.fold)}px, width ${m.scrollWidth}/${m.innerWidth}`);
      for (const problem of problems) {
        console.log(`     - ${problem}`);
        failures.push(`${label}: ${problem}`);
      }
      await context.close();
    }
  }

  // Test the actual CSS cascade, navigation and preserved query against the
  // real App, not jsdom. No real records, provider requests or writes.
  for (const width of [375, 390, 430, 440, 1280]) {
    for (const { code: language } of LANGUAGES) {
      for (const screen of ['clients', 'enquiries']) {
        const label = `${screen} rows ${width}px ${language}`;
        const context = await browser.newContext({
          viewport: { width, height: width < 600 ? 844 : 900 },
          deviceScaleFactor: 1, isMobile: width < 600, hasTouch: width < 600,
        });
        try {
          await context.addInitScript((lang) => {
            window.localStorage.setItem('vishar-crm-language', lang);
          }, language);
          // Fixture does not need a live mailbox or any external provider.
          const origin = new URL(url).origin;
          await context.route('**/*', (route) =>
            new URL(route.request().url()).origin === origin
              ? route.continue() : route.abort());
          const page = await context.newPage();
          await page.goto(new URL(`?screen=${screen}`, url).href);
          const row = page.locator('a.row.crm-record-row').first();
          await row.waitFor({ state: 'visible' });
          if (screen === 'enquiries') {
            await row.getByText('ENQ-2026-0001', { exact: true }).waitFor({ state: 'visible' });
            await row.getByText(language === 'ru' ? 'Без ответственного сотрудника' : 'No staff assignee', { exact: true }).waitFor({ state: 'visible' });
          }
          const m = await row.evaluate((el) => {
            const style = getComputedStyle(el);
            const box = el.getBoundingClientRect();
            return {
              display: style.display, columns: style.gridTemplateColumns,
              height: box.height, scrollWidth: document.documentElement.scrollWidth,
              innerWidth: window.innerWidth, right: box.right, left: box.left,
            };
          });
          const problems = [];
          if (m.display !== 'grid' || m.columns.split(/\s+/).length !== 3) {
            problems.push(`expected three-column grid, got ${m.display} ${m.columns}`);
          }
          if (m.height < 44) problems.push(`tap target height ${m.height}px < 44px`);
          if (m.scrollWidth > m.innerWidth + 1 || m.left < -1 || m.right > m.innerWidth + 1) {
            problems.push('row/page overflows viewport');
          }
          // Scoped readable navigation labels, using the actual browser cascade.
          // Composite translucent text and transparent ancestors on the real
          // page background. This is not a full accessibility conformance audit.
          if (screen === 'clients') {
            const mobile = width < 900;
            const more = page.getByRole('button', { name: language === 'ru' ? 'Ещё' : 'More', exact: true });
            if (mobile) await more.click();
            const labels = page.locator(mobile ? '.nav-sheet-group h3' : '.sidebar-group-heading');
            await labels.first().waitFor({ state: 'visible' });
            const ratios = await labels.evaluateAll(elements => {
              const rgba = value => {
                if (value === 'transparent') return [0, 0, 0, 0];
                const match = /^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)$/.exec(value);
                if (!match) throw new Error('Unsupported computed color: ' + value);
                return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] === undefined ? 1 : Number(match[4])];
              };
              const over = (front, back) => front.slice(0, 3).map((v, i) => v * front[3] + back[i] * (1 - front[3]));
              const linear = n => (n /= 255) <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4;
              const luminance = rgb => .2126 * linear(rgb[0]) + .7152 * linear(rgb[1]) + .0722 * linear(rgb[2]);
              return elements.filter(el => el.getClientRects().length).map(el => {
                const chain = [];
                for (let node = el; node; node = node.parentElement) chain.unshift(getComputedStyle(node));
                let background = [255, 255, 255];
                for (const style of chain) {
                  if (style.backgroundImage !== 'none' || Number(style.opacity) !== 1) throw new Error('Complex background needs explicit contrast review');
                  background = over(rgba(style.backgroundColor), background);
                }
                const foreground = over(rgba(getComputedStyle(el).color), background);
                const light = luminance(foreground), dark = luminance(background);
                return (Math.max(light, dark) + .05) / (Math.min(light, dark) + .05);
              });
            });
            if (ratios.length === 0 || ratios.some(ratio => ratio < 4.5)) {
              problems.push('navigation heading contrast below 4.5:1: ' + ratios.map(ratio => ratio.toFixed(2)).join(', '));
            }
            if (mobile) {
              const links = await page.locator('.nav-sheet-link').evaluateAll(items => items.map(el => el.getBoundingClientRect().height));
              if (links.length === 0 || links.some(height => height < 44)) problems.push('More menu link below 44px tap height');
              await page.keyboard.press('Escape');
              await page.locator('.nav-sheet').waitFor({ state: 'hidden' });
            }
          }
          if (shots) await page.screenshot({ path: join(shots, `${screen}-${width}-${language}.png`) });
          await row.click();
          await page.locator(screen === 'clients' ? '.client-workspace-header' : '.enquiry-summary').waitFor({ state: 'visible' });
          if (shots) await page.screenshot({ path: join(shots, `${screen}-detail-${width}-${language}.png`) });
          await page.getByRole('navigation', {
            name: language === 'ru' ? 'Навигация по записи' : 'Record navigation',
          }).getByRole('link').first().click();
          await page.locator('a.row.crm-record-row').first().waitFor({ state: 'visible' });
          if (await page.locator(screen === 'clients' ? '#client-search' : '#enquiry-search').inputValue() !== (screen === 'clients' ? 'Fixture' : 'ENQ-2026-0001')) {
            problems.push('search not restored after Back');
          }
          console.log(`${problems.length ? 'FAIL' : 'ok  '} ${label}: ${m.display}, ${m.columns}, ${Math.round(m.height)}px tap height`);
          failures.push(...problems.map(problem => `${label}: ${problem}`));
        } catch (error) {
          console.error(`${label}: ${error instanceof Error ? error.message : String(error)}`);
          failures.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
          await context.close();
        }
      }
    }
  }

  // The fourth interface package also uses RecordRow in finance and settings.
  // Measure real CSS at the same viewports, rather than assuming the old list
  // results cover these new consumers. All records are synthetic.
  for (const width of [375, 390, 430, 440, 1280]) {
    for (const { code: language } of LANGUAGES) {
      for (const screen of ['money', 'settings', 'invoices']) {
        const label = `${screen} rows ${width}px ${language}`;
        const context = await browser.newContext({
          viewport: { width, height: width < 600 ? 844 : 900 },
          deviceScaleFactor: 1, isMobile: width < 600, hasTouch: width < 600,
        });
        try {
          await context.addInitScript(lang => localStorage.setItem('vishar-crm-language', lang), language);
          const origin = new URL(url).origin;
          await context.route('**/*', route =>
            new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
          const page = await context.newPage();
          await page.goto(new URL(`?screen=${screen}`, url).href);
          const rows = page.locator('main a.row.crm-record-row');
          await rows.first().waitFor({ state: 'visible' });
          if (screen === 'invoices') await rows.first().getByText('INV-2026-00001', { exact: true }).waitFor({ state: 'visible' });
          const metrics = await rows.evaluateAll(elements => ({
            width: window.innerWidth, scrollWidth: document.documentElement.scrollWidth,
            rows: elements.map(el => {
              const box = el.getBoundingClientRect();
              return { height: box.height, left: box.left, right: box.right,
                interactiveChildren: el.querySelectorAll('button,a,input,select,textarea').length };
            }),
          }));
          const problems = [];
          if (metrics.rows.length < (screen === 'money' ? 2 : screen === 'settings' ? 3 : 1)) problems.push('missing expected rows');
          if (metrics.scrollWidth > metrics.width + 1) problems.push('page overflows viewport');
          if (metrics.rows.some(row => row.height < 44 || row.left < -1 || row.right > metrics.width + 1)) problems.push('row overflows or tap target below 44px');
          if (metrics.rows.some(row => row.interactiveChildren)) problems.push('nested interactive control');
          if (shots) await page.screenshot({ path: join(shots, `${screen}-${width}-${language}.png`) });
          if (screen === 'money') {
            await page.locator('main a.crm-record-row[href="#/invoices"]').click();
            await page.locator('main a.crm-record-row').filter({ hasText: 'INV-2026-00001' }).waitFor({ state: 'visible' });
          }
          console.log(`${problems.length ? 'FAIL' : 'ok  '} ${label}: ${metrics.rows.length} rows, min height ${Math.round(Math.min(...metrics.rows.map(row => row.height)))}px`);
          failures.push(...problems.map(problem => `${label}: ${problem}`));
        } catch (error) {
          console.error(`${label}: ${error instanceof Error ? error.message : String(error)}`);
          failures.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
          await context.close();
        }
      }
    }
  }

  // Messages on a phone: the list fits the width with readable channel names,
  // and a conversation opens with its newest message above the sticky
  // composer, which sits just above the tab bar even when the chat is short.
  // "conversation" also loads the new-sender panels after the messages.
  for (const width of [360, 375, 390, 393, 430, 440]) {
    for (const { code: language } of LANGUAGES) {
      for (const screen of ['inbox', 'conversation', 'short-conversation', 'photo-conversation']) {
        const label = `messages ${screen} ${width}px ${language}`;
        const context = await browser.newContext({
          viewport: { width, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true,
        });
        try {
          await context.addInitScript(lang => localStorage.setItem('vishar-crm-language', lang), language);
          const origin = new URL(url).origin;
          await context.route('**/*', route =>
            new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
          const page = await context.newPage();
          await page.goto(new URL(`?screen=${screen}`, url).href);
          const problems = [];
          if (screen === 'inbox') {
            await page.locator('.msg-rows a, .msg-rows li').first().waitFor({ state: 'visible' });
            const m = await page.evaluate(() => ({
              width: window.innerWidth, scrollWidth: document.documentElement.scrollWidth,
              cut: [...document.querySelectorAll('.msg-segment-label')]
                .filter(el => el.offsetParent && el.scrollWidth > el.clientWidth + 1).map(el => el.textContent),
            }));
            if (m.scrollWidth > m.width + 1) problems.push(`page ${m.scrollWidth}px wider than ${m.width}px`);
            if (m.cut.length) problems.push(`channel names cut: ${m.cut.join(', ')}`);
          } else {
            await page.locator('.chat-bubble').first().waitFor({ state: 'visible' });
            if (screen === 'conversation') await page.locator('.chat-decision').first().waitFor({ state: 'visible' });
            if (screen === 'photo-conversation') await page.locator('.chat-photo img').first().waitFor({ state: 'visible' });
            // Let late panels settle the opening position.
            await page.waitForTimeout(600);
            const m = await page.evaluate(() => {
              const bubbles = document.querySelectorAll('.chat-bubble');
              const last = bubbles[bubbles.length - 1].getBoundingClientRect();
              const composer = document.querySelector('.chat-composer-wrap').getBoundingClientRect();
              const tabbar = document.querySelector('.tabbar').getBoundingClientRect();
              return {
                width: window.innerWidth, scrollWidth: document.documentElement.scrollWidth,
                lastTop: last.top, lastBottom: last.bottom, composerTop: composer.top,
                composerBottom: composer.bottom, tabbarTop: tabbar.top,
                photoOverflow: [...document.querySelectorAll('.chat-photo')].some(photo => {
                  const p = photo.getBoundingClientRect();
                  const b = photo.closest('.chat-bubble').getBoundingClientRect();
                  return p.right > b.right + 1 || p.left < b.left - 1;
                }),
              };
            });
            if (m.scrollWidth > m.width + 1) problems.push(`page ${m.scrollWidth}px wider than ${m.width}px`);
            if (m.lastBottom > m.composerTop + 1 || m.lastTop < 0) problems.push('newest message hidden behind the composer or off screen');
            if (m.photoOverflow) problems.push('a photo is wider than its bubble');
            if (m.tabbarTop - m.composerBottom > 24) problems.push(`composer floats ${Math.round(m.tabbarTop - m.composerBottom)}px above the tab bar`);
          }
          if (shots) await page.screenshot({ path: join(shots, `messages-${screen}-${width}-${language}.png`) });
          // This exercises focus/blur chrome, not a physical iOS keyboard.
          // The offline fixture never submits or sends a message.
          if (screen === 'short-conversation') {
            const reply = page.locator('#conversation-reply');
            await reply.waitFor({ state: 'visible' });
            await reply.focus();
            const focused = await page.evaluate(() => ({
              fieldFocused: document.activeElement?.id === 'conversation-reply',
              composing: document.documentElement.classList.contains('chat-composing'),
              navHidden: getComputedStyle(document.querySelector('.tabbar')).display === 'none',
            }));
            if (!focused.fieldFocused || !focused.composing || !focused.navHidden) {
              problems.push('reply focus does not hide mobile navigation');
            }
            await reply.blur();
            const restored = await page.evaluate(() => ({
              composing: document.documentElement.classList.contains('chat-composing'),
              navVisible: getComputedStyle(document.querySelector('.tabbar')).display !== 'none',
            }));
            if (restored.composing || !restored.navVisible) problems.push('mobile navigation not restored after reply blur');
          }
          console.log(`${problems.length ? 'FAIL' : 'ok  '} ${label}`);
          failures.push(...problems.map(problem => `${label}: ${problem}`));
        } catch (error) {
          console.error(`${label}: ${error instanceof Error ? error.message : String(error)}`);
          failures.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
          await context.close();
        }
      }
    }
  }

  // Measure actual calendar date and hour labels in the rendered App.
  // Adjacent-month dates are selectable, and the hour ruler is operational text.
  for (const width of [390, 639, 640, 1280]) {
    for (const { code: language } of LANGUAGES) {
      const label = `calendar label contrast ${width}px ${language}`;
      const context = await browser.newContext({ viewport: { width, height: 844 } });
      await context.addInitScript(lang => localStorage.setItem('vishar-crm-language', lang), language);
      const page = await context.newPage();
      try {
        await page.goto(url + '?screen=calendar', { waitUntil: 'networkidle' });
        async function verify(selector) {
          await page.waitForSelector(selector);
          const ratios = await page.evaluate(sel => {
            const rgba = value => {
              if (value === 'transparent') return [0,0,0,0];
              const m = /^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)$/.exec(value);
              if (!m) throw Error('Unsupported calendar color: ' + value);
              return [Number(m[1]),Number(m[2]),Number(m[3]),m[4] === undefined ? 1 : Number(m[4])];
            };
            const over = (f,b) => f.slice(0,3).map((v,i)=>v*f[3]+b[i]*(1-f[3]));
            const lin = n => (n/=255)<=.04045?n/12.92:((n+.055)/1.055)**2.4;
            const lum = v => .2126*lin(v[0])+.7152*lin(v[1])+.0722*lin(v[2]);
            return [...document.querySelectorAll(sel)].filter(el=>el.getClientRects().length&&el.textContent.trim()).map(el=>{
              const chain=[];
              for(let node=el;node;node=node.parentElement)chain.unshift(getComputedStyle(node));
              let bg=[255,255,255];
              for(const style of chain){
                if(style.backgroundImage!=='none'||Number(style.opacity)!==1)throw Error('Complex calendar background needs explicit review');
                bg=over(rgba(style.backgroundColor),bg);
              }
              const fg=over(rgba(getComputedStyle(el).color),bg),a=lum(fg),b=lum(bg);
              return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
            });
          }, selector);
          if (!ratios.length) failures.push(label + ': no rendered text for ' + selector);
          else {
            const min=Math.min(...ratios);
            console.log(`${label}: ${selector} minimum ${min.toFixed(2)}:1 (${ratios.length} labels)`);
            if(min<4.5)failures.push(label + ': ' + selector + ' contrast below 4.5:1');
          }
        }
        await verify('.calendar-day.outside-month .calendar-day-number');
        if (width < 640) {
          const switchTargets = await page.locator('.calendar-view-switch button').evaluateAll(buttons =>
            buttons.map(button => {
              const { width, height } = button.getBoundingClientRect();
              return { width, height };
            }),
          );
          if (switchTargets.length !== 3 || switchTargets.some(target => target.width < 44 || target.height < 44)) {
            const message = label + ': Calendar view controls must all be at least 44×44 CSS px';
            console.error(message);
            failures.push(message);
          }
        } else {
          const desktopMinHeights = await page.locator('.calendar-view-switch button').evaluateAll(
            buttons => buttons.map(button => getComputedStyle(button).minHeight),
          );
          if (desktopMinHeights.length !== 3 || desktopMinHeights.some(height => height !== '38px')) {
            failures.push(label + ': Desktop calendar controls must retain their 38px minimum height');
          }
        }
        if (width === 639 || width === 640) {
          const problems = await page.locator('.calendar-view-switch button').evaluateAll(buttons => {
            const rects = buttons.map(button => button.getBoundingClientRect());
            const vw = document.documentElement.clientWidth;
            const vh = document.documentElement.clientHeight;
            const problems = [];
            for (const [i, rect] of rects.entries()) {
              if (rect.width <= 0 || rect.height <= 0 || rect.left < 0 || rect.right > vw ||
                  rect.top < 0 || rect.bottom > vh) {
                problems.push(`button ${i + 1} is outside the visible viewport`);
                continue;
              }
              const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
              if (!hit || !buttons[i].contains(hit)) problems.push(`button ${i + 1} is not hit-testable`);
              if (rects.slice(0, i).some(previous => rect.left < previous.right && rect.right > previous.left &&
                  rect.top < previous.bottom && rect.bottom > previous.top)) {
                problems.push(`button ${i + 1} overlaps another calendar control`);
              }
            }
            return problems;
          });
          if (problems.length) failures.push(label + ': ' + problems.join('; '));
        }
        await page.locator('.calendar-view-switch button').filter({hasText: language==='ru'?'Неделя':'Week'}).click();
        await verify('.week-gutter-slot');
      } catch(error) {
        failures.push(label + ': ' + error.message);
      } finally { await context.close(); }
    }
  }

} finally {
  await browser.close();
  await server.close();
}

if (failures.length > 0) {
  console.error(`\n${failures.length} mobile layout problem(s).`);
  process.exit(1);
}
console.log('\nStatistics, record navigation, Money/Settings/Invoices rows and Messages pass the checked viewports.');
