// "⛔เช็กก่อน PK-2342 สมชาย": a page-two bill the system isn't sure of carries a mark in front of its name, like the main
// page's ⛔ขาดตำบล (addressFlag.ts; Benz 2026-12-29: "อันไหนไม่ชัวร์ ให้ดอกจันไว้ข้างหน้า"). Put on a draft that was filled with a
// warning, or that couldn't be filled. A person takes it off after checking. A bill that already has a ⛔ keeps that one.
// `p2_mark:<no>` in meta_capi = a bill to mark at the next sweep (a doubt found by someone reading the chat).

import { audit } from './db.ts';
import { billByNo } from './page2Bill.ts';
import { call, type P365Env, type P365Order } from './p365fill.ts';

export const UNSURE = '⛔เช็กก่อน';
const KEY = 'p2_mark:';
const content = (o: P365Order) => `${o.items.map((i) => `${i.variant?.code}×${i.quantity}@${i.price}`).sort().join(',')}|${Number(o.total)}`;

/** Only the name changes; items and total are read back. False = nothing written (not a draft, or marked already). */
export async function markUnsure(env: P365Env & { DB: D1Database }, id: number): Promise<boolean> {
  const o = await call<P365Order>(env, `orders/${id}.json`);
  if (o?.stage !== 'draft' || (o.customer_name ?? '').startsWith('⛔')) return false;
  const name = `${UNSURE} ${(o.customer_name ?? '').trim()}`;
  const items = o.items.map((i) => ({ id: i.id, name: i.name, note: i.note, price: i.price, quantity: i.quantity, product_id: i.variant?.id ?? null }));
  await call(env, `orders/${id}.json`, { method: 'PUT', body: { order: { stage: 'draft', customer_name: name }, order_items: items } });
  const back = await call<P365Order>(env, `orders/${id}.json`);
  const ok = back.customer_name === name && content(back) === content(o);
  await audit(env.DB, 'อัตโนมัติ', 'page2.mark', String(o.no), { ok }).catch(() => null);
  if (!ok) throw new Error(`ใส่ ${UNSURE} หน้าบิล #${o.no} แล้วบิลไม่เหมือนเดิม`);
  return true;
}

export async function markStep(env: P365Env & { DB: D1Database }, limit = 3): Promise<void> {
  const { results } = await env.DB.prepare(`SELECT key FROM meta_capi WHERE key LIKE '${KEY}%' LIMIT ?`).bind(limit).all<{ key: string }>();
  for (const { key } of results) {
    const o = await billByNo(env, Number(key.slice(KEY.length)));
    await env.DB.prepare('DELETE FROM meta_capi WHERE key = ?').bind(key).run();
    if (o) await markUnsure(env, o.id);
  }
}
