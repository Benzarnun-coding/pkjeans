// Browser check before deploy: runs the site locally (mock Meta, made-up data in a throwaway local D1), opens the
// pages people use and clicks through the training room the way staff do. Fails on any page error, failed /api
// call or missing element. `npm run e2e`; the deploy workflows run it before deploying.
// Things that need real keys (Claude, Meta) aren't exercised — they answer "not set" locally and that's expected.

import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const root = new URL('../../', import.meta.url).pathname;
const port = 8799, base = `http://127.0.0.1:${port}`;
const state = mkdtempSync(join(tmpdir(), 'ads-web-e2e-'));
const devVars = join(root, '.dev.vars');
const ownVars = !existsSync(devVars);
if (ownVars) writeFileSync(devVars, 'DEV_BYPASS_AUTH=true\nDEV_MOCK_META=true\n');

const sh = (args) => execFileSync('npx', args, { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
const errors = [];
let dev;
try {
  sh(['vite', 'build']);
  sh(['wrangler', 'd1', 'migrations', 'apply', 'DB', '--local', '--persist-to', state]);
  sh(['wrangler', 'd1', 'execute', 'DB', '--local', '--persist-to', state, '--file', 'scripts/e2e/seed.sql']);
  dev = spawn('npx', ['wrangler', 'dev', '--port', String(port), '--ip', '127.0.0.1', '--persist-to', state], { cwd: root, stdio: 'ignore' });
  for (let i = 0; ; i++) {
    if ((await fetch(`${base}/api/me`).catch(() => null))?.ok) break;
    if (i > 60) throw new Error('local server did not start');
    await new Promise((r) => setTimeout(r, 1000));
  }

  const browser = await chromium.launch(process.env.E2E_CHROMIUM ? { executablePath: process.env.E2E_CHROMIUM } : {}) // cloud sessions: E2E_CHROMIUM=/opt/pw-browsers/chromium;
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', (e) => errors.push(`page error on ${page.url()}: ${e.message}`));
  page.on('response', (r) => {
    // 400s from "no API key here" are expected locally; 500s never are.
    if (r.url().includes('/api/') && r.status() >= 500) errors.push(`HTTP ${r.status()} ${r.request().method()} ${r.url()}`);
  });
  const step = async (name, f) => { try { await f(); console.log(`ok  ${name}`); } catch (e) { errors.push(`${name}: ${e.message.split('\n')[0]}`); console.log(`ERR ${name}`); } };
  const visible = (sel) => page.locator(sel).first().waitFor({ state: 'visible', timeout: 10_000 });

  // Every page in the link bar loads and shows the bar.
  for (const path of ['/', '/catalog', '/catalog/orders', '/catalog/sales', '/catalog/profit', '/catalog/profit/sku', '/catalog/stock', '/catalog/todo', '/botkb', '/requests', '/studio/posts', '/studio', '/studio/train', '/studio/sets', '/brain']) {
    await step(`open ${path}`, async () => { await page.goto(base + path); await visible('.site-nav'); });
  }

  await step('วัตถุดิบ: add a style card with a picture, a caption example, open a product', async () => {
    await page.goto(`${base}/studio`);
    await page.fill('input[placeholder^="ชื่อสไตล์"]', 'e2e style');
    await page.click('button:has-text("เพิ่มสไตล์")');
    await visible('.style-card:has-text("e2e style")');
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    await page.setInputFiles('.style-card input[type=file]', { name: 'a.png', mimeType: 'image/png', buffer: png });
    await visible('.style-card .thumb img');
    await page.fill('textarea[placeholder="วางแคปชัน"]', 'e2e caption');
    await page.fill('input[placeholder^="ชอบเพราะ"]', 'short');
    await page.click('.new-example button:has-text("เพิ่ม")');
    await visible('.example:has-text("e2e caption")');
    await page.locator('.product-row [role=button]').first().click();
  });

  await step('โพสต์ที่ยิงอยู่: code box suggests by name and saves', async () => {
    await page.goto(`${base}/studio/posts`);
    const box = page.locator('.post-card:has-text("REV 5011") .code-picker input');
    await box.fill('ขาตรง');
    await page.locator('.suggest li:has-text("5011")').click();
    await page.waitForResponse((r) => r.url().includes('/meta-posts/code'));
  });

  await step('ห้องฝึก ภาพ: prompt, upload two images, judge the pair', async () => {
    await page.goto(`${base}/studio/train`);
    await page.click('button:has-text("🖼 ฝึกภาพ")');
    await page.fill('.product-picker input', '801');
    await page.locator('.product-picker .suggest li:has-text("801")').first().click();
    await visible('.product-picker .picked');
    await page.locator('.image-tools select').first().selectOption({ label: 'e2e style' });
    await page.click('button:has-text("ขอ prompt สำหรับ ChatGPT")');
    await visible('.kb-paste textarea');
    const jpg = (n) => ({ name: `${n}.png`, mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') });
    await page.setInputFiles('.image-tools input[type=file]', [jpg('a'), jpg('b')]);
    await visible('.uploaded-row');
    await visible('.pair .cand');
    await page.locator('.pair .cand button:has-text("ดีกว่า")').first().click();
    await page.waitForResponse((r) => r.url().includes('/api/studio/judge'));
  });

  await step('ห้องจับคู่: lists the product with a passed image', async () => {
    await page.goto(`${base}/studio/sets`);
    await visible('button:has-text("801")');
  });

  await step('เก็บบิลที่เติมทีหลัง: starts off, the owner can switch it on', async () => {
    await page.goto(`${base}/#sales`);
    const card = page.locator('.banner:has-text("เก็บบิลที่เติมทีหลัง")').last();
    await card.locator('text=ปิดอยู่').waitFor({ timeout: 10_000 });
    if (process.env.E2E_SHOTS) await card.screenshot({ path: `${process.env.E2E_SHOTS}/late.png` });
    await card.locator('button:has-text("(เจ้าของ)")').click();
    await card.locator('text=เปิดอยู่').waitFor({ timeout: 10_000 });
  });

  await step('แยกเพจ: starts off; switch on, choose a page, look at one page on ยอดขาย and กำไร', async () => {
    const range = async () => { await page.locator('input[type=date]').first().fill('2026-12-20'); await page.locator('input[type=date]').nth(1).fill('2026-12-22'); };
    await page.goto(`${base}/catalog/sales`);
    await range();
    await visible('.page-bills:has-text("แยกเพจปิดอยู่")');
    if (await page.locator('[aria-label="เพจ"]').count()) throw new Error('page tabs show while the split is off');
    await page.click('.page-bills button:has-text("เปิดแยกเพจ")');
    await visible('.page-bills button:has-text("ปิดแยกเพจ")');
    await visible('[aria-label="เพจ"]');
    const row = page.locator('.page-bills tr:has-text("#90002")');
    await Promise.all([page.waitForResponse((r) => r.url().includes('/api/page-split/bill') && r.ok()), row.locator('button:has-text("เพจสอง")').click()]);
    await visible('.page-bills summary:has-text("ที่เลือกเอง")');
    await page.goto(`${base}/catalog/profit`);
    await range();
    await page.click('[aria-label="เพจ"] button:has-text("เพจสอง")');
    await visible('.error:has-text("อ่านค่าแอดเพจสองไม่ได้")');
    await visible('.kpi:has-text("599")');
    if (process.env.E2E_SHOTS) for (const [w, h] of [[1280, 900], [375, 812]]) for (const colorScheme of ['light', 'dark']) {
      await page.setViewportSize({ width: w, height: h }); await page.emulateMedia({ colorScheme });
      for (const p of ['sales', 'profit']) {
        await page.goto(`${base}/catalog/${p}`); await range(); await visible('[aria-label="เพจ"]'); await page.waitForTimeout(700);
        const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        if (wide > 0) console.log(`wide ${p} ${w}: ${wide}px`);
        await page.screenshot({ path: `${process.env.E2E_SHOTS}/${p}-${w}-${colorScheme}.png`, fullPage: true });
      }
    }
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  await step('ภาพรวม: switch between เพจหลัก, เพจสอง and รวม', async () => {
    await page.goto(`${base}/`);
    await visible('.page-switch');
    await visible('h2:has-text("เทียบสองเพจ")');
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/all.png` });
    await page.click('.page-switch button:has-text("เพจสอง")');
    await page.locator('.scoreboard').waitFor({ state: 'detached' });
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/second.png` });
    await page.reload();
    await visible('.page-switch button.on:has-text("เพจสอง")');
    await page.click('.page-switch button:has-text("เพจหลัก")');
    await visible('.meta-line');
    await page.click('.page-switch button:has-text("รวม")');
    await visible('h2:has-text("เทียบสองเพจ")');
    // Page two's account isn't mocked in the Worker: answer its one read here to see on/off, budget and the Meta label.
    const row = (id, name, spend, active, daily_budget) => ({ id, name, spend, purchases: 1, purchase_value: 299, active, daily_budget, own_budget: daily_budget !== null, stage_id: null });
    await page.route('**/api/page-two?*', (r) => r.fulfill({ json: { on: true, since: '2026-12-15', from: '2026-12-29', to: '2026-12-29', error: null, status_error: null, campaigns: [row('1', 'P2 on', 20, true, 50), row('2', 'P2 off', 30, false, null)] } }));
    const cards = await (await page.request.get(`${base}/api/overview?window=today`)).json();
    const like = (id, name, status, spend) => ({ ...cards.campaigns[0], id, name, status, stage_id: null, mode: 'stage', daily_budget: 50, adsets: [], metrics: { ...cards.campaigns[0].metrics, spend, purchases: 1, purchase_value: 299 } });
    await page.route('**/api/overview?*page=second*', (r) => r.fulfill({ json: { ...cards, campaigns: [like('1', 'P2 on', 'ACTIVE', 20), like('2', 'P2 off', 'PAUSED', 30)], last_run: { run_at: '2026-12-29T13:00:00Z', summary: 'P2 run', dry_run: false } } }));
    await page.route('**/api/preview?page=second', (r) => r.fulfill({ json: { dry_run: false, kill_switch: false, items: [], notes: [], breakevens: null } }));
    await page.reload();
    await visible('.meta-line:has-text("เพจสอง 1")');
    await page.click('.page-switch button:has-text("เพจสอง")');
    // The same tabs and table as the main page, with page two's campaigns only.
    await page.click('.stage-tab:has-text("ทุกกลุ่มรวมกัน")');
    await visible('.meta-line:has-text("P2 run")');
    await visible('.tr.campaign:has-text("P2 on")');
    await visible('.tr.campaign.paused:has-text("P2 off")');
    if (await page.locator('.tr.campaign').count() !== 2) throw new Error("another page's campaigns are in page two's table");
    await page.click('.tr.campaign:has-text("P2 on") .name-link');
    await visible('.budget-field input[value="50"]');
    await page.keyboard.press('Escape');
    // A stage picked for a page-two campaign is saved (the board's own read is answered above, so look at the request).
    const pick = page.waitForResponse((r) => r.url().includes('/api/bulk/stage'));
    await page.check('[aria-label="เลือก P2 on"]');
    await page.selectOption('[aria-label="ย้ายไปกลุ่ม"]', { index: 1 });
    await page.click('.dialog-actions button:has-text("ย้าย")');
    if (!(await pick).ok()) throw new Error('stage not saved');
    await page.click('[aria-label="ช่วงเวลา"] button:has-text("วันนี้")');
    await visible('.meta-count:has-text("Meta นับ")');
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/second-today.png`, fullPage: true });
    // Today's bills from Page365, answered here as well (no Page365 login in this run).
    const b = (orders, revenue) => ({ orders, revenue });
    await page.route('**/api/today-bills', (r) => r.fulfill({ json: { on: true, date: '2026-12-29', at: '2026-12-29T08:40:00Z', left: 0, error: null, pages: { main: b(80, 40000), second: b(16, 7000), unknown: b(0, 0) } } }));
    await page.reload();
    await page.click('[aria-label="ช่วงเวลา"] button:has-text("วันนี้")');
    await visible('.kpi:has-text("ออเดอร์ · บิล Page365"):has-text("16")');
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/second-bills.png`, fullPage: true });
    await page.click('.page-switch button:has-text("รวม")');
    await visible('.kpi:has-text("ออเดอร์ · บิล Page365"):has-text("96")');
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/all-bills.png`, fullPage: true });
    await page.unroute('**/api/today-bills');
    await visible('.tr.campaign:has-text("P2 on"):has-text("เพจสอง")');
    await page.unroute('**/api/page-two?*');
    await page.unroute('**/api/overview?*page=second*');
    await page.unroute('**/api/preview?page=second');
    await page.click('.page-switch button:has-text("รวม")');
  });

  await step('เพจสองทำงานเอง: every part starts at ทดลอง; purchases cannot go live without a dataset', async () => {
    await page.goto(`${base}/#settings`);
    const card = page.locator('section.card:has(h2:has-text("เพจสอง (Stm Shop) ทำงานเอง"))');
    await card.locator('.segmented').first().waitFor();
    if (await card.locator('.segmented button.on:has-text("ทดลอง")').count() !== 4) throw new Error('a part does not start at ทดลอง');
    await card.locator('[aria-label="กฎแอด"] button:has-text("ปิด")').click();
    await card.locator('[aria-label="กฎแอด"] button.on:has-text("ปิด")').waitFor();
    await card.locator('[aria-label="ส่งยอดซื้อให้ Meta"] button:has-text("ทำจริง")').click();
    await page.click('.dialog-actions button:has-text("เปิดทำจริง")');
    await visible('.toast:has-text("Dataset")');
    if (await card.locator('[aria-label="ส่งยอดซื้อให้ Meta"] button.on:has-text("ทดลอง")').count() !== 1) throw new Error('purchases went on without a dataset');
    if (process.env.E2E_SHOTS) await card.screenshot({ path: `${process.env.E2E_SHOTS}/page2.png` });
  });

  await step('the manual PDF is served', async () => {
    const r = await fetch(`${base}/studio-guide.pdf`);
    if (!r.ok || !(r.headers.get('content-type') ?? '').includes('pdf')) throw new Error(`HTTP ${r.status}`);
  });

  await browser.close();
} catch (e) {
  errors.push(String(e?.message ?? e));
} finally {
  dev?.kill();
  if (ownVars) rmSync(devVars, { force: true });
  rmSync(state, { recursive: true, force: true });
}

if (errors.length) {
  console.error(`\n${errors.length} problem(s):\n- ${errors.join('\n- ')}`);
  process.exit(1);
}
console.log('\nbrowser check passed');
