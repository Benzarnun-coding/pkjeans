import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { autoFillNote } from './autoFill.ts';
import { sendNotePurchase } from './notePurchases.ts';
import { loadPage2, markSecond, noteGate, page2Status, savePage2, secondCustomers } from './page2.ts';
import { loadOrders, recreditDates, saveOrders, type StoredOrder } from './p365.ts';
import { AUTO_BY } from './p365Fetch.ts';
import { savePages, setSplit } from './pageSplit.ts';
import { sqliteD1 } from './sqliteD1.ts';

const sql = (name: string) => String(readFileSync(new URL(`../migrations/${name}`, import.meta.url).pathname));
const SCHEMA = `${sql('0089_second_page.sql')}
  CREATE TABLE meta_capi (key TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE order_notes (mid TEXT PRIMARY KEY, psid TEXT, at TEXT, text TEXT, name_hash TEXT, filled_at TEXT, filled_by TEXT, fill_order_no INTEGER, fill_error TEXT);
  CREATE TABLE note_purchases (mid TEXT PRIMARY KEY, psid TEXT, at TEXT, value REAL, status TEXT, detail TEXT, sent_at TEXT);
  CREATE TABLE chat_messages (mid TEXT, psid TEXT, at TEXT);
  CREATE TABLE ad_referrals (psid TEXT, name_hash TEXT, campaign_id TEXT, ad_id TEXT, at TEXT);
  CREATE TABLE runs (id INTEGER PRIMARY KEY, run_at TEXT, trigger TEXT, dry_run INTEGER, summary TEXT, report TEXT);`;
const NOTE = { mid: 'm1', psid: 'S1', at: '2026-12-29T05:00:00.000Z', text: '801/1 ไซส์ 32 1ตัว 299 ปลายทาง', name_hash: null } as any;

test('customers of a delivery: page two entries only, an echo names its recipient', () => {
  const e = (id: string, sender: string, recipient: string, echo = false) => ({ id, messaging: [{ sender: { id: sender }, recipient: { id: recipient }, message: { is_echo: echo } }] });
  assert.deepEqual(secondCustomers([e('P2', 'S1', 'P2'), e('P2', 'P2', 'S2', true), e('P1', 'M1', 'P1'), e('P1', 'P1', 'M2', true)], 'P2').sort(), ['S1', 'S2']);
});

test('switches start at dry; "on" holds for notes typed after it; page one is not gated here', async () => {
  const { d1 } = sqliteD1(SCHEMA);
  await markSecond(d1, ['S1', 'S1']);
  assert.equal(await noteGate(d1, { psid: 'M1', at: NOTE.at }, 'fill'), null);
  assert.equal((await noteGate(d1, NOTE, 'fill'))!.mode, 'dry');
  await savePage2(d1, { fill: 'on' }, new Date('2026-12-29T06:00:00Z'));
  assert.equal((await noteGate(d1, NOTE, 'fill'))!.mode, 'off');
  assert.equal((await noteGate(d1, { ...NOTE, at: '2026-12-29T06:01:00.000Z' }, 'fill'))!.mode, 'on');
  assert.equal((await loadPage2(d1)).rules, 'dry');
});

test('purchases cannot go on without a dataset of page two, nor with the main page\'s', async () => {
  const { d1, raw } = sqliteD1(SCHEMA);
  raw.exec("INSERT INTO meta_capi VALUES ('dataset_id', '444444')");
  await assert.rejects(savePage2(d1, { purchases: 'on' }), /Dataset/);
  await assert.rejects(savePage2(d1, { dataset_id: '444444', purchases: 'on' }), /เพจหลัก/);
  assert.equal((await savePage2(d1, { dataset_id: '555555', purchases: 'on' })).purchases, 'on');
  await assert.rejects(savePage2(d1, { max_total: 0 }), /เพดาน/);
  await assert.rejects(savePage2(d1, { rules: 'yes' }), /โหมด/);
});

