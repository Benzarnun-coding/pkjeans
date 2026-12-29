import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ensureDraft } from './autoFill.ts';
import { billName } from './p365fill.ts';
import { markSecond } from './page2.ts';
import { isBillOf, readChat } from './page2Bill.ts';
import { signOf } from './pageSplit.ts';
import { sqliteD1 } from './sqliteD1.ts';

const NOW = new Date().toISOString();
const NOTE = { mid: 'm1', psid: 'S1', at: NOW, text: '801/1 32\ncod 299', name_hash: null } as any;
const PAGE2 = '161176587085952';
const order = (no: number, o: object = {}) => ({ id: no + 100, no, stage: 'draft', customer_fbid: null, conversation_id: null, created_at: NOW, cod: true, items: [], subtotal: 0, total: 0, customer_name: null, structural_address: null, ...o });

function shop(t: any, bills: any[], name = 'Somchai  Jai') {
  const { d1, raw } = sqliteD1(`CREATE TABLE meta_capi (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE order_notes (mid TEXT PRIMARY KEY, psid TEXT, at TEXT, text TEXT, name_hash TEXT, filled_at TEXT, filled_by TEXT, fill_order_no INTEGER, fill_error TEXT);`);
  const posts: { path: string; body: any }[] = [];
  t.mock.method(globalThis, 'fetch', async (u: any, init?: RequestInit) => {
    const url = new URL(String(u));
    const r = (b: unknown) => new Response(JSON.stringify(b));
    if (url.hostname === 'graph.facebook.com') return r(url.pathname.endsWith('me/accounts') ? { data: [{ id: PAGE2, access_token: 'PT2' }] } : name ? { name } : {});
    const path = url.pathname.split('/').slice(2).join('/');
    if (init?.method === 'POST') { posts.push({ path, body: JSON.parse(String(init.body)) }); bills.push(order(77, { customer_name: posts[0].body.customer.name })); return r({ id: 177 }); }
    if (path === 'orders.json') return r({ orders: bills.filter((b) => (url.searchParams.get('stage') ? b.stage === url.searchParams.get('stage') : true) && (!url.searchParams.get('search') || String(b.no) === url.searchParams.get('search'))) });
    return r(bills.find((b) => path === `orders/${b.id}.json`));
  });
  return { env: { DB: d1, P365_COOKIE: 'c', META_ACCESS_TOKEN: 't' } as any, raw, posts, d1 };
}

test('names: P2-<Facebook name> stays through the fill, behind ⛔ too, and is read as page two', () => {
  assert.equal(billName(9349, '801-PK-NV-32', 'P2-สมชาย'), 'P2-สมชาย');
  assert.equal(billName(9349, '801-PK-NV-32', '⛔ขาดตำบล P2-สมชาย', false, '⛔ขาดอำเภอ'), '⛔ขาดอำเภอ P2-สมชาย');
  assert.equal(billName(9349, '801-PK-NV-32', 'สมชาย'), 'PK-9349 สมชาย');
  assert.ok(signOf({ customer_name: 'P2-สมชาย' }));
  assert.ok(isBillOf(order(1, { customer_name: 'P2-0674 สมชาย' }) as any, 'สมชาย'));
  // How the admins really name them (Page365, 27–29 Dec 2026)
  for (const n of ['p2stm shop-แจ้ แจ้', 'P stm - แจ้ แจ้', 'P2 stm แจ้ แจ้', 'P2-แจ้ แจ้']) assert.ok(isBillOf(order(1, { customer_name: n }) as any, 'แจ้ แจ้'), n);
  assert.ok(isBillOf(order(1, { customer_name: 'P2-Shop Abc' }) as any, 'Shop Abc'), 'our own name for a customer called Shop');
  assert.ok(!isBillOf(order(1, { customer_name: 'p2stm shop-แจ้' }) as any, 'แจ้ แจ้'));
  assert.ok(!isBillOf(order(1, { customer_name: 'PK-0674 สมชาย' }) as any, 'สมชาย'), 'a main-page bill of the same name');
});

test('opens a bill without a chat, named after the Facebook name; again → the same bill, not a second one', async (t) => {
  const { env, posts, d1 } = shop(t, [order(5, { customer_name: 'P2-คนอื่น' })]);
  await markSecond(d1, ['S1']);
  assert.equal((await ensureDraft(env, NOTE)).draft!.no, 77);
  assert.deepEqual(posts, [{ path: 'orders/offline.json', body: { customer: { name: 'P2-Somchai Jai' } } }]);
  assert.equal((await ensureDraft(env, NOTE)).draft!.no, 77);
  assert.equal(posts.length, 1);
});

