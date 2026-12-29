// Page two (Stm Shop / ad account PKjeans2) working by itself like the main page (Benz 2026-12-29).
//
// Its parts, each off / dry / on, all starting at "dry" (works everything out, changes nothing outside):
//   rules     – the same stage rules, run on page two's ad account after every main run, with a total budget cap of its own
//   fill      – an admin's order note in page two's chat opens and fills its Page365 bill (both pages are in one Page365 shop)
//   send      – the bill's summary goes to the customer in page two's chat; ready – the bill moves to เตรียมส่ง (page2Send.ts)
//   purchases – the note's sale goes to Meta as page two's purchase. Needs page two's own dataset, and the admins must stop
//               tagging sales in page two's inbox first: Meta can't delete an event, so both together count twice.
// Whose chat it is comes from second_psids, written before anything else is done with a delivery (webhook.ts).

export type P2Mode = 'off' | 'dry' | 'on';
export type P2Part = 'rules' | 'fill' | 'purchases' | 'grow' | 'send' | 'ready';
export const P2_PARTS: P2Part[] = ['rules', 'fill', 'purchases', 'grow', 'send', 'ready'];

export interface Page2Config {
  rules: P2Mode; fill: P2Mode; purchases: P2Mode;
  /** copies of winners, a higher cap, new test ads (page2Grow.ts) */
  grow: P2Mode;
  /** the bill's summary to the customer in page two's chat; the bill moved to เตรียมส่ง (page2Send.ts) */
  send: P2Mode; ready: P2Mode;
  /** Meta dataset of page two for its purchases */
  dataset_id: string;
  /** Total budget a day over page two's switched-on ads: only stops increases, like the main cap */
  max_total: number;
  /** When fill / purchases were last switched on: notes typed before that were handled by hand */
  since: Partial<Record<P2Part, string>>;
}

export const SECOND_PAGE_ID = '161176587085952';
export const page2Id = (env: { META_PAGE_ID_2?: string }) => env.META_PAGE_ID_2 ?? SECOND_PAGE_ID;

const KEY = 'page2';
const DEFAULT: Page2Config = { rules: 'dry', fill: 'dry', purchases: 'dry', grow: 'dry', send: 'dry', ready: 'dry', dataset_id: '', max_total: 2000, since: {} };
const isMode = (v: unknown): v is P2Mode => v === 'off' || v === 'dry' || v === 'on';

/** Throws when it can't be read: a caller about to write something must not guess. */
export async function loadPage2(db: D1Database): Promise<Page2Config> {
  const r = await db.prepare('SELECT value FROM meta_capi WHERE key = ?').bind(KEY).first<{ value: string }>();
  return r ? { ...DEFAULT, ...JSON.parse(r.value) } : { ...DEFAULT };
}

export async function savePage2(db: D1Database, input: unknown, now = new Date()): Promise<Page2Config> {
  const x = (input ?? {}) as Record<string, unknown>;
  const cur = await loadPage2(db);
  const next: Page2Config = { ...cur, since: { ...cur.since } };
  if (x.dataset_id !== undefined) {
    next.dataset_id = String(x.dataset_id).trim();
    if (next.dataset_id && !/^\d{5,25}$/.test(next.dataset_id)) throw new Error('Dataset ID ต้องเป็นตัวเลข');
    const main = await db.prepare("SELECT value FROM meta_capi WHERE key = 'dataset_id'").first<{ value: string }>();
    if (next.dataset_id && next.dataset_id === main?.value) throw new Error('นี่คือ Dataset ของเพจหลัก ต้องใช้ของเพจสอง');
  }
  if (x.max_total !== undefined) {
    const n = Math.round(Number(x.max_total));
    if (!(n >= 50 && n <= 100_000)) throw new Error('เพดานงบรวมต้องอยู่ระหว่าง 50–100,000 บาท');
    next.max_total = n;
  }
  for (const part of P2_PARTS) {
    if (x[part] === undefined) continue;
    if (!isMode(x[part])) throw new Error('โหมดต้องเป็น off, dry หรือ on');
    if (x[part] === 'on' && cur[part] !== 'on') next.since[part] = now.toISOString();
    next[part] = x[part];
  }
  if (next.purchases === 'on' && !next.dataset_id) throw new Error('ต้องใส่ Dataset ID ของเพจสองก่อนเปิดส่งยอดซื้อ');
  await db.prepare('INSERT OR REPLACE INTO meta_capi (key, value) VALUES (?, ?)').bind(KEY, JSON.stringify(next)).run();
  return next;
}

// ---- whose customer ----

/** SQL: rows of the main page only, for queries on tables with a psid. */
export const MAIN_PSID = 'psid NOT IN (SELECT psid FROM second_psids)';
export const SECOND_PSID = 'psid IN (SELECT psid FROM second_psids)';

export async function isSecondPsid(db: D1Database, psid: string): Promise<boolean> {
  return !!(await db.prepare('SELECT 1 AS x FROM second_psids WHERE psid = ?').bind(psid).first());
}

