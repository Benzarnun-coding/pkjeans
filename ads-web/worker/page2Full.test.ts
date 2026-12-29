import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { digestText, gatherDigest } from './adsDigest.ts';
import { proposeItems, markApplied } from './botKb.ts';
import { bkkDate } from './conversionStore.ts';
import { savePage2 } from './page2.ts';
import { holdCuts, gaps } from './page2Guard.ts';
import { pickedPosts } from './page2Grow.ts';
import { billMessage, queueSecond, secondSendStep } from './page2Send.ts';
import { setReadbackMs } from './autoSend.ts';
import { sqliteD1 } from './sqliteD1.ts';
import { findIssues, gatherFacts } from './watchdog.ts';

const DIR = new URL('../migrations/', import.meta.url).pathname;
const SCHEMA = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort().map((f) => readFileSync(DIR + f, 'utf8')).join('\n;\n');
const NOW = new Date('2026-12-30T04:00:00Z');
const db = () => { const x = sqliteD1(SCHEMA); x.raw.exec("INSERT OR IGNORE INTO second_psids VALUES ('S1', 't')"); return x; };
const note = (raw: any, mid: string, psid: string, at: string, filled = false) => {
  raw.prepare('INSERT OR IGNORE INTO second_psids VALUES (?, \'t\')').run(psid);
  raw.prepare('INSERT INTO order_notes (mid, psid, at, text, filled_at, fill_order_no) VALUES (?, ?, ?, \'x\', ?, ?)').run(mid, psid, at, filled ? at : null, filled ? 1 : null);
};
const BILL = (over: any = {}) => ({ id: 9, no: 41000, stage: 'draft', total: 599, cod: true, customer_name: 'P2-สมชาย ใจดี', customer_phone: '0812345678', created_at: 't',
  items: [{ id: 1, name: '501/2 ยีนส์', note: null, price: 199, quantity: 3, variant: { id: 1, code: '5012-PK-NV-31', product_id: 1 } }],
  structural_address: { street: '12 หมู่ 3', subdistrict: 'หนองบัว', district: 'เมือง', province: 'อุดรธานี', postal_code: '41000' }, ...over }) as any;

test('guard: a day Meta knows under half of page two\'s sales holds the cuts; a normal or tiny day does not', async () => {
  assert.deepEqual(gaps(new Map([['a', 10], ['b', 10], ['c', 4]]), new Map([['a', 4], ['b', 5]])), [{ date: 'a', orders: 10, meta: 4 }]);
  const { d1, raw } = db();
  const day = bkkDate(1, NOW.getTime());
  for (let i = 0; i < 6; i++) note(raw, `n${i}`, `P${i}`, `${day}T03:0${i}:00Z`);
  const row = (n: number) => async () => [{ campaign_id: 'c', date: day, purchases: n, purchase_value: 0, spend: 1 }] as any;
  assert.match((await holdCuts(d1, row(1), NOW))!, /ขายจริง 6 ออเดอร์ Meta เห็น 1/);
  assert.equal(await holdCuts(d1, row(6), NOW), null);
  assert.match((await holdCuts(d1, async () => { throw new Error('limit'); }, NOW))!, /เช็กยอด.*limit/);
  for (const [m, s] of [['n0', 'error'], ['n1', 'error'], ['n2', 'sent']]) raw.prepare('INSERT INTO note_purchases (mid, psid, at, value, status, detail, sent_at) VALUES (?, \'S1\', ?, 1, ?, \'bad dataset\', \'t\')').run(m, NOW.toISOString(), s);
  assert.match((await holdCuts(d1, row(6), NOW))!, /ไม่เข้า 2 จาก 3.*bad dataset/);
});

test('message: items, total, address; the record kept in a dry run has no name, phone or address', () => {
  const t = billMessage(BILL());
  assert.match(t, /501\/2 ยีนส์ ไซส์ 31 × 3\nยอดเก็บปลายทาง 599 บาท/);
  assert.match(t, /สมชาย ใจดี โทร 0812345678\n12 หมู่ 3 ต\.หนองบัว อ\.เมือง จ\.อุดรธานี 41000/);
  assert.doesNotMatch(t, /P2-/);
  assert.doesNotMatch(billMessage(BILL(), { hide: true }), /สมชาย|0812345678|หนองบัว/);
  assert.match(billMessage(BILL({ cod: false })), /ยอดโอน 599/);
});

