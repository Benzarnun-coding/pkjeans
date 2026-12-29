// Page two's bills in Page365 (Benz 2026-12-29). Page two is not connected to Page365, so there is no customer or chat of
// it there: the chat, the photos and the Facebook name are read from the page itself (Meta), and the bill is opened the way
// the orders page's own "เปิดบิล" button does for a customer without a chat (`POST orders/offline.json {customer: {name}}`,
// read from the app's code on 29 Dec 2026), named "P2-<Facebook name>". Items and address follow in autoFill.ts.

import type { ChatMessage } from './addressReader.ts';
import { bareName } from './addressFlag.ts';
import type { StoredNote } from './orderNotes.ts';
import { call, type P365Env, type P365Order } from './p365fill.ts';
import { signOf } from './pageSplit.ts';

type Page = { id: string; token: string };

/** The customer's chat with the page, oldest first, in the shape the address reader takes. */
export async function readChat(page: Page, psid: string, version = 'v21.0'): Promise<ChatMessage[]> {
  const q = new URLSearchParams({ platform: 'messenger', user_id: psid, fields: 'messages.limit(100){message,from,created_time,attachments{mime_type,image_data}}', access_token: page.token });
  const res = await fetch(`https://graph.facebook.com/${version}/${page.id}/conversations?${q}`);
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok || body.error) throw new Error(`อ่านแชทเพจสองไม่ได้: ${body?.error?.message ?? res.status}`);
  const list: any[] = body.data?.[0]?.messages?.data ?? [];
  return list.map((m) => ({
    own: String(m.from?.id) === page.id, message: m.message ?? null, created_at: new Date(m.created_time).toISOString(),
    attachments: (m.attachments?.data ?? []).filter((a: any) => a.image_data?.url).map((a: any) => ({ url: a.image_data.url, content_type: a.mime_type ?? 'image/jpeg' })),
  })).sort((a, b) => a.created_at.localeCompare(b.created_at));
}

export const p2Name = (facebookName: string) => `P2-${facebookName.replace(/\s+/g, ' ').trim()}`;

/** A bill name without ⛔, warehouse prefix and page sign ("P2-0674 สมชาย", and the admins' own "p2stm shop-สมชาย", "P stm - สมชาย" → "สมชาย"), for comparing. */
const plain = (s: unknown) => bareName(String(s ?? '')).replace(/^((P2?[\s-]*)?STM(\s*SHOP)?|P2)(?![A-Za-z0-9])[\s-]*/i, '').replace(/^\d{4}\s+/, '').replace(/\s+/g, ' ').trim().toLowerCase();

/** Page two's bill for this Facebook name. */
export function isBillOf(o: P365Order, facebookName: string): boolean {
  const want = plain(facebookName);
  return !!want && !!signOf(o) && !o.customer_fbid && [o.customer_name, (o as any).customer_origin].some((x) => plain(x) === want);
}

/**
 * An empty bill an admin opened for this customer under a shorter name: they type the first name only ("p2stm shop-ทินกร"
 * for "ทินกร โคตรชมภู"; 14 of the 16 bills of 29 Dec 2026), within a minute of the note.
 */
export function isShortBillOf(o: P365Order, facebookName: string): boolean {
  const p = plain(o.customer_name);
  return isEmptyAdminBill(o) && !!p && plain(facebookName).startsWith(`${p} `);
}
const isEmptyAdminBill = (o: P365Order) => o.stage === 'draft' && !o.items.length && !o.customer_fbid && /STM/i.test(signOf(o.customer_name)?.sign ?? '');
const SHORT_MS = 10 * 60_000, NEAR_MS = 3 * 60_000;

export async function billByNo(env: P365Env, no: number): Promise<P365Order | null> {
  const list = await call<{ orders?: { id: number; no: number }[] }>(env, `orders.json?page=1&search=${no}`);
  const hit = list.orders?.find((o) => o.no === no);
  return hit ? call<P365Order>(env, `orders/${hit.id}.json`) : null;
}

/**
 * A bill already opened under this name around the note: by an admin, or by us just before a run was cut short. Drafts from
 * 12 h around it, other bills from an hour before it. `taken`: the bill belongs to another customer's note (same name).
 */
export async function findBill(env: P365Env, note: Pick<StoredNote, 'at'>, facebookName: string, taken: (no: number) => Promise<boolean>, maxChecks = 20): Promise<{ bill?: P365Order; ask?: string }> {
  type Row = { id: number; stage: string; created_at: string; customer?: { type?: string } };
  const t = Date.parse(note.at);
  const [drafts, all] = await Promise.all(['&stage=draft', ''].map((q) => call<{ orders?: Row[] }>(env, `orders.json?page=1${q}`).then((r) => r.orders ?? [])));
  const gap = (o: Row) => Date.parse(o.created_at) - t;
  const near = [...new Map([...drafts, ...all].map((o) => [o.id, o])).values()]
    .filter((o) => o.customer?.type !== 'FbCustomer') // a main-page customer's bill
    .filter((o) => (o.stage === 'draft' ? Math.abs(gap(o)) <= 12 * 3_600_000 : gap(o) >= -3_600_000 && gap(o) <= 12 * 3_600_000) && !['voided', 'expired'].includes(o.stage))
    .sort((a, b) => Math.abs(gap(a)) - Math.abs(gap(b))).slice(0, maxChecks);
  const empty: { o: P365Order; gap: number }[] = [];
  for (const o of near) {
    const full = await call<P365Order>(env, `orders/${o.id}.json`);
    if (!full || (!isBillOf(full, facebookName) && !isEmptyAdminBill(full)) || (await taken(full.no))) continue;
    if (isBillOf(full, facebookName)) return { bill: full };
    empty.push({ o: full, gap: Math.abs(gap(o)) });
  }
  // A second bill is worse than a question: only one clear short name is taken, anything else opened with the note is asked about.
  const short = empty.filter((x) => x.gap <= SHORT_MS && isShortBillOf(x.o, facebookName));
  if (short.length === 1) return { bill: short[0].o };
  const doubt = short.length ? short : empty.filter((x) => x.gap <= NEAR_MS);
  if (doubt.length) return { ask: `มีบิลเปล่าของเพจสองที่เปิดพร้อมสรุปนี้ ${doubt.map((x) => `#${x.o.no} "${x.o.customer_name}"`).join(', ')} ไม่แน่ใจว่าเป็นของลูกค้าคนนี้ (${facebookName}) — ระบบไม่เปิดบิลซ้ำ ช่วยใส่ในใบที่ถูก` };
  return {};
}

/** Opens an empty draft named "P2-<Facebook name>"; null when Page365 gave no bill back. */
export async function openOffline(env: P365Env, facebookName: string): Promise<P365Order | null> {
  const r = await call<any>(env, 'orders/offline.json', { method: 'POST', body: { customer: { name: p2Name(facebookName) } } });
  const id = r?.id ?? r?.order?.id;
  return id ? call<P365Order>(env, `orders/${id}.json`) : null;
}
