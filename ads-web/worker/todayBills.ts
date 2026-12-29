// Today's bills straight from Page365, counted per Facebook page (Benz 2026-12-29: the board showed Meta's 4 orders for
// page two while the page had 16). Both pages' bills are in the one Page365 shop; page two's carry its name ("P2STM Shop",
// pageSplit.ts). Reads only, and to look at only: nothing here is stored as an order or reaches the rules, the goal or
// Meta. The day enters the books through the morning fetch as before (p365Fetch.ts).

import { countsAsSale, type DetailOrder } from './p365Fetch.ts';
import { secondPsidsOf } from './page2.ts';
import { pageOfBill, type ShopPage } from './pageSplit.ts';

const FRESH_MS = 5 * 60_000;
/** Bills read per call; the page asks again while some are left. */
const BUDGET = 60;
const AT_ONCE = 5;
const MAX_PAGES = 12;

interface ListRow { id: number; no: number; stage: string; total?: number | string | null; created_at: string }
/** sig = stage and total when it was read: a bill is read again when either changes. page null = not a sale. */
interface Seen { sig: string; page: ShopPage | null; total: number }
interface State { bills: Record<string, Seen>; left: number }
type Get = <T>(path: string) => Promise<T>;

export interface TodayBills { date: string; at: string | null; pages: Record<ShopPage, { orders: number; revenue: number }> | null; left: number; error: string | null }

const bkkDay = (ms: number) => new Date(ms + 7 * 3_600_000).toISOString().slice(0, 10);

function sum(date: string, at: string, s: State): TodayBills {
  const pages = { main: { orders: 0, revenue: 0 }, second: { orders: 0, revenue: 0 }, unknown: { orders: 0, revenue: 0 } };
  for (const b of Object.values(s.bills)) if (b.page) { pages[b.page].orders++; pages[b.page].revenue += b.total; }
  return { date, at, pages, left: s.left, error: null };
}

/** `pages` counts only the bills read so far while `left` > 0. An error is said, never shown as 0. */
export async function todayBills(db: D1Database, get: Get, now = Date.now()): Promise<TodayBills> {
  const date = bkkDay(now), key = `p365today:${date}`;
  const old = await db.prepare('SELECT fetched_at, data FROM meta_cache WHERE key = ?').bind(key).first<{ fetched_at: string; data: string }>();
  const was: State = old ? JSON.parse(old.data) : { bills: {}, left: 1 };
  if (old && !was.left && now - Date.parse(old.fetched_at) < FRESH_MS) return sum(date, old.fetched_at, was);
  try {
    const list = new Map<number, ListRow>();
    for (let page = 1; ; page++) {
      if (page > MAX_PAGES) throw new Error('รายการบิลวันนี้ยาวเกินที่อ่านได้');
      const { orders } = await get<{ orders: ListRow[] }>(`orders.json?page=${page}`);
      for (const o of orders) if (bkkDay(Date.parse(o.created_at)) === date) list.set(o.id, o);
      if (!orders.length || orders.some((o) => bkkDay(Date.parse(o.created_at)) < date)) break;
    }
    // Only bills still on the list are carried over, so a deleted one drops out.
    const next: State = { bills: {}, left: 0 };
    const todo: ListRow[] = [];
    for (const o of list.values()) {
      const b = was.bills[o.id];
      if (b) next.bills[o.id] = b;
      // An unnamed bill is looked at again: staff may write the page's name later.
      if (!b || b.sig !== `${o.stage}|${o.total ?? ''}` || b.page === 'unknown') todo.push(o);
    }
    todo.sort((a, b) => Number(a.id in next.bills) - Number(b.id in next.bills));
    const now_ = todo.slice(0, BUDGET);
    next.left = todo.slice(BUDGET).filter((o) => next.bills[o.id]?.page !== 'unknown').length;
    for (let i = 0; i < now_.length; i += AT_ONCE) {
      const read = await Promise.all(now_.slice(i, i + AT_ONCE).map(async (o) => ({ o, d: await get<DetailOrder>(`orders/${o.id}.json`) })));
      const second = await secondPsidsOf(db, read.map(({ d }) => d.customer_fbid));
      for (const { o, d } of read) {
        const total = Number(d.total) || 0;
        // 0 baht = an exchange slip, not a sale (as in the morning fetch).
        next.bills[o.id] = { sig: `${o.stage}|${o.total ?? ''}`, page: countsAsSale(d) && total > 0 ? pageOfBill(d, second) : null, total };
      }
    }
    const at = new Date(now).toISOString();
    await db.prepare('INSERT INTO meta_cache (key, fetched_at, data) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET fetched_at = excluded.fetched_at, data = excluded.data').bind(key, at, JSON.stringify(next)).run();
    return sum(date, at, next);
  } catch (err: any) {
    return { date, at: null, pages: null, left: 0, error: String(err?.message ?? err).slice(0, 200) };
  }
}