test('a bill an admin already opened is used; another customer with the same name keeps theirs', async (t) => {
  const { env, posts, raw, d1 } = shop(t, [order(8, { stage: 'unpaid', customer_name: 'P2 Somchai Jai' })]);
  await markSecond(d1, ['S1', 'S2']);
  assert.equal((await ensureDraft(env, NOTE)).billed!.no, 8);
  raw.exec(`INSERT INTO order_notes VALUES ('m0', 'S2', '${NOW}', 'x', NULL, '${NOW}', 'auto', 8, NULL)`);
  assert.equal((await ensureDraft(env, NOTE)).draft!.no, 77);
  assert.equal(posts.length, 1);
});

test('an admin\'s empty bill under the first name is used; two that fit, or one that doesn\'t, asks — never a second bill', async (t) => {
  const run = async (bills: any[]) => {
    const s = shop(t, bills);
    await markSecond(s.d1, ['S1']);
    const r = await ensureDraft(s.env, NOTE);
    t.mock.restoreAll();
    return [r.draft?.no ?? null, /ไม่เปิดบิลซ้ำ/.test(r.why ?? ''), s.posts.length];
  };
  const admin = (no: number, name: string, o = {}) => order(no, { customer_name: `p2stm shop-${name}`, ...o });
  assert.deepEqual(await run([admin(5, 'Somchai'), admin(6, 'Pakin')]), [5, false, 0]);
  assert.deepEqual(await run([admin(5, 'Somchai'), admin(6, 'Somchai')]), [null, true, 0]);
  assert.deepEqual(await run([admin(5, 'Somchay')]), [null, true, 0], 'misspelt');
  assert.deepEqual(await run([admin(5, 'Som')]), [null, true, 0], 'part of a word is not the name');
  const old = new Date(Date.parse(NOW) - 3_600_000).toISOString();
  assert.deepEqual(await run([admin(5, 'Pakin', { created_at: old })]), [77, false, 1], 'someone else, long before');
});

test('a note tied to its bill keeps it: a bill that moved on is not filled and not opened again', async (t) => {
  const s = shop(t, [order(9, { stage: 'paid', customer_name: 'p2stm shop-x' })]);
  await markSecond(s.d1, ['S1']);
  const r = await ensureDraft(s.env, { ...NOTE, fill_order_no: 9 });
  assert.deepEqual([r.billed?.no, r.draft, s.posts.length], [9, null, 0]);
});

test('a second note within 2 hours never opens a second bill; no Facebook name → a person', async (t) => {
  const a = shop(t, [order(8, { customer_name: 'P2-Somchai Jai' })]);
  await markSecond(a.d1, ['S1']);
  a.raw.exec(`INSERT INTO order_notes VALUES ('m0', 'S1', '${NOW}', 'x', NULL, '${NOW}', 'auto', 8, NULL)`);
  assert.match((await ensureDraft(a.env, NOTE)).why!, /สรุปซ้ำ: บิล #8/);
  assert.equal(a.posts.length, 0);
  t.mock.restoreAll();
  const b = shop(t, [], '');
  await markSecond(b.d1, ['S1']);
  assert.match((await ensureDraft(b.env, NOTE)).why!, /ชื่อเฟซบุ๊ก/);
  assert.equal(b.posts.length, 0);
});

test('a corrected summary goes into the bill the first one filled, never a second bill', async (t) => {
  const item = { id: 1, name: '801/1 ยีนส์', note: null, price: 299, quantity: 1, variant: { id: 1, code: '8011-PK-MD-30', product_id: 1 } };
  const { env, raw, posts, d1 } = shop(t, [order(500, { customer_name: 'P2-Somchai Jai', items: [item], total: 299 })]);
  await markSecond(d1, ['S1']);
  raw.exec("INSERT INTO meta_capi VALUES ('note_correction', 'on')");
  raw.prepare("INSERT INTO order_notes (mid, psid, at, text, filled_at, fill_order_no) VALUES ('m0', 'S1', ?, '801/1 30', ?, 500)").run(new Date(Date.parse(NOW) - 600_000).toISOString(), NOW);
  const r = await ensureDraft(env, NOTE);
  assert.deepEqual([r.draft?.no, !!r.correct, r.why, posts.length], [500, true, undefined, 0]);
});

test('the chat comes oldest first, with who wrote and the photos', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ data: [{ messages: { data: [
    { message: 'cod 299', from: { id: PAGE2 }, created_time: '2026-12-29T08:35:29+0000' },
    { message: '', from: { id: 'S1' }, created_time: '2026-12-29T08:30:00+0000', attachments: { data: [{ mime_type: 'image/jpeg', image_data: { url: 'https://x/1' } }, { mime_type: 'audio/mp4' }] } },
  ] } }] })));
  const c = await readChat({ id: PAGE2, token: 't' }, 'S1');
  assert.deepEqual(c.map((m) => [m.own, m.message, m.attachments!.length]), [[false, '', 1], [true, 'cod 299', 0]]);
});