function fake(t: any, bill: any, refuse = false) {
  const writes: string[] = [];
  setReadbackMs(0);
  t.mock.method(globalThis, 'fetch', async (u: any, init: any = {}) => {
    const url = String(u); const m = init.method ?? 'GET';
    if (m !== 'GET') writes.push(`${m} ${url.replace(/^https:\/\/[^/]+\//, '').replace(/\?.*/, '')} ${init.body ?? ''}`);
    if (url.includes('me/accounts')) return Response.json({ data: [{ id: '161176587085952', name: 'Stm', access_token: 'pt' }, { id: '115748303500549', name: 'PK', access_token: 'mt' }] });
    if (url.includes('/messages')) return refuse ? Response.json({ error: { message: 'pages_messaging' } }, { status: 400 }) : Response.json({ message_id: 'mm' });
    if (url.includes('advance.json')) { bill.stage = 'unpaid'; return Response.json({}); }
    if (url.includes('change_stage')) { bill.stage = 'paid'; return Response.json({}); }
    return Response.json(bill);
  });
  return writes;
}
const env = (d1: any) => ({ DB: d1, META_ACCESS_TOKEN: 't', P365_COOKIE: 'c', DISCORD_ORDER_WEBHOOK_URL: 'https://d.test/h' }) as any;
const queue = (d1: any, b: any) => queueSecond(d1, b, { psid: 'S1', mid: 'm1' }, new Date(NOW.getTime() - 31 * 60_000));

test('dry (the start): the text is written down, nothing leaves', async (t) => {
  const { d1, raw } = db(); const b = BILL(); const writes = fake(t, b);
  await queue(d1, b);
  assert.deepEqual(await secondSendStep(env(d1), new Date(NOW.getTime() - 5 * 60_000)), [], 'waits 30 minutes');
  assert.deepEqual((await secondSendStep(env(d1), NOW)).map((r) => [r.send, r.ready]), [['dry', 'dry']]);
  assert.deepEqual(writes, []);
  assert.match((raw.prepare("SELECT detail FROM page2_dry WHERE kind = 'message'").get() as any).detail, /ยอดเก็บปลายทาง 599/);
});

test('on: one message from page two, the bill to เตรียมส่ง, never twice; a changed bill gets neither', async (t) => {
  const { d1, raw } = db(); const b = BILL(); const writes = fake(t, b);
  await savePage2(d1, { send: 'on', ready: 'on' });
  raw.prepare("INSERT INTO chat_messages (mid, psid, at, from_page) VALUES ('c1', 'S1', ?, 0)").run(new Date(NOW.getTime() - 3_600_000).toISOString());
  await queue(d1, b);
  assert.deepEqual((await secondSendStep(env(d1), NOW)).map((r) => [r.send, r.ready]), [['sent', 'moved']]);
  assert.equal(writes.filter((w) => w.includes('161176587085952/messages')).length, 1);
  assert.deepEqual(await secondSendStep(env(d1), NOW), []);
  const c = BILL({ total: 549 }); const w2 = fake(t, c);
  await queue(d1, BILL()); // filled at 599, now 549
  assert.match((await secondSendStep(env(d1), NOW))[0].why!, /ยอดเปลี่ยน/);
  assert.deepEqual(w2, []);
});

test('on: Meta refusing, or a customer silent for a day, tells a person; the bill still moves', async (t) => {
  const { d1, raw } = db(); const b = BILL(); const writes = fake(t, b, true);
  await savePage2(d1, { send: 'on', ready: 'on' });
  await queue(d1, b);
  assert.deepEqual((await secondSendStep(env(d1), NOW)).map((r) => [r.send, r.ready]), [['failed', 'moved']]);
  assert.ok(!writes.some((w) => w.includes('/messages')), 'no try outside the 24 h window');
  assert.ok(writes.some((w) => w.includes('ช่วยส่งเอง')));
  raw.prepare("INSERT INTO chat_messages (mid, psid, at, from_page) VALUES ('c1', 'S1', ?, 0)").run(NOW.toISOString());
  await queue(d1, (b.stage = 'draft', b));
  assert.equal((await secondSendStep(env(d1), NOW))[0].send, 'failed');
});

