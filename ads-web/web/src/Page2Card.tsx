// Settings card for page two (Stm Shop) working by itself: worker/page2.ts. Six switches, each off / dry / on.

import { useEffect, useState } from 'react';
import { baht, num, when } from './fmt.ts';
import { RunResult } from './History.tsx';
import { useUi } from './ui.tsx';

type Mode = 'off' | 'dry' | 'on';
type Part = 'rules' | 'fill' | 'purchases' | 'grow' | 'send' | 'ready';
interface Config { rules: Mode; fill: Mode; purchases: Mode; grow: Mode; send: Mode; ready: Mode; dataset_id: string; max_total: number }
interface Dry { kind: 'fill' | 'purchase' | 'message'; at: string; ok: number; value: number | null; detail: string | null; text: string | null }
interface Status {
  config: Config; connected: boolean | null; week: { chats: number; from_ads: number; notes: number }; last_chat_at: string | null;
  dry: Dry[]; run: { run_at: string; dry_run: number; summary: string; report: any } | null;
  grow: { at: string; live: boolean; lines: string[] } | null;
}

const PARTS: [Part, string, string, string][] = [
  ['rules', 'กฎแอด', 'กฎกลุ่มชุดเดียวกับเพจหลัก หลังรอบ 08:00 และ 20:00', 'ระบบจะเพิ่ม/ลดงบและหยุดแอดจริงในบัญชี PKjeans2'],
  ['fill', 'เติมบิล', 'แอดมินพิมพ์สรุปในแชทเพจสอง ระบบเปิดบิล "P2-ชื่อเฟซบุ๊ก" ใน Page365 แล้วใส่สินค้าและที่อยู่', 'ระบบจะเปิดบิลจริงใน Page365 จากสรุปที่พิมพ์หลังจากนี้ · แอดมินต้องเลิกเปิดบิลเพจสองเอง ไม่งั้นอาจได้บิลซ้ำ · บิลจะค้างเป็นร่าง ระบบไม่ส่งบิลให้ลูกค้าเพจสอง'],
  ['purchases', 'ส่งยอดซื้อให้ Meta', 'ส่งยอดตอนแอดมินพิมพ์สรุป แทนการติ๊กยอดในกล่องแชท', 'แอดมินต้องเลิกติ๊กยอดในกล่องแชทเพจสองก่อน ไม่งั้น Meta นับซ้ำ และยอดที่ส่งแล้วลบไม่ได้'],
  ['grow', 'โตเอง', 'คัดลอกแอดชนะ · ขยายเพดานงบทุกวันจันทร์ · เปิดแอดทดสอบจากโพสต์เพจหลักที่คนกดผ่านและขายได้แล้ว (ต้องเปิดกฎแอดด้วย)', 'ระบบจะเปิดแอดใหม่และใช้เงินจริงในบัญชี PKjeans2 ไม่เกินเพดานงบรวมเพจสอง · เพดานขยายเองได้ถึง 5,000 บาท/วัน'],
  ['ready', 'ย้ายบิลไปเตรียมส่ง', 'บิล P2 ที่เติมครบไม่มีข้อสงสัย รอ 30 นาทีแล้วย้ายจากร่างไปเตรียมส่งใน Page365', 'บิล P2 จะออกจากร่างไปอยู่ "เตรียมส่ง" เอง แอดมินมีเวลาแก้ 30 นาทีหลังพิมพ์สรุป'],
  ['send', 'ส่งสรุปบิลให้ลูกค้า', 'ส่งรายการ ยอด และที่อยู่เข้าแชทเพจสอง หลังเติมบิล 30 นาที', 'ลูกค้าเพจสองจะได้รับข้อความจริง · ตอนนี้ Meta ยังไม่ให้แอปส่งหาลูกค้าทั่วไป จนกว่าสิทธิ์ pages_messaging จะผ่าน App Review ระหว่างนี้ถ้าเปิด ทุกบิลจะถูกแจ้งให้คนส่งเอง'],
];
const MODES: [Mode, string][] = [['off', 'ปิด'], ['dry', 'ทดลอง'], ['on', 'ทำจริง']];

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? r.statusText);
  return j as T;
}

