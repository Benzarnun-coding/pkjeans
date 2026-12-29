import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sqliteD1 } from './sqliteD1.ts';
import { todayBills } from './todayBills.ts';

const NOW = Date.parse('2026-12-29T09:00:00Z');
const at = '2026-12-29T03:00:00Z';
const item = [{ name: 'x', price: 1, quantity: 1 }];

test("today's bills: page two by its name on the bill, no drafts without items, 0-baht or voided ones; read again only when changed", async () => {
  const { d1 } = sqliteD1('CREATE TABLE meta_cache (key TEXT PRIMARY KEY, fetched_at TEXT, data TEXT);');
  const bills: Record<number, any> = {
    1: { stage: 'paid', total: 500, customer_fbid: 'a', items: item },
    2: { stage: 'unpaid', total: 300, customer_fbid: 'b', customer_origin: 'P2STM Shop', items: item },
    3: { stage: 'draft', total: 0, customer_fbid: 'c', items: [] },
    4: { stage: 'voided', total: 900, customer_origin: 'P2STM Shop', items: item },
    5: { stage: 'paid', total: 0, customer_fbid: 'd', items: item },
    6: { stage: 'paid', total: 200, items: item },
    7: { stage: 'paid', total: 999, customer_fbid: 'e', created_at: '2026-12-28T16:59:00Z', items: item },
  };
  const calls: string[] = [];
  const get = async (path: string): Promise<any> => {
    calls.push(path);
    const one = /^orders\/(\d+)\.json$/.exec(path);
    if (one) return { id: +one[1], no: +one[1], created_at: at, ...bills[+one[1]] };
    return { orders: Object.entries(bills).map(([id, b]) => ({ id: +id, no: +id, stage: b.stage, total: b.total, created_at: b.created_at ?? at })) };
  };
  const first = await todayBills(d1, get, NOW);
  assert.deepEqual(first.pages, { main: { orders: 1, revenue: 500 }, second: { orders: 1, revenue: 300 }, unknown: { orders: 1, revenue: 200 } });
  assert.deepEqual([first.date, first.left, first.error], ['2026-12-29', 0, null]);
  const n = calls.length;
  await todayBills(d1, get, NOW + 60_000);
  assert.equal(calls.length, n, 'kept for 5 minutes');
  bills[3] = { ...bills[3], total: 250, customer_origin: 'P2STM Shop', items: item }; // the draft was filled
  bills[6].customer_name = 'STM k'; // the name was written later
  delete bills[1];
  const later = await todayBills(d1, get, NOW + 6 * 60_000);
  assert.deepEqual(later.pages, { main: { orders: 0, revenue: 0 }, second: { orders: 3, revenue: 750 }, unknown: { orders: 0, revenue: 0 } });
  assert.deepEqual(calls.slice(n), ['orders.json?page=1', 'orders/3.json', 'orders/6.json']);
});

test("today's bills: a long day is read in steps; an error is said, not shown as 0", async () => {
  const { d1 } = sqliteD1('CREATE TABLE meta_cache (key TEXT PRIMARY KEY, fetched_at TEXT, data TEXT);');
  const get = async (path: string): Promise<any> => {
    const p = /page=(\d+)/.exec(path);
    if (!p) return { stage: 'paid', total: 100, customer_fbid: 'a', items: item };
    return { orders: +p[1] > 2 ? [] : Array.from({ length: 50 }, (_, i) => ({ id: +p[1] * 100 + i, no: i, stage: 'paid', total: 100, created_at: at })) };
  };
  const a = await todayBills(d1, get, NOW);
  assert.deepEqual([a.pages!.main.orders, a.left], [60, 40]);
  const b = await todayBills(d1, get, NOW + 1000);
  assert.deepEqual([b.pages!.main.orders, b.left], [100, 0]);
  const bad = await todayBills(d1, async () => { throw new Error('login'); }, NOW + 86_400_000);
  assert.deepEqual([bad.pages, bad.error], [null, 'login']);
});
