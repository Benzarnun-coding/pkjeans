// Page two's bill after a clean fill (Benz 2026-12-29). Page two has no chat in Page365, so Page365 can't send its bill the
// way it does the main page's (autoSend.ts). Two parts, each with its own switch in page2.ts, both starting at "dry":
//   send  – a summary of the bill goes to the customer in page two's own Messenger. Meta refuses this for anyone who isn't on
//           the app's team until `pages_messaging` passes App Review (docs/app-review.md); a refusal is told to a person.
//   ready – the bill leaves draft and goes to เตรียมส่ง, like the main page's. Needs no message and no review.
// Same checks as the main page: only a fill with no warning, 30 minutes later, read again, unchanged (holdReason).
// The dry run keeps the message without the customer's name, phone and address.

import { orderLink, postOrderChannel, type AutoEnv } from './autoFill.ts';
import { bareName } from './addressFlag.ts';
import { holdReason, moveToReady, WAIT_MIN, type Queued } from './autoSend.ts';
import { audit } from './db.ts';
import { loadPage2, saveDry } from './page2.ts';
import { call, type P365Order } from './p365fill.ts';
import { sendPageMessage, type WebhookEnv } from './webhook.ts';

const QUEUE = 'p2_send_q:';
/** Meta's reply window, less a little for clocks. */
const WINDOW_MS = 23.5 * 3_600_000;

export interface Queued2 extends Queued { psid: string; mid: string }

export async function queueSecond(db: D1Database, o: Pick<P365Order, 'id' | 'no' | 'total' | 'items'>, note: { psid: string; mid: string }, at = new Date()): Promise<void> {
  const q: Queued2 = { id: o.id, no: o.no, total: Number(o.total), items: o.items.reduce((t, i) => t + i.quantity, 0), at: at.toISOString(), psid: note.psid, mid: note.mid };
  await db.prepare('INSERT OR REPLACE INTO meta_capi (key, value) VALUES (?, ?)').bind(`${QUEUE}${o.no}`, JSON.stringify(q)).run();
}

const baht = (n: number) => Math.round(n).toLocaleString('en-US');
const sizeOf = (sku: string | null | undefined) => (sku ?? '').split('-').pop()?.toUpperCase() ?? '';

/** What the customer gets. `hide` = for the dry run's record: no name, phone or address. Page two's chat says ครับ. */
export function billMessage(o: P365Order, opts: { hide?: boolean } = {}): string {
  const s = o.structural_address;
  const items = o.items.map((i) => `• ${i.name.trim()}${sizeOf(i.variant?.code) && !/ไซส์|size/i.test(i.name) ? ` ไซส์ ${sizeOf(i.variant?.code)}` : ''} × ${i.quantity}`);
  const bkk = /กรุงเทพ/.test(s?.province ?? '');
  const part = (label: string, v: string | null | undefined) => (v?.trim() ? (v.trim().startsWith(label) ? v.trim() : `${label}${v.trim()}`) : '');
  const address = [s?.street?.trim(), part(bkk ? 'แขวง' : 'ต.', s?.subdistrict), part(bkk ? 'เขต' : 'อ.', s?.district), bkk ? 'กรุงเทพฯ' : part('จ.', s?.province), s?.postal_code].filter(Boolean).join(' ');
  const name = bareName(o.customer_name ?? '').replace(/^P2-/, '');
  return [
    'สรุปออเดอร์ของลูกค้าครับ 🙏',
    ...items,
    o.cod ? `ยอดเก็บปลายทาง ${baht(Number(o.total))} บาท` : `ยอดโอน ${baht(Number(o.total))} บาท`,
    '',
    'จัดส่งที่',
    ...(opts.hide ? ['[ชื่อ เบอร์ และที่อยู่ลูกค้า ตามบิล]'] : [`${name} โทร ${o.customer_phone ?? ''}`.trim(), address]),
    '',
    'ถ้ามีตรงไหนต้องแก้ พิมพ์บอกในแชทนี้ได้เลยครับ',
  ].join('\n');
}

