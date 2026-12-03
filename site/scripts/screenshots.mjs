// Screenshots of the built site at desktop and phone widths, for looking at the real result:
//   node site/scripts/screenshots.mjs <base url> <out dir>
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const { chromium } = createRequire(join(ROOT, 'package.json'))('playwright');
const [base, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const pages = [['home', '#scan'], ['vault', '#vault'], ['move', '#move'], ['swap-entry', '#vault?buy=0x32193Afd14c53f12c45A4c04ECA9F7Ba98e3ec71'], ['tripwire', '#tripwire'], ['launch', '#launch'], ['launch-new', '#launch/new'], ['docs', '#docs'], ['keys', '#launch/keys'], ['coin', '#coin/0x32193Afd14c53f12c45A4c04ECA9F7Ba98e3ec71']];
const sizes = [['desktop', 1440, 900], ['phone', 390, 844]];
const browser = await chromium.launch();
try {
  for (const [label, width, height] of sizes) {
    const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    for (const [name, hash] of pages) {
      await page.goto(`${base}/${hash}`, { waitUntil: 'domcontentloaded', timeout: 45_000 }).catch(() => {});
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(700);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      await page.screenshot({ path: join(out, `${label}-${name}.png`), fullPage: true });
      console.log(`${label} ${name}  horizontal overflow ${overflow}px`);
    }
    await ctx.close();
  }
} finally {
  await browser.close();
}
