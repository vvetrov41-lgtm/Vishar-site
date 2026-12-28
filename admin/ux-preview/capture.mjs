// Screenshots of the UX preview at phone and desktop widths.
// Usage: node ux-preview/capture.mjs <output dir> [en|ru] [screen,screen]
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const admin = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(process.argv[2] ?? 'ux-preview-shots');
const language = process.argv[3] ?? 'en';
const only = process.argv[4]?.split(',');
mkdirSync(out, { recursive: true });
const CLIENT = 'c0000000-0000-4000-8000-000000000000';
const SCREENS = {
  today: '/', inbox: '/inbox', conversation: '/inbox/d0000000-0000-4000-8000-000000000001',
  calendar: '/appointments', appointment: '/appointments/50000000-0000-4000-8000-000000000001',
  clients: '/clients', client: `/clients/${CLIENT}`, projects: '/projects',
  project: '/projects/b0000000-0000-4000-8000-000000000000', payments: '/payments', deposits: '/payments', enquiries: '/enquiries',
};
const VIEWPORTS = {
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  desktop: { viewport: { width: 1440, height: 900 } },
};

const server = await createServer({
  configFile: false, root: join(admin, 'ux-preview'), publicDir: join(admin, 'public'), plugins: [react()], logLevel: 'error',
  server: { port: 0, fs: { allow: [admin] } },
});
await server.listen();
const executablePath = '/opt/pw-browsers/chromium';
const browser = await chromium.launch(existsSync(executablePath) ? { executablePath } : {});
let failed = false;
try {
  await Promise.all(Object.entries(VIEWPORTS).map(async ([device, options]) => {
    const context = await browser.newContext({ ...options, deviceScaleFactor: 2, timezoneId: 'Europe/London', locale: 'en-GB' });
    await context.addInitScript((lang) => localStorage.setItem('vishar-crm-language', lang), language);
    const page = await context.newPage();
    page.on('pageerror', (error) => { failed = true; console.error(device, String(error)); });
    await page.clock.setFixedTime('2026-10-14T08:20:00Z');
    for (const [name, path] of Object.entries(SCREENS)) {
      if (only && !only.includes(name)) continue;
      await page.goto(`${server.resolvedUrls.local[0]}?path=${encodeURIComponent(path)}`);
      await page.locator('#main').waitFor();
      await page.waitForTimeout(900);
      if (name === 'deposits') {
        await page.locator('#main button', { hasText: 'Vladimir' }).click();
        await page.waitForTimeout(900);
      }
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (wide > 0) { failed = true; console.error(`${device} ${name}: ${wide}px of horizontal overflow`); }
      await page.screenshot({ path: join(out, `${device}-${name}-${language}.png`) });
      await page.screenshot({ path: join(out, `${device}-${name}-${language}-full.png`), fullPage: true });
    }
    await context.close();
  }));
} finally {
  await browser.close();
  await server.close();
}
if (failed) process.exitCode = 1;