export interface SecondResult { no: number; why: string | null; send: 'off' | 'dry' | 'sent' | 'failed'; ready: 'off' | 'dry' | 'moved' | 'later' | 'failed' }

/** Bills that waited 30 minutes, a few a call. A bill is taken off the queue before anything is sent: never two messages. */
export async function secondSendStep(env: AutoEnv & WebhookEnv, now = new Date(), limit = 2): Promise<SecondResult[]> {
  const { results } = await env.DB.prepare(`SELECT key, value FROM meta_capi WHERE key LIKE '${QUEUE}%'`).all<{ key: string; value: string }>();
  const due = results.map((r) => ({ key: r.key, q: JSON.parse(r.value) as Queued2 })).filter((x) => now.getTime() - Date.parse(x.q.at) >= WAIT_MIN * 60_000)
    .sort((a, b) => a.q.at.localeCompare(b.q.at)).slice(0, limit);
  if (!due.length) return [];
  const cfg = await loadPage2(env.DB);
  const out: SecondResult[] = [];
  for (const { key, q } of due) {
    const bill = await call<P365Order>(env, `orders/${q.id}.json`).catch(() => null);
    if (!bill) continue; // Page365 not reachable: stays in the queue
    const took = await env.DB.prepare('DELETE FROM meta_capi WHERE key = ?').bind(key).run();
    if (!took.meta.changes) continue;
    const r: SecondResult = { no: q.no, why: holdReason(q, bill), send: 'off', ready: 'off' };
    const link = `[#${q.no}](<${orderLink(env, q.id)}>)`;
    const record = (ok: boolean, detail: string) => saveDry(env.DB, { mid: q.mid, kind: 'message', psid: q.psid, at: q.at, ok, value: q.total, detail });
    if (r.why) { await record(false, `บิล #${q.no}: ${r.why}`); out.push(r); continue; }

    if (cfg.send === 'dry') { await record(true, billMessage(bill, { hide: true })); r.send = 'dry'; }
    if (cfg.send === 'on') {
      const last = await env.DB.prepare('SELECT max(at) at FROM chat_messages WHERE psid = ? AND from_page = 0').bind(q.psid).first<{ at: string | null }>();
      let error: string | null = null;
      if (!last?.at || now.getTime() - Date.parse(last.at) > WINDOW_MS) error = 'ลูกค้าไม่ได้พิมพ์มาเกิน 24 ชม. Meta ไม่ให้ส่ง';
      else await sendPageMessage(env, q.psid, billMessage(bill)).catch((e) => { error = String(e?.message ?? e).slice(0, 300); });
      r.send = error ? 'failed' : 'sent';
      await audit(env.DB, 'อัตโนมัติ', error ? 'page2.message_failed' : 'page2.message', String(q.no), { error });
      if (error) await postOrderChannel(env, (m) => `💬 ส่งสรุปบิล ${link} เข้าแชทเพจสองไม่ได้ ช่วยส่งเอง ${m}\n• ${error}`).catch(() => null);
    }

    if (cfg.ready === 'dry') r.ready = 'dry';
    if (cfg.ready === 'on') {
      await call(env, `orders/${q.id}/advance.json`, { method: 'PUT' }).catch(() => null);
      const after = await call<P365Order>(env, `orders/${q.id}.json`).catch(() => null);
      const moved = !!after && after.stage !== 'draft';
      await audit(env.DB, 'อัตโนมัติ', moved ? 'page2.bill_advanced' : 'bill.send_failed', String(q.no), { stage: after?.stage ?? null, total: q.total, page: 'second' });
      r.ready = moved ? await moveToReady(env, q, 'on', now).catch(() => 'failed' as const) as SecondResult['ready'] : 'failed';
      if (r.ready === 'failed') await postOrderChannel(env, (m) => `📦 บิลเพจสอง ${link} ย้ายไปเตรียมส่งไม่ได้ ช่วยกดเอง ${m}`).catch(() => null);
    }
    out.push(r);
  }
  return out;
}
