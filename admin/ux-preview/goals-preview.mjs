// One self-contained preview file of the net goal rings, checked in Chromium.
// Usage: node ux-preview/goals-preview.mjs <output dir>
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const admin = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(process.argv[2] ?? 'goals-preview');
mkdirSync(out, { recursive: true });

const { output } = await build({
  configFile: false, root: join(admin, 'ux-preview'), publicDir: false, plugins: [react()], logLevel: 'error',
  build: { write: false, modulePreload: false, rollupOptions: { input: join(admin, 'ux-preview/goals.html') } },
});
const pick = (end) => output.find((file) => file.fileName.endsWith(end));
const css = String(pick('.css').source).replace(/url\(["']?(\/fonts\/[^"')]+)["']?\)/g, (_, path) =>
  `url(data:font/woff2;base64,${readFileSync(join(admin, 'public', path)).toString('base64')})`);
const html = String(pick('.html').source)
  .replace(/<script type="module"[^>]*><\/script>/, '')
  .replace(/<link rel="stylesheet"[^>]*>/, () => `<style>${css}</style>`)
  .replace('</body>', () => `<script type="module">${pick('.js').code.replaceAll('</script', '<\\/script')}</script></body>`);
const file = join(out, 'goal-rings.html');
writeFileSync(file, html);

const executablePath = '/opt/pw-browsers/chromium';
const browser = await chromium.launch(existsSync(executablePath) ? { executablePath } : {});
const problems = [];
try {
  for (const [name, width, language] of [['narrow', 320, 'ru'], ['phone', 390, 'ru'], ['desktop', 1280, 'en']]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: 2, timezoneId: 'America/New_York' });
    page.on('pageerror', (error) => problems.push(`${name}: ${error}`));
    await page.addInitScript((lang) => localStorage.setItem('vishar-crm-language', lang), language);
    await page.goto(pathToFileURL(file).href);
    const ring = page.locator('.finance-goal');
    await ring.first().waitFor();
    const shot = async (label) => {
      await page.waitForTimeout(550);
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (wide > 0) problems.push(`${name} ${label}: ${wide}px of horizontal overflow`);
      await page.screenshot({ path: join(out, `${name}-${label}.png`), fullPage: true });
    };
    await shot('closed');
    // Keyboard only: Tab to the second artist, Enter opens, Escape closes.
    await ring.nth(1).focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    if (await ring.nth(2).getAttribute('aria-expanded') !== 'true') problems.push(`${name}: Enter did not open the ring`);
    await shot('open');
    await page.keyboard.press('Escape');
    if (await page.locator('.finance-goals-detail').count()) problems.push(`${name}: Escape did not close the detail`);
    await ring.first().click();
    await page.locator('.finance-goals-toggle input').check();
    await shot('forecast');
    for (const target of await page.locator('.finance-goals button').all()) {
      const box = await target.boundingBox();
      if (box.width < 44 || box.height < 44) problems.push(`${name}: a control is ${box.width}x${box.height}`);
    }
    await page.locator('[data-case="price"]').click();
    await ring.first().click();
    await shot('incomplete');
    await page.locator('[data-case="off"]').click();
    if (await page.locator('.finance-goals').count()) problems.push(`${name}: the card shows without configuration`);
    await page.close();
  }
} finally {
  await browser.close();
}
problems.forEach((problem) => console.error(problem));
console.log(`${file} (${Math.round(html.length / 1024)} KB), problems: ${problems.length}`);
if (problems.length) process.exitCode = 1;
