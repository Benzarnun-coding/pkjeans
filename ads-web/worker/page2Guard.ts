// Page two's rules must not cut ads that sell when it is the sale's way to Meta that broke (Benz 2026-12-29).
// From the day its admins stop tagging sales, Meta knows a sale of page two only because the system sent it (notePurchases.ts).
// If that stops, every campaign looks like it sold nothing: hourly matching then credits no bill either, so the Page365
// overlay doesn't trust the day and the rules read Meta's zeros. So before each run the shop's own count of page two's orders
// is compared with Meta's, day by day; a day where Meta knows under half = cuts, pauses and moves to retest wait. Raises don't.

import { bkkDate } from './conversionStore.ts';
import type { CampaignDayRow } from '../../ads-engine/src/meta.ts';

export const MIN_ORDERS = 5, MIN_SHARE = 0.5;
const IN = 'psid IN (SELECT psid FROM second_psids)';

export interface DayGap { date: string; orders: number; meta: number }

/** Page two's orders a day by our own count: its Page365 bills, or the customers with an order note when that is more. */
export async function ordersByDay(db: D1Database, dates: string[]): Promise<Map<string, number>> {
  const list = JSON.stringify(dates);
  const [bills, notes] = await Promise.all([
    db.prepare(`SELECT o.date, count(*) n FROM p365_orders o JOIN p365_order_pages p ON p.order_no = o.order_no AND p.date = o.date
      WHERE o.date IN (SELECT value FROM json_each(?)) AND coalesce(p.manual_page, p.auto_page) = 'second' GROUP BY 1`).bind(list).all<{ date: string; n: number }>(),
    db.prepare(`SELECT date(at, '+7 hours') date, count(DISTINCT psid) n FROM order_notes WHERE ${IN} AND date(at, '+7 hours') IN (SELECT value FROM json_each(?)) GROUP BY 1`).bind(list).all<{ date: string; n: number }>(),
  ]);
  const out = new Map(dates.map((d) => [d, 0]));
  for (const r of [...bills.results, ...notes.results]) out.set(r.date, Math.max(out.get(r.date) ?? 0, r.n));
  return out;
}

/** Days Meta knows too few of. `meta` = its purchases per day over the whole account. */
export function gaps(orders: Map<string, number>, meta: Map<string, number>): DayGap[] {
  return [...orders].map(([date, n]) => ({ date, orders: n, meta: meta.get(date) ?? 0 })).filter((d) => d.orders >= MIN_ORDERS && d.meta < d.orders * MIN_SHARE);
}

/** Sales of the last 24 hours Meta refused (or that never got an answer), out of all page two's. */
export async function sendErrors(db: D1Database, now: Date): Promise<{ failed: number; of: number; last: string | null }> {
  const r = await db.prepare(`SELECT count(*) n, sum(status = 'error') e, max(CASE WHEN status = 'error' THEN detail END) d FROM note_purchases WHERE at >= ? AND ${IN} AND status != 'skipped'`)
    .bind(new Date(now.getTime() - 86_400_000).toISOString()).first<{ n: number; e: number | null; d: string | null }>();
  return { failed: r?.e ?? 0, of: r?.n ?? 0, last: r?.d ?? null };
}

/**
 * Why page two's cuts must wait, or null. Looks at the last 3 finished days; today is judged by refused sends only (Meta's
 * count of today runs behind). Not readable = wait too: a kept ad costs a day's small budget, a wrongly cut one its learning.
 */
export async function holdCuts(db: D1Database, daily: () => Promise<CampaignDayRow[]>, now: Date): Promise<string | null> {
  try {
    const dates = [3, 2, 1].map((d) => bkkDate(d, now.getTime()));
    const [orders, rows, err] = await Promise.all([ordersByDay(db, dates), daily(), sendErrors(db, now)]);
    const meta = new Map<string, number>();
    for (const r of rows) meta.set(r.date, (meta.get(r.date) ?? 0) + r.purchases);
    const bad = gaps(orders, meta);
    if (bad.length) return `Meta รู้ยอดเพจสองไม่ครบ: ${bad.map((d) => `${d.date} ขายจริง ${d.orders} ออเดอร์ Meta เห็น ${d.meta}`).join(' · ')}`;
    if (err.failed >= 2 && err.failed * 2 >= err.of) return `ส่งยอดเพจสองให้ Meta ไม่เข้า ${err.failed} จาก ${err.of} ใน 24 ชม.${err.last ? `: ${err.last.slice(0, 120)}` : ''}`;
    return null;
  } catch (e: any) {
    return `เช็กยอดเพจสองกับ Meta ไม่ได้ (${String(e?.message ?? e).slice(0, 120)})`;
  }
}
