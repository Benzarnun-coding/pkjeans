import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { savePage2 } from './page2.ts';
import { pollSecond, toEntry } from './page2Poll.ts';
import { sqliteD1 } from './sqliteD1.ts';

const SCHEMA = `${readFileSync(new URL('../migrations/0089_second_page.sql', import.meta.url).pathname)}
  CREATE TABLE meta_capi (key TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE webhook_status (key TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE order_notes (mid TEXT PRIMARY KEY, psid TEXT, at TEXT, text TEXT, name_hash TEXT, filled_at TEXT, filled_by TEXT, fill_order_no INTEGER, fill_error TEXT);
  CREATE TABLE note_purchases (mid TEXT PRIMARY KEY, psid TEXT, at TEXT, value REAL, status TEXT, detail TEXT, sent_at TEXT);
  CREATE TABLE note_misses (mid TEXT PRIMARY KEY, psid TEXT, at TEXT, text TEXT, alerted_at TEXT, resolved_at TEXT);
  CREATE TABLE chat_messages (mid TEXT PRIMARY KEY, psid TEXT, at TEXT, from_page INTEGER, text TEXT, attachments TEXT, sender_app TEXT);`;
const conv = [{ updated_time: '2026-12-29T09:59:00+0000', participants: { data: [{ id: 'S1', name: 'x' }, { id: 'P2' }] }, messages: { data: [
  { id: 'm2', message: 'Cod249\n501/1 30', from: { id: 'P2' }, created_time: '2026-12-29T09:59:00+0000' },
  { id: 'm1', message: 'เอาตัวนี้ครับ', from: { id: 'S1' }, created_time: '2026-12-29T09:58:00+0000' },
  { id: 'm0', message: 'เก่า', from: { id: 'S1' }, created_time: '2026-12-20T09:58:00+0000' },
] } }];
const NOW = new Date('2026-12-29T10:00:00Z');

function setup(t: any, fail = false) {
  const { d1, raw } = sqliteD1(SCHEMA);
  const events: any[] = [];
  t.mock.method(globalThis, 'fetch', async (u: any, init?: RequestInit) => {
    const url = String(u);
    if (init?.method === 'POST') { if (/\/events\?/.test(url)) events.push([url.match(/(\d+)\/events/)![1], JSON.parse(String(init.body)).data[0]]); return Response.json({}); }
    if (url.includes('me/accounts')) return Response.json({ data: [{ id: 'P2', name: 'Stm', access_token: 't2' }] });
    if (url.includes('messages.limit')) return fail ? Response.json({ error: { message: 'limit' } }, { status: 400 }) : Response.json({ data: conv });
    return Response.json({ data: [] });
  });
  return { d1, raw, events, env: { DB: d1, META_ACCESS_TOKEN: 't', META_PAGE_ID_2: 'P2' } as any };
}

test('conversations become webhook events: who wrote, to whom, nothing older than asked', () => {
  const e = toEntry(conv, 'P2', '2026-12-29T00:00:00Z');
  assert.deepEqual(e.messaging.map((x) => [x.message.mid, x.sender.id, x.recipient.id, !!x.message.is_echo]), [['m1', 'S1', 'P2', false], ['m2', 'P2', 'S1', true]]);
});

test('a note read from the page is stored as page two\'s and sent once to page two\'s dataset; a second read does nothing again', async (t) => {
  const { d1, raw, events, env } = setup(t);
  await savePage2(d1, { dataset_id: '555555', purchases: 'on' }, new Date('2026-12-29T09:00:00Z'));
  assert.deepEqual(await pollSecond(env, NOW), { messages: 2, notes: 1 });
  assert.equal(await pollSecond(env, new Date(NOW.getTime() + 60_000)), null, 'under 2 minutes');
  assert.deepEqual(await pollSecond(env, new Date(NOW.getTime() + 180_000)), { messages: 0, notes: 0 });
  assert.deepEqual(raw.prepare('SELECT psid FROM second_psids').all().map((r: any) => r.psid), ['S1']);
  assert.deepEqual(events.map(([ds, e]) => [ds, e.event_name, e.custom_data.value, e.user_data.page_id]), [['555555', 'Purchase', 249, 'P2']]);
});

test('a note typed before the switch went on is stored but not sent', async (t) => {
  const { d1, raw, events, env } = setup(t);
  await savePage2(d1, { dataset_id: '555555', purchases: 'on', fill: 'on' }, NOW);
  await pollSecond(env, NOW);
  assert.equal(events.length, 0);
  assert.equal((raw.prepare('SELECT fill_error FROM order_notes').get() as any).fill_error, null);
});

test('Meta refusing leaves the place it had read to, so nothing is skipped', async (t) => {
  const { raw, env } = setup(t, true);
  await assert.rejects(pollSecond(env, NOW), /limit/);
  assert.equal(raw.prepare("SELECT 1 FROM meta_capi WHERE key = 'page2_read_to'").get(), undefined);
});