test('dry: a page-two note opens no bill and sends nothing to Meta, even when the main page is live; both are written down', async (t) => {
  const { d1, raw } = sqliteD1(SCHEMA);
  raw.exec("INSERT INTO meta_capi VALUES ('mode', 'live'), ('dataset_id', '444444'), ('source', 'note'), ('auto_fill', 'on')");
  await markSecond(d1, ['S1']);
  const writes: string[] = [];
  t.mock.method(globalThis, 'fetch', async (u: any, init?: RequestInit) => {
    if ((init?.method ?? 'GET') !== 'GET') writes.push(String(u));
    return new Response('{"orders":[],"products":[]}');
  });
  const env = { DB: d1, META_ACCESS_TOKEN: 't', P365_COOKIE: 'c' } as any;
  assert.equal((await sendNotePurchase(env, NOTE)).status, 'off');
  assert.equal((await sendNotePurchase(env, NOTE, { force: true })).status, 'off');
  assert.equal((await autoFillNote(env, NOTE)).status, 'skipped');
  assert.deepEqual(writes, []);
  assert.equal(raw.prepare('SELECT count(*) n FROM note_purchases').get()!.n, 0);
  assert.deepEqual(raw.prepare('SELECT kind FROM page2_dry ORDER BY kind').all().map((r: any) => r.kind), ['fill', 'purchase']);
  assert.equal((await page2Status(d1)).dry.length, 2);
});

test('credit: page two\'s bills go to page two\'s ads only, and a run for page two leaves the main page\'s credits alone', async () => {
  const DAY = '2026-12-22';
  const { d1, raw } = sqliteD1(`${SCHEMA}
    ${sql('0010_p365_orders.sql').replace(/ALTER TABLE ad_referrals[^;]*;/, '')}
    ${sql('0086_order_pages.sql')}
    CREATE TABLE conversion_hours (date TEXT, campaign_id TEXT, hour TEXT, purchases REAL, value REAL);
    CREATE TABLE meta_adjustments (date TEXT, campaign_id TEXT, hour TEXT, purchases REAL, value REAL, reason TEXT, created_by TEXT, created_at TEXT);`);
  const bill = (no: string, total: number, hash: string | null): StoredOrder => ({ order_no: no, date: DAY, created_at: `${DAY}T03:15:00.000Z`, total, subtotal: null, discount: null, shipping: 0, cost: 100, payment: 'transfer', paid_at: null, units: 1, items: [], name_hash: hash, campaign_id: null, match: 'none' });
  await saveOrders(d1, [bill('1', 500, null), bill('2', 848, null), bill('3', 299, 'h3')], AUTO_BY);
  await savePages(d1, [{ order_no: '1', date: DAY, page: 'main', opener: null }, { order_no: '2', date: DAY, page: 'second', opener: null }, { order_no: '3', date: DAY, page: 'second', opener: null }]);
  await setSplit(d1, true);
  raw.exec(`INSERT INTO conversion_hours VALUES ('${DAY}', 'c1', '10:00', 1, 500), ('${DAY}', 'c1', '10:00', 1, 848);
    INSERT INTO conversion_hours2 VALUES ('${DAY}', 'p2', '10:00', 1, 848);
    INSERT INTO second_psids VALUES ('S3', 'x');
    INSERT INTO ad_referrals VALUES ('S3', 'h3', 'p2b', 'a', '${DAY}T02:00:00.000Z')`);
  const credits = async (of: 'main' | 'second') => Object.fromEntries((await loadOrders(d1, [DAY], of)).map((o) => [o.order_no, o.campaign_id]));
  await recreditDates(d1, [DAY], 'second');
  assert.deepEqual(await credits('second'), { 1: null, 2: 'p2', 3: 'p2b' });
  assert.deepEqual(await credits('main'), { 1: null, 2: null, 3: null });
  await recreditDates(d1, [DAY]);
  assert.deepEqual(await credits('main'), { 1: 'c1', 2: null, 3: null });
  assert.deepEqual(await credits('second'), { 1: null, 2: 'p2', 3: 'p2b' });
});