test('digest: page two\'s run stays out of the main page\'s totals and gets its own part', async () => {
  const { d1, raw } = db();
  const run = (trigger: string, before: number, after: number, extra = {}) => raw.prepare('INSERT INTO runs (run_at, trigger, dry_run, summary, report) VALUES (?, ?, 0, \'\', ?)').run(NOW.toISOString(), trigger, JSON.stringify({ totals: { daily_budget_before: before, daily_budget_after: after }, decisions: [], moves: [], ...extra }));
  run('schedule', 30000, 31000); run('page2:schedule', 1740, 1600, { decisions: [{ applied: true, action: { type: 'pause' }, entity: { id: 'x', name: 'แอดเพจสองตัวแย่' } }] });
  raw.prepare("INSERT INTO audit (at, actor, action, target, detail) VALUES (?, 'autopilot', 'page2.ad', '4', ?)").run(NOW.toISOString(), JSON.stringify({ code: '801/3', budget: 50 }));
  const d = await gatherDigest(d1, NOW);
  assert.deepEqual([d.totals, d.paused], [{ before: 30000, after: 31000 }, []]);
  assert.match(digestText(d), /เพจสอง \(Stm Shop\)\*\*\n- 🆕 เปิดแอดทดสอบ: 801\/3 ชุด#4 \(50 บาท\/วัน\)\n- ⏸ หยุด 1: แอดเพจสองตัวแย่/);
});

test('watchdog: silent about page two while it is off; says which part stopped once on', async () => {
  const { d1, raw } = db();
  const look = async () => findIssues(await gatherFacts(d1, { p365Login: async () => null, openaiKey: false, yesterday: '2026-12-29', now: NOW })).filter((l) => l.includes('เพจสอง'));
  assert.deepEqual(await look(), []);
  await savePage2(d1, { fill: 'on', rules: 'on' }, new Date('2026-12-28T00:00:00Z'));
  raw.prepare("INSERT INTO meta_capi VALUES ('page2_read_to', ?)").run('2026-12-30T01:00:00Z');
  note(raw, 'w1', 'S1', '2026-12-30T00:00:00Z');
  const l = (await look()).join('\n');
  assert.match(l, /อ่านแชทไม่ได้/); assert.match(l, /กฎแอดไม่ได้รัน/); assert.match(l, /1 สรุปที่ค้าง/);
});

test('answer bank: each page has its own; applying the main page\'s leaves page two\'s waiting', async (t) => {
  const { d1, raw } = db();
  let asked = '';
  t.mock.method(globalThis, 'fetch', async (_u: any, init: any) => { asked = init.body; return Response.json({ content: [{ type: 'text', text: '[{"kind":"fix","question":"q2","answer":"a2"}]' }], usage: {} }); });
  raw.exec("INSERT INTO bot_kb (created_at, kind, question, answer, status) VALUES ('t', 'fix', 'คำถามเพจหลัก', 'a', 'approved')");
  const r = await proposeItems({ DB: d1, ANTHROPIC_API_KEY: 'k' } as any, 'fix', 'chat', 1, [], 'second');
  assert.equal((r.items[0] as any).page, 'second');
  assert.doesNotMatch(asked, /คำถามเพจหลัก/);
  raw.exec("UPDATE bot_kb SET status = 'approved'");
  assert.equal(await markApplied(d1), 1);
  assert.equal((raw.prepare("SELECT status FROM bot_kb WHERE page = 'second'").get() as any).status, 'approved');
});

test('picks: a set a person picked is offered to page two once, not when its caption names another model', async () => {
  const { d1, raw } = db();
  for (const [id, code, cap] of [[1, '801/3', 'ยีนส์ 801/3'], [2, '501/3', 'รุ่น NI9']] as const) {
    raw.prepare("INSERT INTO creative_sets (id, caption_id, image_id, caption_text, code, created_by, created_at) VALUES (?1, ?1, ?1, ?2, ?3, 't', 't')").run(id, cap, code);
    raw.prepare("INSERT INTO page2_picks VALUES (?, 'b', 't')").run(id);
  }
  assert.deepEqual((await pickedPosts(d1, NOW)).map((p) => p.set_id), [1]);
  raw.exec("INSERT INTO page2_ads (set_id, code, status, at) VALUES (1, '801/3', 'running', 't')");
  assert.deepEqual(await pickedPosts(d1, NOW), []);
});
