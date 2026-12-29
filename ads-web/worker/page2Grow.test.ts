import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { AUTO_WHO } from './autopilot.ts';
import { loadPage2 } from './page2.ts';
import { adName, GROW_MAX_TOTAL, growSecond, namesOther, provenPosts, takeOpenNow, type GrowOpts } from './page2Grow.ts';
import { sqliteD1 } from './sqliteD1.ts';

const NOW = new Date('2026-12-29T13:00:00Z');
// Every real migration, not hand-written tables: a hand-written `campaigns` once hid a column production doesn't have.
const DIR = new URL('../migrations/', import.meta.url).pathname;
const SCHEMA = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort().map((f) => readFileSync(DIR + f, 'utf8')).join('\n;\n');

function setup(over: any = {}) {
  const { d1, raw } = sqliteD1(SCHEMA);
  const post = (id: number, code: string, who: string, status: string, orders: number, caption: string) => {
    raw.prepare('INSERT INTO grok_ads (set_id, code, status, decided_by, campaign_id, launched_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, code, status, who, `c${id}`, '2026-12-01T00:00:00Z');
    raw.prepare('INSERT INTO creative_sets (id, caption_id, image_id, caption_text, code, created_by, created_at) VALUES (?1, ?1, ?2, ?3, \'x\', \'t\', \'t\')').run(id, id, caption);
    raw.prepare('INSERT INTO creative_candidates (id, full, kind, code, batch, created_by, created_at) VALUES (?, ?, \'image\', \'x\', \'b\', \'t\', \'t\')').run(id, new Uint8Array([1, 2, 3]));
    for (let i = 0; i < orders; i++) raw.prepare('INSERT INTO p365_orders (order_no, date, campaign_id, total, created_at, units, items, uploaded_at) VALUES (?, ?, ?, ?, \'t\', 1, \'[]\', \'t\')').run(`${id}-${i}`, '2026-12-10', `c${id}`, 500);
  };
  post(1, '801/3', 'Benz', 'graduated', 9, 'ยีนส์ REV1 3 ตัว 549');
  post(2, '501/1', AUTO_WHO, 'graduated', 30, 'ออโต้ ไม่มีคนกด');
  post(3, '501/3', 'Benz', 'graduated', 20, 'รุ่น NI9 มี 3 สี');
  post(4, 'E200', 'Benz', 'graduated', 2, 'ขายได้น้อย');
  post(5, '301/1', 'Benz', 'stopped', 20, 'กฎหยุดไปแล้ว');
  const calls: string[] = [];
  const log = (name: string, ret?: any) => async (...a: any[]) => { calls.push([name, ...a.map((x) => (typeof x === 'object' ? JSON.stringify(x) : x))].join(' ')); return typeof ret === 'function' ? ret(...a) : ret; };
  const meta: any = {
    listEntities: async () => [{ id: 'k1', level: 'campaign', campaign_id: 'k1', status: 'ACTIVE', name: 'x', daily_budget: over.spent ?? 1740 }],
    activeAdPosts: async () => ({ ads: [{ ad_id: 'v', campaign_name: '801 วิดีโอ', message: 'x' }, { ad_id: 'a', campaign_name: '501', message: over.running ?? 'y' }], post_error: null }),
    adTemplate: async (id: string) => ({ name: id, adset_id: 's1', campaign_id: 'k1', spec: id === 'v' ? { page_id: 'P2', video_data: {} } : { page_id: over.page ?? 'P2', link_data: { message: 'old', image_hash: 'h0', name: 'แสล็ค CK 3 ตัว 599', description: 'CK', page_welcome_message: '{"text":"สนใจแสล็ค CK"}' } } }),
    verifiedAdvertiser: async () => true, copyObjects: async () => ({ adsets: ['s'], ads: [{ id: 'a', adset_id: 's' }] }),
    copyCampaign: log('copyCampaign', { id: 'new', children: ['n1'] }), uploadImage: log('uploadImage', 'h1'), copyCampaignOnly: log('copyCampaignOnly', 'c-new'), rename: log('rename'),
    campaignHasBudget: async () => true, setDailyBudget: log('setDailyBudget'), setStatus: log('setStatus'),
    campaignAlive: async () => over.alive ?? true,
    createAdsetFrom: over.adsetFails ? async () => { throw new Error('flag required'); } : log('createAdsetFrom', 'as-new'), createCreative: log('createCreative', 'cr'), createAd: over.adFails ? async () => { throw new Error('refused'); } : log('createAd', 'ad-new'),
  };
  const opts = async (o: Partial<GrowOpts> = {}): Promise<GrowOpts> => ({ live: true, capDay: false, cfg: await loadPage2(d1), pageId: 'P2', startBudget: 50, goal: { scale_mer: 3.86, scale_pct: 20 }, winners: [], spend: null, now: NOW, ...o });
  return { d1, raw, calls, meta, opts };
}

test('only posts a person passed, that sold, and whose caption names their own model', async () => {
  const { d1 } = setup();
  assert.deepEqual((await provenPosts(d1, NOW)).map((p) => p.set_id), [1]);
  assert.equal(namesOther('ยีนส์ E200 ผ้ายืด', 'E200'), false);
  assert.equal(adName('801/3', 4, '1 ตัว 189.- (ปกติ 798.-) พิเศษ! 3 ตัว 549.- จัด 3 ตัวไปเลย'), '801/3 1ตัว189 3ตัว549 ชุด#4 (Grok) [Stm Shop]');
  assert.equal(namesOther('SIZE 28 29 REV1', '501/1'), false);
});

test('trial: says what it would open and writes nothing', async () => {
  const { d1, raw, calls, meta, opts } = setup();
  const r = await growSecond(d1, meta, await opts({ live: false, winners: [{ id: 'k1', name: 'ดี', plan: 'p', detail: {} }] }));
  assert.match(r.lines.join('\n'), /จะคัดลอกแอดชนะ "ดี"[\s\S]*จะเปิดแอดทดสอบ 801\/3/);
  assert.deepEqual([r.did, calls], [[], []]);
  for (const t of ['page2_ads', 'proposals', 'audit']) assert.equal((raw.prepare(`SELECT count(*) n FROM ${t}`).get() as any).n, 0, t);
});

test('live: one test ad on page two\'s own page, in experiment before it is on, never twice', async () => {
  const { d1, raw, calls, meta, opts } = setup();
  await growSecond(d1, meta, await opts());
  assert.match(calls.find((c) => c.startsWith('createCreative'))!, /"page_id":"P2".*3 ตัว 549.*h1/);
  assert.doesNotMatch(calls.find((c) => c.startsWith('createCreative'))!, /CK|599/); // nothing of the template's product
  assert.equal(calls.at(-1), 'setStatus c-new ACTIVE');
  assert.equal((raw.prepare("SELECT stage_id FROM campaigns WHERE campaign_id = 'c-new'").get() as any).stage_id, 'experiment');
  const n = calls.length;
  await growSecond(d1, meta, await opts());
  assert.equal(calls.length, n);
});

test('nothing opens over the cap, with another page\'s template, or when the same post already runs', async () => {
  for (const over of [{ spent: 1980 }, { page: 'P1' }, { running: 'ยีนส์ REV1 3 ตัว 549' }]) {
    const { d1, calls, meta, opts } = setup(over);
    await growSecond(d1, meta, await opts({ winners: over.spent ? [{ id: 'k1', name: 'ดี', plan: 'p', detail: {} }] : [] }));
    assert.deepEqual(calls, [], JSON.stringify(over));
  }
});

test('a launch that fails leaves its campaign paused and is not tried again', async () => {
  const { d1, raw, calls, meta, opts } = setup({ adFails: true });
  const r = await growSecond(d1, meta, await opts());
  assert.match(r.lines.join('\n'), /แอดทดสอบใหม่: ไม่สำเร็จ — refused/);
  assert.equal(calls.at(-1), 'setStatus c-new PAUSED');
  assert.equal((raw.prepare('SELECT status FROM page2_ads').get() as any).status, 'failed');
  assert.deepEqual(await provenPosts(d1, new Date('2027-02-01')), []);
});

test('a launch Meta refused before its ad set is tried again after 3 days in the campaign it left, or a new one if that was deleted', async () => {
  for (const alive of [true, false]) {
    const { d1, raw, calls, meta, opts } = setup({ adsetFails: true, alive });
    await growSecond(d1, meta, await opts());
    assert.deepEqual(await provenPosts(d1, new Date(NOW.getTime() + 86_400_000)), []);
    const later = new Date(NOW.getTime() + 4 * 86_400_000);
    calls.length = 0;
    meta.createAdsetFrom = async (_t: string, campaign: string) => { calls.push(`createAdsetFrom ${campaign}`); return 'as-new'; };
    await growSecond(d1, meta, await opts({ now: later }));
    assert.equal(calls.some((c) => c.startsWith('copyCampaignOnly')), !alive);
    assert.ok(calls.includes('createAdsetFrom c-new'));
    assert.deepEqual({ ...(raw.prepare('SELECT status, campaign_id, adset_id, ad_id FROM page2_ads').get() as any) }, { status: 'running', campaign_id: 'c-new', adset_id: 'as-new', ad_id: 'ad-new' });
  }
});

test('asked for between runs: that set only, no copy, no cap change, still inside the cap; the request is taken once and goes stale', async () => {
  const winners = [{ id: 'k1', name: 'ดี', plan: 'p', detail: {} }];
  const a = setup();
  const r = await growSecond(a.d1, a.meta, await a.opts({ only: 1, winners, capDay: true }));
  assert.equal(r.did.length, 1);
  assert.match(r.did[0], /เปิดแอดทดสอบ 801\/3 ชุด#1/);
  assert.ok(!a.calls.some((c) => c.startsWith('copyCampaign ')));
  for (const [over, only] of [[{}, 5], [{ spent: 1980 }, 1]] as const) {
    const b = setup(over);
    await growSecond(b.d1, b.meta, await b.opts({ only }));
    assert.deepEqual(b.calls, []);
  }
  const ask = (at: string) => a.raw.prepare("INSERT INTO meta_capi (key, value) VALUES ('page2_open_now', ?)").run(JSON.stringify({ set: 4, at }));
  ask('2026-12-29T12:50:00Z');
  assert.deepEqual([await takeOpenNow(a.d1, NOW), await takeOpenNow(a.d1, NOW)], [4, null]);
  ask('2026-12-29T11:00:00Z');
  assert.deepEqual([await takeOpenNow(a.d1, NOW), await takeOpenNow(a.d1, NOW)], [null, null]);
});

test('a winner is copied once: testing stage, start budget, then on', async () => {
  const { d1, raw, calls, meta, opts } = setup();
  raw.exec('DELETE FROM grok_ads');
  await growSecond(d1, meta, await opts({ winners: [{ id: 'k1', name: 'ดี', plan: 'p', detail: {} }] }));
  assert.deepEqual(calls, ['copyCampaign k1  (คัดลอก)', 'setDailyBudget new 50', 'setStatus n1 ACTIVE', 'setStatus new ACTIVE']);
  assert.equal((raw.prepare("SELECT status FROM proposals WHERE kind = 'dup'").get() as any).status, 'approved');
});

test('the cap: only on its day, only with 6 real days at the goal\'s MER, never over its ceiling', async () => {
  const spend = Array.from({ length: 7 }, (_, i) => ({ date: `2026-12-2${i + 1}`, spend: 100 }));
  const { d1, raw, meta, opts } = setup();
  raw.exec('DELETE FROM grok_ads');
  assert.match((await growSecond(d1, meta, await opts({ spend, capDay: true }))).lines[0], /แค่ 0 จาก 7 วัน/);
  assert.equal((await loadPage2(d1)).max_total, 2000);

  // 700 spent; 3,500 of page two's own sales (MER 5). The main page's 9,000 the same days must not count.
  raw.exec("INSERT INTO meta_capi VALUES ('page_split', 'on')");
  for (const { date } of spend) {
    raw.prepare('INSERT INTO p365_uploads (date, orders, uploaded_by, uploaded_at) VALUES (?, 2, \'t\', \'t\')').run(date);
    raw.prepare('INSERT INTO p365_orders (order_no, date, total, created_at, units, items, uploaded_at) VALUES (?, ?, 500, \'t\', 1, \'[]\', \'t\')').run(`s${date}`, date);
    raw.prepare("INSERT INTO p365_order_pages (order_no, date, auto_page, updated_at) VALUES (?, ?, 'second', 't')").run(`s${date}`, date);
    raw.prepare('INSERT INTO p365_orders (order_no, date, total, created_at, units, items, uploaded_at) VALUES (?, ?, 9000, \'t\', 1, \'[]\', \'t\')').run(`m${date}`, date);
    raw.prepare("INSERT INTO p365_order_pages (order_no, date, auto_page, updated_at) VALUES (?, ?, 'main', 't')").run(`m${date}`, date);
  }
  assert.match((await growSecond(d1, meta, await opts({ spend }))).lines[0], /5\.00 .*วันจันทร์/);
  assert.match((await growSecond(d1, meta, await opts({ spend, capDay: true, live: false }))).lines[0], /^จะขยาย/);
  assert.match((await growSecond(d1, meta, await opts({ spend, capDay: true, goal: { scale_mer: 5.1, scale_pct: 20 } }))).lines[0], /ต่ำกว่าเกณฑ์/);
  assert.equal((await loadPage2(d1)).max_total, 2000);
  await growSecond(d1, meta, await opts({ spend, capDay: true }));
  assert.equal((await loadPage2(d1)).max_total, 2400);
  for (let i = 0; i < 8; i++) await growSecond(d1, meta, await opts({ spend, capDay: true }));
  assert.equal((await loadPage2(d1)).max_total, GROW_MAX_TOTAL);
});
