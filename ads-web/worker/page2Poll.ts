// Page two's chats read from the page itself (Benz 2026-12-29: "เข้าไปอ่านเพจสองจากเพจ"). Meta said page two was subscribed
// like the main page, but a message of 29 Dec 16:17 never reached the webhook, so the system goes and reads: at most every
// 2 minutes, on the main page's deliveries and the crons. New messages take the same path as a webhook delivery; one that
// comes both ways is handled once (same message id: chat_messages, order_notes, claimNote, note_purchases).
// What this can't tell is which ad a customer came from (only the webhook carries it).

import { autoFillNote, recordMisses, sendNoteSale } from './autoFill.ts';
import { extractChats, saveChats } from './chatLog.ts';
import { saveNotes } from './orderNotes.ts';
import { markSecond, page2Id } from './page2.ts';
import { serviceAlerts } from './serviceAlert.ts';
import { extractNoteMisses, extractOrderNotes, nameHashes, pageOf, type WebhookEnv } from './webhook.ts';

const EVERY_MS = 2 * 60_000;
/** Read again this far behind the last good read: Meta lists a message a little after it was sent. */
const OVERLAP_MS = 10 * 60_000;
/** The first read, and the furthest back after a break. */
const MAX_BACK_MS = 24 * 3_600_000;
const MAX_PAGES = 5;

type Entry = { id: string; messaging: any[] };

/** The page's conversations as webhook entries: messages at or after `from` (ISO), oldest first. */
export function toEntry(conversations: any[], pageId: string, from: string): Entry {
  const messaging: any[] = [];
  for (const c of conversations) {
    const psid = (c.participants?.data ?? []).map((p: any) => String(p.id)).find((id: string) => id !== pageId);
    if (!psid) continue;
    for (const m of c.messages?.data ?? []) {
      const t = Date.parse(m.created_time);
      if (!m.id || !(t >= Date.parse(from))) continue;
      const own = String(m.from?.id) === pageId;
      messaging.push({
        sender: { id: own ? pageId : psid }, recipient: { id: own ? psid : pageId }, timestamp: t,
        message: {
          mid: m.id, text: m.message || undefined, ...(own ? { is_echo: true } : {}),
          attachments: (m.attachments?.data ?? []).map((a: any) => ({ type: String(a.mime_type ?? 'file').split('/')[0] })),
        },
      });
    }
  }
  return { id: pageId, messaging: messaging.sort((a, b) => a.timestamp - b.timestamp) };
}

/** Every conversation touched since `from`, newest first. Throws when Meta refuses, so the cursor stays where it was. */
async function readSince(page: { id: string; token: string }, version: string, from: string): Promise<any[]> {
  const q = new URLSearchParams({ platform: 'messenger', limit: '25', fields: 'updated_time,participants,messages.limit(30){id,message,from,created_time,attachments{mime_type}}', access_token: page.token });
  let url: string | undefined = `https://graph.facebook.com/${version}/${page.id}/conversations?${q}`;
  const out: any[] = [];
  for (let i = 0; url && i < MAX_PAGES; i++) {
    const res: Response = await fetch(url);
    const body: any = await res.json().catch(() => ({}));
    if (!res.ok || body.error) throw new Error(`อ่านแชทเพจสองไม่ได้: ${body?.error?.message ?? res.status}`);
    const rows: any[] = body.data ?? [];
    const live = rows.filter((c) => Date.parse(c.updated_time) >= Date.parse(from));
    out.push(...live);
    url = rows.length && live.length === rows.length ? body.paging?.next : undefined;
  }
  return out;
}

/** One read, or null when the last was under 2 minutes ago (or another delivery is on it). */
export async function pollSecond(env: WebhookEnv, now = new Date()): Promise<{ messages: number; notes: number } | null> {
  const id = page2Id(env as any);
  if (!id || !env.META_ACCESS_TOKEN) return null;
  // Taken in one statement: of several deliveries at once only one reads.
  const turn = await env.DB.prepare(`INSERT INTO meta_capi (key, value) VALUES ('page2_poll_at', ?1)
    ON CONFLICT(key) DO UPDATE SET value = ?1 WHERE value <= ?2`).bind(now.toISOString(), new Date(now.getTime() - EVERY_MS).toISOString()).run();
  if (!turn.meta.changes) return null;
  const page = await pageOf(env, id);
  if (!page) return null;
  const last = await env.DB.prepare("SELECT value FROM meta_capi WHERE key = 'page2_read_to'").first<{ value: string }>();
  const from = new Date(Math.max(now.getTime() - MAX_BACK_MS, last ? Date.parse(last.value) - OVERLAP_MS : 0)).toISOString();
  const all = toEntry(await readSince(page, env.META_API_VERSION ?? 'v21.0', from), id, from);

  const mids = JSON.stringify(all.messaging.map((e) => e.message.mid));
  const { results } = await env.DB.prepare('SELECT mid FROM chat_messages WHERE mid IN (SELECT value FROM json_each(?))').bind(mids).all<{ mid: string }>();
  const known = new Set(results.map((r) => r.mid));
  const entry = { id, messaging: all.messaging.filter((e) => !known.has(e.message.mid)) };
  const notes = extractOrderNotes([entry]);
  if (entry.messaging.length) {
    // Whose customers they are first, as in the webhook: unmarked they would be treated as the main page's.
    await markSecond(env.DB, [...new Set(entry.messaging.map((e) => (e.message.is_echo ? e.recipient.id : e.sender.id)))], now);
    if (notes.length) {
      const hashes = await nameHashes(env, [...new Set(notes.map((n) => n.psid))]).catch(() => new Map<string, string>());
      for (const n of notes) n.name_hash = hashes.get(n.psid) ?? null;
      await saveNotes(env.DB, notes);
    }
    const chats = extractChats([entry]);
    await saveChats(env.DB, chats);
    // Complaints of the last hour only: the first read goes a day back and those were answered already.
    const fresh = chats.filter((c) => !c.from_page && Date.parse(c.at) > now.getTime() - 3_600_000);
    if (fresh.length) await serviceAlerts(env as any, fresh).catch((err) => console.error('page two service', err));
    const misses = extractNoteMisses([entry]).filter((m) => Date.parse(m.at) > now.getTime() - 3_600_000);
    if (misses.length) await recordMisses(env as any, misses).catch((err) => console.error('page two miss', err));
  }
  await env.DB.prepare("INSERT OR REPLACE INTO meta_capi (key, value) VALUES ('page2_read_to', ?)").bind(now.toISOString()).run();
  for (const n of notes) await sendNoteSale(env as any, n).catch((err) => console.error('page two purchase', err));
  // One bill here, the newest; the sweep (every 5 minutes) takes the others, oldest first.
  if (notes.length) await autoFillNote(env as any, notes[notes.length - 1], { claim: true });
  return { messages: entry.messaging.length, notes: notes.length };
}