export async function secondPsidsOf(db: D1Database, psids: (string | null | undefined)[]): Promise<Set<string>> {
  const list = [...new Set(psids.filter((p): p is string => !!p))];
  if (!list.length) return new Set();
  const { results } = await db.prepare('SELECT psid FROM second_psids WHERE psid IN (SELECT value FROM json_each(?))').bind(JSON.stringify(list)).all<{ psid: string }>();
  return new Set(results.map((r) => r.psid));
}

type Ev = { sender?: { id: string }; recipient?: { id: string }; message?: { is_echo?: boolean } };
/** Customers in a webhook delivery's page-two entries (an echo is the page's own message: its customer is the recipient). */
export function secondCustomers(entries: { id?: string; messaging?: Ev[]; standby?: Ev[] }[], pageId: string): string[] {
  const out = new Set<string>();
  for (const e of entries) {
    if (String(e.id ?? '') !== pageId) continue;
    for (const ev of [...(e.messaging ?? []), ...(e.standby ?? [])]) {
      const id = ev.message?.is_echo ? ev.recipient?.id : ev.sender?.id;
      if (id && id !== pageId) out.add(id);
    }
  }
  return [...out];
}

export async function markSecond(db: D1Database, psids: string[], now = new Date()): Promise<void> {
  if (!psids.length) return;
  await db.prepare('INSERT OR IGNORE INTO second_psids (psid, at) SELECT value, ?1 FROM json_each(?2)').bind(now.toISOString(), JSON.stringify(psids)).run();
}

// ---- gates ----

/**
 * What may be done with a note: null = the main page's (its own switches decide), else page two's mode for that part.
 * "on" holds only for notes typed after the switch went on; older ones were done by hand.
 */
export async function noteGate(db: D1Database, note: { psid: string; at: string }, part: 'fill' | 'purchases'): Promise<{ mode: P2Mode; cfg: Page2Config } | null> {
  if (!note.psid || !(await isSecondPsid(db, note.psid))) return null;
  const cfg = await loadPage2(db);
  const early = cfg[part] === 'on' && note.at < (cfg.since[part] ?? '9999');
  return { mode: early ? 'off' : cfg[part], cfg };
}

/** Notes typed at or after this may be filled for page two; '9999' = none. For the sweep's query. */
export async function fillSince(db: D1Database): Promise<string> {
  const cfg = await loadPage2(db);
  return cfg.fill === 'on' ? cfg.since.fill ?? '9999' : '9999';
}

export interface DryRow { mid: string; kind: 'fill' | 'purchase' | 'message'; psid: string; at: string; ok: boolean; value: number | null; detail: string | null }
export async function saveDry(db: D1Database, r: DryRow): Promise<void> {
  await db.prepare('INSERT OR REPLACE INTO page2_dry (mid, kind, psid, at, ok, value, detail) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(r.mid, r.kind, r.psid, r.at, r.ok ? 1 : 0, r.value, r.detail).run();
}

export interface Page2Status {
  config: Page2Config;
  week: { chats: number; from_ads: number; notes: number };
  last_chat_at: string | null;
  dry: { kind: 'fill' | 'purchase' | 'message'; at: string; ok: number; value: number | null; detail: string | null; text: string | null }[];
  run: { run_at: string; dry_run: number; summary: string; report: unknown } | null;
  /** What page2Grow.ts did or would do after the last run */
  grow: { at: string; live: boolean; lines: string[] } | null;
}

/** Everything the settings card shows. */
export async function page2Status(db: D1Database, now = new Date()): Promise<Page2Status> {
  const since = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const IN = 'psid IN (SELECT psid FROM second_psids)';
  const n = (sql: string) => db.prepare(sql).bind(since).first<{ n: number }>().then((r) => r?.n ?? 0);
  const [config, chats, from_ads, notes, last, dry, run, grow] = await Promise.all([
    loadPage2(db),
    n(`SELECT COUNT(DISTINCT psid) n FROM chat_messages WHERE at >= ? AND ${IN}`),
    n(`SELECT COUNT(DISTINCT psid) n FROM ad_referrals WHERE at >= ? AND ad_id IS NOT NULL AND ${IN}`),
    n(`SELECT COUNT(*) n FROM order_notes WHERE at >= ? AND ${IN}`),
    db.prepare(`SELECT MAX(at) at FROM chat_messages WHERE ${IN}`).first<{ at: string | null }>(),
    db.prepare('SELECT d.kind, d.at, d.ok, d.value, d.detail, n.text FROM page2_dry d LEFT JOIN order_notes n ON n.mid = d.mid ORDER BY d.at DESC LIMIT 60').all<Page2Status['dry'][number]>().then((r) => r.results),
    db.prepare("SELECT run_at, dry_run, summary, report FROM runs WHERE trigger LIKE 'page2%' ORDER BY id DESC LIMIT 1").first<{ run_at: string; dry_run: number; summary: string; report: string }>(),
    db.prepare("SELECT value FROM meta_capi WHERE key = 'page2_grow_last'").first<{ value: string }>(),
  ]);
  return { config, week: { chats, from_ads, notes }, last_chat_at: last?.at ?? null, dry, run: run ? { ...run, report: JSON.parse(run.report) } : null, grow: grow ? JSON.parse(grow.value) : null };
}
