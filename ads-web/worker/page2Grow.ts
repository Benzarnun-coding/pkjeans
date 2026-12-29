// Page two grows by itself (Benz 2026-12-29: "ทำหมดเลยลุยได้เลยทุกอย่าง"), after each of its rule runs. One switch (`grow` in
// page2.ts), off / dry / on; "on" acts only when its rules are live too, since the rules are what cuts a bad ad.
//   cap    – Monday morning: real 7-day MER ≥ the goal's scale_mer → its own daily cap +scale_pct, never over GROW_MAX_TOTAL.
//   copy   – a winner at the per-campaign cap (same test as the main page's `dup`, run.ts) is copied, one a run.
//   test   – a new test ad from a main-page post that a PERSON passed in Discord and that sold (rules moved it up, ≥ 5
//            Page365 orders), or that a person picked for page two on /studio/sets (picks go first): same picture and caption on page two's own ad set settings. One a run, 3 at a time.
// No unseen picture or caption reaches page two. Everything stays inside page two's cap; the main page is never written to.

import { sumBudget } from '../../ads-engine/src/apply.ts';
import { applyMoves } from './db.ts';
import { AUTO_WHO } from './autopilot.ts';
import { buildSpec, type GrokMeta } from './grokAds.ts';
import { nextCap } from './goal.ts';
import { savePage2, type Page2Config } from './page2.ts';
import { loadOrders } from './p365.ts';
import type { MetaLike, WinnerToCopy } from './run.ts';
import { MAX_COPY_OBJECTS } from './run.ts';

/** The cap grows by itself up to here; above it Benz sets it. */
export const GROW_MAX_TOTAL = 5000;
export const TEST_SLOTS = 3;
const MIN_ORDERS = 5;
const MAX_TRIES_AFTER_MS = 3 * 86_400_000;

export type GrowMeta = MetaLike & GrokMeta;
export interface GrowOpts {
  /** false = say what would be done, write nothing */
  live: boolean;
  /** Monday's morning run: the one that may raise the cap */
  capDay: boolean;
  cfg: Page2Config; pageId: string; startBudget: number; goal: { scale_mer: number; scale_pct: number };
  winners: WinnerToCopy[];
  /** Page two's ad spend per day; null = could not be read */
  spend: { date: string; spend: number }[] | null;
  now?: Date;
  /** Asked for between runs (takeOpenNow): a test ad from this set only; no cap change, no copy */
  only?: number;
}
export interface GrowResult { at: string; live: boolean; lines: string[]; did: string[] }

/** Real MER over the days of `spend` that have a Page365 file; null under 6 such days. */
export async function realMer(db: D1Database, spend: { date: string; spend: number }[]): Promise<{ mer: number | null; days: number }> {
  const dates = spend.map((s) => s.date);
  const { results } = await db.prepare('SELECT date FROM p365_uploads WHERE date IN (SELECT value FROM json_each(?))').bind(JSON.stringify(dates)).all<{ date: string }>();
  const up = new Set(results.map((r) => r.date));
  const ads = spend.filter((s) => up.has(s.date)).reduce((t, s) => t + s.spend, 0);
  const revenue = (await loadOrders(db, [...up], 'second')).filter((o) => o.page === 'second').reduce((t, o) => t + o.total, 0);
  return { mer: up.size >= 6 && ads > 0 ? revenue / ads : null, days: up.size };
}

/** A caption naming another model than the set's (ชุด#6: 501/3 with "รุ่น NI9") is left alone. REV1 is a fabric pattern. */
export function namesOther(caption: string, code: string): boolean {
  const own = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return (caption.toUpperCase().match(/\b[A-Z]{1,4}-?\d{1,4}\b/g) ?? []).some((x) => !/^REV/.test(x) && !own.startsWith(x.replace('-', '')));
}

interface Source { set_id: number; code: string; caption_text: string; orders: number; picked_by?: string | null }

