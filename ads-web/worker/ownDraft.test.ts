import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ensureDraft } from './autoFill.ts';
import { sqliteD1 } from './sqliteD1.ts';

// 1 Jan 2027: 51 notes of the day before were read after a parser fix. Their drafts were open and known by number, but the
// customers' chats had left the 200 latest, so the first one tried was told "หาลูกค้าไม่เจอ".
const note = { mid: 'm1', psid: 'u1', at: '2026-12-31T08:27:43Z', text: 'NI9-1 34 1, NI9-2 34 1 โอน 499', name_hash: null, fill_order_no: 42583 };

async function run(t: any, bill: object | null) {
  const writes: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: any = {}) => {
    const u = new URL(url), path = u.pathname.split('/').slice(2).join('/');
    const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (init.method && init.method !== 'GET') writes.push(path);
    if (path === 'conversations.json') return ok({ conversations: [] });
    if (path === 'orders.json') return ok({ orders: bill && u.searchParams.get('search') ? [{ id: 9, no: 42583 }] : [] });
    return ok({ id: 9, no: 42583, stage: 'draft', customer_fbid: 'u1', created_at: note.at, items: [], ...bill });
  });
  const { d1 } = sqliteD1(`CREATE TABLE order_notes (mid TEXT PRIMARY KEY, psid TEXT, at TEXT, text TEXT, name_hash TEXT, filled_at TEXT, filled_by TEXT, fill_order_no INTEGER, fill_error TEXT);
    CREATE TABLE meta_capi (key TEXT PRIMARY KEY, value TEXT); CREATE TABLE second_psids (psid TEXT PRIMARY KEY, at TEXT);`);
  const r = await ensureDraft({ P365_COOKIE: 'x', DB: d1 } as any, note);
  assert.deepEqual(writes, [], 'nothing opened');
  return r;
}

test('a note goes back to the draft it already has, even when the chat is not among the latest', async (t) => {
  assert.equal((await run(t, {})).draft?.no, 42583);
});

test('a bill a person already sent is taken as done, not filled again', async (t) => {
  const r = await run(t, { stage: 'unpaid' });
  assert.equal(r.draft, null);
  assert.equal(r.billed?.no, 42583);
});

test('a reused number (another customer) or a voided bill is never touched', async (t) => {
  for (const b of [{ customer_fbid: 'u2' }, { stage: 'voided' }]) {
    const r = await run(t, b);
    t.mock.restoreAll();
    assert.equal(r.draft, null); assert.equal(r.billed, undefined); assert.ok(r.why);
  }
});