export function Page2Card() {
  const { toast, confirm } = useUi();
  const [st, setSt] = useState<Status | null>(null);
  const [form, setForm] = useState({ dataset_id: '', max_total: '' });
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const load = () => call<Status>('GET', '/api/page2').then((r) => { setSt(r); setForm({ dataset_id: r.config.dataset_id, max_total: String(r.config.max_total) }); }).catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);

  async function act(key: string, f: () => Promise<unknown>, done: string) {
    setBusy(key);
    try { await f(); toast(done, 'ok'); await load(); } catch (e: any) { toast(e.message, 'bad'); } finally { setBusy(''); }
  }
  async function mode(part: Part, label: string, live: string, m: Mode) {
    if (m === 'on' && !(await confirm({ title: `เปิด "${label}" ของเพจสองให้ทำจริง?`, body: <p>{live}</p>, confirmLabel: 'เปิดทำจริง' }))) return;
    await act(part, () => call('PUT', '/api/page2', { [part]: m }), `${label}: ${MODES.find(([k]) => k === m)![1]}`);
  }

  const dirty = st && (form.dataset_id !== st.config.dataset_id || form.max_total !== String(st.config.max_total));
  const list = (kind: Dry['kind'], title: string) => {
    const rows = st!.dry.filter((d) => d.kind === kind);
    if (!rows.length) return null;
    const ok = rows.filter((d) => d.ok).length;
    return (
      <details>
        <summary>{title}: ผ่าน {num(ok)} จาก {num(rows.length)} สรุปล่าสุด</summary>
        <ul className="small">{rows.map((d, i) => (
          <li key={i} className={d.ok ? '' : 'warn'}>{when(d.at)} · {d.value ? baht(d.value) : '–'} · {d.ok ? 'ผ่าน' : 'ติด'}{d.detail && (kind === 'message' && d.ok ? <div style={{ whiteSpace: 'pre-line' }}>{d.detail}</div> : <> · {d.detail}</>)}{d.text && <div className="muted">“{d.text.slice(0, 160)}”</div>}</li>
        ))}</ul>
      </details>
    );
  };

  return (
    <section className="card">
      <h2>เพจสอง (Stm Shop) ทำงานเอง</h2>
      <p className="muted small">"ทดลอง" = ระบบคิดให้ดูอย่างเดียว ไม่แตะแอด บิล หรือ Meta</p>
      {error ? <p className="error">{error}</p> : !st ? <div className="skeleton" style={{ height: 60 }} /> : (
        <>
          <p className="small">
            แชทเพจสอง: {st.connected === null ? <span className="muted">เช็กการเชื่อมต่อไม่ได้</span> : st.connected ? <span className="good">เชื่อมแล้ว</span> : <span className="warn">ยังไม่เชื่อม</span>}
            {' '}· 7 วัน {num(st.week.chats)} แชท · มาจากแอด {num(st.week.from_ads)} · สรุปออเดอร์ {num(st.week.notes)}{st.last_chat_at && <> · ล่าสุด {when(st.last_chat_at)}</>}
            {st.connected === false && <> <button className="ghost small" disabled={!!busy} onClick={() => act('connect', () => call('POST', '/api/page2/connect'), 'เชื่อมแชทเพจสองแล้ว')}>เชื่อมแชท</button></>}
          </p>
          {PARTS.map(([part, label, note, live]) => (
            <div key={part} className="row gap" style={{ justifyContent: 'space-between', flexWrap: 'wrap', margin: '10px 0' }}>
              <span><b>{label}</b><br /><span className="small muted">{note}</span></span>
              <div className="segmented" role="group" aria-label={label}>
                {MODES.map(([m, l]) => <button key={m} disabled={!!busy} className={st.config[part] === m ? 'on' : ''} onClick={() => st.config[part] !== m && mode(part, label, live, m)}>{l}</button>)}
              </div>
            </div>
          ))}
          <div className="grid2">
            <label>เพดานงบรวมเพจสอง (฿/วัน)<input type="number" min={50} step={100} value={form.max_total} onChange={(e) => setForm({ ...form, max_total: e.target.value })} /></label>
            <label>Dataset ID ของเพจสอง<input inputMode="numeric" value={form.dataset_id} onChange={(e) => setForm({ ...form, dataset_id: e.target.value })} /></label>
          </div>
          <div className="row gap">
            {dirty && <button className="primary" disabled={!!busy} onClick={() => act('save', () => call('PUT', '/api/page2', { dataset_id: form.dataset_id, max_total: Number(form.max_total) }), 'บันทึกแล้ว')}>บันทึก</button>}
            <button className="ghost" disabled={!!busy} onClick={() => act('run', () => call('POST', '/api/page2/dry-run'), 'ลองรันกฎเพจสองแล้ว ยังไม่ได้แตะแอด')}>{busy === 'run' ? 'กำลังลอง…' : 'ลองรันกฎตอนนี้'}</button>
          </div>
          {st.run && <details open><summary>กฎแอดรอบล่าสุด {when(st.run.run_at)}{st.run.dry_run ? ' (ทดลอง)' : ''}: {st.run.summary}</summary><RunResult report={st.run.report} /></details>}
          {st.grow && <details open><summary>โตเอง รอบล่าสุด {when(st.grow.at)}{st.grow.live ? '' : ' (ทดลอง)'}</summary><ul className="small">{st.grow.lines.map((l, i) => <li key={i}>{l}</li>)}</ul></details>}
          {list('fill', 'เติมบิล (ทดลอง)')}
          {list('message', 'ข้อความที่จะส่งลูกค้า (ทดลอง)')}
          {list('purchase', 'ยอดซื้อที่จะส่ง Meta (ทดลอง)')}
        </>
      )}
    </section>
  );
}