/** Main-page posts that may run on page two, best sellers first. */
export async function provenPosts(db: D1Database, now: Date): Promise<Source[]> {
  const { results } = await db.prepare(
    `SELECT g.set_id, g.code, s.caption_text,
       (SELECT count(*) FROM p365_orders o WHERE o.campaign_id = g.campaign_id AND o.date >= substr(g.launched_at, 1, 10)) AS orders
     FROM grok_ads g JOIN creative_sets s ON s.id = g.set_id
     WHERE g.status = 'graduated'
       AND (coalesce(g.decided_by, ?1) != ?1 OR EXISTS (SELECT 1 FROM audit a WHERE a.action = 'grokad.review_ok' AND a.target = CAST(g.set_id AS TEXT)))
       AND NOT EXISTS (SELECT 1 FROM page2_ads p WHERE p.set_id = g.set_id AND (p.status != 'failed' OR p.adset_id IS NOT NULL OR p.at > ?2))
     ORDER BY orders DESC`,
  ).bind(AUTO_WHO, new Date(now.getTime() - MAX_TRIES_AFTER_MS).toISOString()).all<Source>();
  return results.filter((r) => r.orders >= MIN_ORDERS && !namesOther(r.caption_text, r.code));
}

/** Posts a person picked for page two (page2_picks), oldest first: seen and passed, sold or not. */
export async function pickedPosts(db: D1Database, now: Date): Promise<Source[]> {
  const { results } = await db.prepare(
    `SELECT k.set_id, s.code, s.caption_text, k.picked_by, 0 AS orders FROM page2_picks k JOIN creative_sets s ON s.id = k.set_id
     WHERE NOT EXISTS (SELECT 1 FROM page2_ads p WHERE p.set_id = k.set_id AND (p.status != 'failed' OR p.adset_id IS NOT NULL OR p.at > ?1)) ORDER BY k.at`,
  ).bind(new Date(now.getTime() - MAX_TRIES_AFTER_MS).toISOString()).all<Source>();
  return results.filter((r) => !namesOther(r.caption_text, r.code));
}

/** "801/3 1ตัว189 3ตัว549 ชุด#4 (Grok) [Stm Shop]": the product line and the promo prices are read from a campaign's name. */
export const adName = (code: string, set_id: number, caption: string) =>
  [code, ...new Set([...caption.matchAll(/(\d)\s*ตัว\s*(\d{3,4})(?!\d)/g)].map((m) => `${m[1]}ตัว${m[2]}`)), `ชุด#${set_id} (Grok) [Stm Shop]`].join(' ');

/**
 * The headline and the chat greeting come from the template ad, so they may name ITS product: 801/3 was built with
 * "แสล็คชาย รุ่น CK 3 ตัว 599" (2026-12-29, caught before it was on). Both are replaced by words that fit any product, the
 * ones the main page's own 801/3 test ads use.
 */
export function neutralWords(spec: any): any {
  const s = JSON.parse(JSON.stringify(spec));
  if (!s.link_data) return s;
  s.link_data.name = 'แชทใน Messenger';
  delete s.link_data.description; delete s.link_data.caption;
  s.link_data.page_welcome_message = JSON.stringify({
    type: 'VISUAL_EDITOR', version: 2, landing_screen_type: 'welcome_message', media_type: 'text',
    text_format: { customer_action_type: 'ice_breakers', message: {
      text: 'ขออนุญาตแจ้งเงื่อนไขการสั่งซื้อ\n1.สี และ ไซส์\n2.ชื่อ ที่อยู่ เบอร์ติดต่อ\n3.รายละเอียดการชำระ (โอน หรือ ปลายทาง)',
      ice_breakers: [{ title: 'สามารถแกะก่อนจ่ายได้ไหม', response: '' }, { title: 'สนใจสั่งซื้อ', response: '' }],
    } },
  });
  return s;
}

const plain = (s: string) => s.replace(/\s+/g, '').slice(0, 80);
const base64 = (data: ArrayBuffer | number[]) => {
  const b = data instanceof ArrayBuffer ? new Uint8Array(data) : Uint8Array.from(data);
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};

/** A set Benz asked to open now (`page2_open_now` = {set, at}): taken once, whatever comes of it; over an hour old = dropped. */
export async function takeOpenNow(db: D1Database, now = new Date()): Promise<number | null> {
  const row = await db.prepare("DELETE FROM meta_capi WHERE key = 'page2_open_now' RETURNING value").first<{ value: string }>();
  if (!row) return null;
  try {
    const v = JSON.parse(row.value), age = now.getTime() - Date.parse(v.at);
    return Number.isInteger(v.set) && age >= -60_000 && age < 3_600_000 ? v.set : null;
  } catch { return null; }
}

export async function growSecond(db: D1Database, meta: GrowMeta, o: GrowOpts): Promise<GrowResult> {
  const now = o.now ?? new Date(), at = now.toISOString();
  const lines: string[] = [], did: string[] = [];
  const step = async (name: string, f: () => Promise<void>) => { try { await f(); } catch (err: any) { lines.push(`${name}: ไม่สำเร็จ — ${String(err?.message ?? err).slice(0, 200)}`); } };
  const act = (text: string) => { lines.push(text); if (o.live) did.push(text); };
  const audit = (action: string, target: string, detail: object) => db.prepare('INSERT INTO audit (at, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)').bind(at, 'autopilot', action, target, JSON.stringify(detail)).run();
  let cap = o.cfg.max_total;

  if (!o.only) await step('เพดานงบ', async () => {
    if (!o.spend) { lines.push('เพดานงบ: อ่านค่าแอด 7 วันไม่ได้ ยังไม่ขยาย'); return; }
    const { mer, days } = await realMer(db, o.spend);
    const to = Math.min(nextCap(cap, o.goal.scale_pct), GROW_MAX_TOTAL);
    if (mer === null) lines.push(`เพดานงบ: มียอดจริงแค่ ${days} จาก 7 วัน (ต้อง 6) ยังไม่ขยาย`);
    else if (mer < o.goal.scale_mer) lines.push(`เพดานงบ: คง ${cap} — MER จริง 7 วัน ${mer.toFixed(2)} ต่ำกว่าเกณฑ์ ${o.goal.scale_mer}`);
    else if (to <= cap) lines.push(`เพดานงบ: คง ${cap} — ถึงเพดานที่ให้ขยายเอง (${GROW_MAX_TOTAL}) แล้ว`);
    else if (!o.capDay) lines.push(`เพดานงบ: MER จริง 7 วัน ${mer.toFixed(2)} ผ่านเกณฑ์ — เช้าวันจันทร์ขยาย ${cap} → ${to}`);
    else {
      if (o.live) { await savePage2(db, { max_total: to }, now); await audit('page2.cap', 'page2', { from: cap, to, mer }); }
      act(`${o.live ? 'ขยาย' : 'จะขยาย'}เพดานงบ ${cap} → ${to} บาท/วัน (MER จริง 7 วัน ${mer.toFixed(2)})`);
      cap = to;
    }
  });

  // What is on now, after the rules acted. Unreadable = nothing that adds budget is done.
  const entities = await meta.listEntities().catch((err: any) => { lines.push(`อ่านงบรวมไม่ได้ ไม่เปิดอะไรเพิ่ม: ${err?.message ?? err}`); return null; });
  if (!entities) return { at, live: o.live, lines, did };
  const on = new Set(entities.filter((e) => e.level === 'campaign' && e.status === 'ACTIVE').map((e) => e.id));
  let total = sumBudget(entities);
  const budget = o.startBudget;
  const full = () => total + budget > cap;

  if (!o.only) await step('คัดลอกแอดชนะ', async () => {
    if (!o.winners.length) { lines.push('คัดลอกแอดชนะ: ยังไม่มีแอดในกลุ่มทำเงินที่งบชนเพดานต่อแคมเปญ'); return; }
    const { results } = await db.prepare(`SELECT entity_id FROM proposals WHERE kind = 'dup' AND status IN ('failed', 'working') AND created_at >= ?`).bind(new Date(now.getTime() - MAX_TRIES_AFTER_MS).toISOString()).all<{ entity_id: string }>();
    const w = o.winners.find((x) => !results.some((r) => r.entity_id === x.id));
    if (!w) { lines.push('คัดลอกแอดชนะ: เพิ่งลองไปแล้ว รออีก 3 วัน'); return; }
    if (full()) { lines.push(`คัดลอกแอดชนะ: "${w.name}" รอ — งบรวม ${total} + ${budget} จะเกินเพดาน ${cap}`); return; }
    const objs = await meta.copyObjects(w.id);
    if (!objs.ads.length || objs.adsets.length + objs.ads.length > MAX_COPY_OBJECTS) { lines.push(`คัดลอกแอดชนะ: "${w.name}" มีโฆษณามากไปหรือไม่มีที่เปิดอยู่ คัดลอกเองใน Ads Manager`); return; }
    if (o.live) {
      const id = crypto.randomUUID();
      await db.prepare(`INSERT INTO proposals (id, created_at, kind, entity_id, entity_name, rule_id, plan, detail, status, decided_by, decided_at) VALUES (?, ?, 'dup', ?, ?, 'page2-dup', ?, ?, 'working', ?, ?)`)
        .bind(id, at, w.id, w.name, w.plan, JSON.stringify(w), AUTO_WHO, at).run();
      const set = (s: string) => db.prepare('UPDATE proposals SET status = ? WHERE id = ?').bind(s, id).run();
      let copy: { id: string; children: string[] } | null = null;
      try {
        copy = await meta.copyCampaign(w.id, ' (คัดลอก)');
        await meta.setDailyBudget(copy.id, budget);
        // In its stage before it is on: a running copy the rules don't know would be left alone.
        await applyMoves(db, [{ campaign_id: copy.id, name: `${w.name} (คัดลอก)`, from: null, to: 'testing' }], at, 'second');
        await audit('campaign.copy', w.id, { copy: copy.id, budget, page: 'second' });
        for (const c of copy.children) await meta.setStatus(c, 'ACTIVE');
        await meta.setStatus(copy.id, 'ACTIVE');
        await set('approved');
      } catch (err) {
        if (copy) await meta.setStatus(copy.id, 'PAUSED').catch(() => null);
        await set('failed');
        throw err;
      }
    }
    total += budget;
    act(`${o.live ? 'คัดลอก' : 'จะคัดลอก'}แอดชนะ "${w.name}" เริ่ม ${budget} บาท/วัน`);
  });

  await step('แอดทดสอบใหม่', async () => {
    const { results: ours } = await db.prepare(`SELECT p.campaign_id, c.stage_id FROM page2_ads p LEFT JOIN campaigns c ON c.campaign_id = p.campaign_id WHERE p.status = 'running'`).all<{ campaign_id: string; stage_id: string | null }>();
    const used = ours.filter((r) => on.has(r.campaign_id) && (r.stage_id ?? 'experiment') === 'experiment').length;
    if (used >= TEST_SLOTS) { lines.push(`แอดทดสอบใหม่: ครบ ${TEST_SLOTS} ช่องแล้ว รอกฎตัดสินตัวเดิม`); return; }
    const { ads } = await meta.activeAdPosts();
    const running = new Set(ads.map((a) => plain(a.message ?? '')).filter(Boolean));
    const src = [...(await pickedPosts(db, now)), ...(await provenPosts(db, now))].find((s) => (!o.only || s.set_id === o.only) && !running.has(plain(s.caption_text)));
    if (!src) { lines.push('แอดทดสอบใหม่: ไม่มีโพสต์เหลือให้ลอง — เลือกเพิ่มได้ที่หน้า ห้องจับคู่ ปุ่ม "เปิดในเพจสอง"'); return; }
    if (full()) { lines.push(`แอดทดสอบใหม่: ${src.code} ชุด#${src.set_id} รอ — งบรวม ${total} + ${budget} จะเกินเพดาน ${cap}`); return; }
    // Page two's own running picture ad gives the audience, the page and the chat settings: same model first.
    const family = src.code.split('/')[0].replace(/^E(?=\d)/i, '');
    const order = [...ads].sort((a, b) => Number(b.campaign_name.includes(family)) - Number(a.campaign_name.includes(family)));
    let tpl: Awaited<ReturnType<GrokMeta['adTemplate']>> | null = null;
    for (const a of order.slice(0, 10)) {
      const t = await meta.adTemplate(a.ad_id).catch(() => null);
      if (t?.spec && String(t.spec.page_id) === o.pageId && (t.spec.link_data || t.spec.photo_data)) { tpl = t; break; }
    }
    if (!tpl) { lines.push('แอดทดสอบใหม่: ไม่มีแอดภาพของเพจสองให้ใช้เป็นต้นแบบ'); return; }
    if (meta.verifiedAdvertiser && !(await meta.verifiedAdvertiser(tpl.adset_id))) throw new Error('บัญชีเพจสองไม่มีชุดโฆษณาที่ระบุผู้ลงโฆษณา');
    const name = adName(src.code, src.set_id, src.caption_text);
    if (o.live) {
      // A try that stopped before its ad set left an empty paused campaign: that one is used, not a second one made.
      const left = await db.prepare(`SELECT campaign_id FROM page2_ads WHERE set_id = ? AND adset_id IS NULL`).bind(src.set_id).first<{ campaign_id: string | null }>();
      await db.prepare(`INSERT OR REPLACE INTO page2_ads (set_id, code, status, name, at) VALUES (?, ?, 'working', ?, ?)`).bind(src.set_id, src.code, name, at).run();
      let campaign: string | null = null;
      try {
        const img = await db.prepare('SELECT c.full FROM creative_sets s JOIN creative_candidates c ON c.id = s.image_id WHERE s.id = ?').bind(src.set_id).first<{ full: ArrayBuffer | number[] | null }>();
        if (!img?.full) throw new Error('ไม่พบไฟล์ภาพของชุดนี้');
        const hash = await meta.uploadImage(base64(img.full));
        campaign = left?.campaign_id && (!meta.campaignAlive || (await meta.campaignAlive(left.campaign_id))) ? left.campaign_id : await meta.copyCampaignOnly(tpl.campaign_id, ` ชุด#${src.set_id}`);
        await db.prepare('UPDATE page2_ads SET campaign_id = ? WHERE set_id = ?').bind(campaign, src.set_id).run();
        await meta.rename(campaign, name);
        const cbo = await meta.campaignHasBudget(campaign);
        if (cbo) await meta.setDailyBudget(campaign, budget);
        const adset = await meta.createAdsetFrom(tpl.adset_id, campaign, name, cbo ? null : budget);
        await db.prepare('UPDATE page2_ads SET adset_id = ? WHERE set_id = ?').bind(adset, src.set_id).run();
        const ad = await meta.createAd(adset, name, await meta.createCreative(name, neutralWords(buildSpec(tpl.spec, src.caption_text, hash))), 'ACTIVE');
        await applyMoves(db, [{ campaign_id: campaign, name, from: null, to: 'experiment' }], at, 'second');
        await meta.setStatus(adset, 'ACTIVE');
        await meta.setStatus(campaign, 'ACTIVE');
        await db.prepare(`UPDATE page2_ads SET status = 'running', ad_id = ? WHERE set_id = ?`).bind(ad, src.set_id).run();
        await audit('page2.ad', String(src.set_id), { campaign, adset, ad, budget, code: src.code });
      } catch (err: any) {
        if (campaign) await meta.setStatus(campaign, 'PAUSED').catch(() => null);
        await db.prepare(`UPDATE page2_ads SET status = 'failed', error = ? WHERE set_id = ?`).bind(String(err?.message ?? err).slice(0, 500), src.set_id).run();
        throw err;
      }
    }
    total += budget;
    act(`${o.live ? 'เปิด' : 'จะเปิด'}แอดทดสอบ ${src.code} ชุด#${src.set_id} (${src.picked_by ? 'คนเลือกจากห้องจับคู่' : `ขายในเพจหลักแล้ว ${src.orders} ออเดอร์`}) ${budget} บาท/วัน`);
  });
  lines.push(`งบรวมที่เปิดอยู่ ${total} จากเพดาน ${cap} บาท/วัน`);
  return { at, live: o.live, lines, did };
}
