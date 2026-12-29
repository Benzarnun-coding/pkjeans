// The overview's two-page parts (worker/pageSplit.ts): both pages side by side, and page two's campaigns.
// Page two's ads are switched, budgeted and put in a stage here; the rules run on them when page two's switch is on (worker/page2.ts).

import { stageLabel, useCampaignActions } from './actions.tsx';
import type { CampaignView, Guardrails, OverviewActual, PageTotals, PageTwo, ShopPage, Stage, TodayBills } from './api.ts';
import { BudgetField } from './CampaignDrawer.tsx';
import { baht, num } from './fmt.ts';
import { PAGE_LABEL, type PageView } from './pageView.ts';
import { StatusSwitch } from './ui.tsx';

interface MetaSum { spend: number; purchases: number; value: number }

/** Sales, ads and profit of each page. Real Page365 days when there are any; otherwise (today) today's bills so far (else Meta's own count), without profit. */
export function PagesCompare({ actual, main, second, bills, loading, onPick }: { bills: TodayBills['pages'] | null; actual: OverviewActual | null; main: MetaSum; second: MetaSum | null; loading: boolean; onPick: (v: PageView) => void }) {
  const by = actual?.by_page ?? null;
  if (actual && !by) return null;
  const real = (page: ShopPage | 'all', t: PageTotals) => {
    const noAds = page === 'unknown', unread = t.ads_second === null;
    return { page, revenue: baht(t.revenue), orders: num(t.orders), ads: noAds ? '–' : unread && page === 'second' ? 'อ่านไม่ได้' : baht(t.ads), cost: baht(t.cost + t.fees), net: t.net, unread, roas: !noAds && !unread && t.ads ? num(t.revenue / t.ads, 2) : '–' };
  };
  const tagged = (page: ShopPage | 'all', t: MetaSum | null) => ({
    page, revenue: t ? baht(t.value) : '–', orders: t ? num(t.purchases) : '–', ads: t ? baht(t.spend) : loading ? '…' : 'อ่านไม่ได้', cost: '–', net: null, unread: false, roas: t?.spend ? num(t.value / t.spend, 2) : '–',
  });
  const rows = by
    ? [real('main', by.main), real('second', by.second), ...(by.unknown.orders ? [real('unknown', by.unknown)] : []), real('all', actual!)]
    : [tagged('main', main), tagged('second', second), tagged('all', second && { spend: main.spend + second.spend, purchases: main.purchases + second.purchases, value: main.value + second.value })];
  // Today: orders and sales from the bills so far, ads from Meta.
  const today = !by && bills ? rows.map((r) => {
    const b = r.page === 'all' ? { orders: bills.main.orders + bills.second.orders + bills.unknown.orders, revenue: bills.main.revenue + bills.second.revenue + bills.unknown.revenue } : bills[r.page];
    const spend = r.page === 'main' ? main.spend : second && (r.page === 'second' ? second.spend : main.spend + second.spend);
    return { ...r, orders: num(b.orders), revenue: baht(b.revenue), roas: spend ? num(b.revenue / spend, 2) : '–' };
  }) : null;
  return (
    <section className="card table-card">
      <div className="table-card-head">
        <div>
          <h2>เทียบสองเพจ</h2>
          <p className="muted small">{by
            ? `ยอดและทุนจากบิล Page365${actual!.covered < actual!.dates ? ` (${actual!.covered}/${actual!.dates} วันที่มีบิล)` : ''} · ค่าแอดจาก Meta ของแต่ละบัญชี`
            : today ? `ยอดและออเดอร์จากบิล Page365 ถึงตอนนี้${bills!.unknown.orders ? ` (รวมมี ${num(bills!.unknown.orders)} บิลไม่ทราบเพจ)` : ''} · ค่าแอดจาก Meta · กำไรมาพรุ่งนี้เช้า`
            : 'ยังไม่มีบิล Page365 ของช่วงนี้ ยอดเป็นตามที่ Meta นับ จึงยังไม่มีกำไร'}</p>
        </div>
      </div>
      <div className="table-wrap">
        <table className="data-table">
          <thead><tr><th>เพจ</th><th className="num">ยอดขาย</th><th className="num">ออเดอร์</th><th className="num">ค่าแอด</th><th className="num">ทุน+ค่าใช้จ่าย</th><th className="num">กำไรสุทธิ</th><th className="num">ROAS</th></tr></thead>
          <tbody>
            {(today ?? rows).map((r) => (
              <tr key={r.page}>
                <td>{r.page === 'all' ? <b>รวม</b> : r.page === 'unknown' ? <a href="/catalog/sales#page-bills">{PAGE_LABEL.unknown}</a>
                  : <button className="ghost small" onClick={() => onPick(r.page as PageView)}>{PAGE_LABEL[r.page]} ›</button>}</td>
                <td className="num">{r.revenue}</td>
                <td className="num">{r.orders}</td>
                <td className="num">{r.ads}</td>
                <td className="num">{r.cost}</td>
                <td className="num strong">{r.net === null ? '–' : <span className={r.net < 0 ? 'bad' : 'good'}>{baht(r.net)}</span>}{r.unread && <div className="muted small">ยังไม่หักแอดเพจสอง</div>}</td>
                <td className="num">{r.roas}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const RULES_NOW = { off: 'กฎอัตโนมัติปิดอยู่', dry: 'กฎอัตโนมัติแค่ลองคิด ยังไม่แตะแอด', on: 'กฎอัตโนมัติทำงาน 08:00 และ 20:00' };

export function PageTwoCampaigns({ two, stages, guardrails, canEdit, onDone }: { two: PageTwo; stages: Stage[]; guardrails: Guardrails; canEdit: boolean; onDone: () => void }) {
  const actions = useCampaignActions({ stages, guardrails, readOnly: false, onDone });
  const rows = two.campaigns ?? [];
  const on = rows.filter((c) => c.active);
  return (
    <section className="card table-card">
      <div className="table-card-head">
        <div>
          <h2>แคมเปญเพจสอง {two.status_error ? `${num(rows.length)} ตัว` : `เปิดอยู่ ${num(on.length)} ตัว`}</h2>
          <p className="muted small">ค่าแอดและยอดตามที่ Meta นับในบัญชี PKjeans2 · {RULES_NOW[two.rules ?? 'dry']} <a href="#settings">ตั้งค่า</a></p>
          {two.status_error && <p className="error">อ่านสถานะเปิด/ปิดและงบไม่ได้ ({two.status_error})</p>}
        </div>
      </div>
      {rows.length === 0 ? <p className="muted small" style={{ padding: '0 18px 12px' }}>ไม่มีแคมเปญที่เปิดอยู่หรือใช้เงินในช่วงนี้</p> : (
        <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th>แคมเปญ</th><th>สถานะ</th><th>กลุ่ม</th><th className="num">งบ/วัน</th><th className="num">ใช้จ่าย</th><th className="num">ออเดอร์ (Meta)</th><th className="num">ยอดขาย (Meta)</th><th className="num">ค่าแอด/ออเดอร์</th><th className="num">ROAS</th></tr></thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id}>
                  <td>{c.name}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{c.active === null ? '–' : <>
                    <StatusSwitch name={c.name} status={c.active ? 'ACTIVE' : 'PAUSED'} disabled={!canEdit} onToggle={(st) => actions.setStatus(c.id, c.name, st)} /> {c.active ? 'เปิดอยู่' : 'หยุดอยู่'}</>}</td>
                  <td>{canEdit ? (
                    <select value={c.stage_id ?? ''} aria-label={`กลุ่ม ${c.name}`} onChange={(e) => actions.moveStage([{ id: c.id, name: c.name, stage_id: c.stage_id ?? null } as CampaignView], e.target.value || null)}>
                      <option value="">ยังไม่จัด</option>
                      {stages.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                    </select>
                  ) : stageLabel(stages, c.stage_id ?? null)}</td>
                  <td className="num">{!c.daily_budget ? '–' : canEdit && c.own_budget ? <BudgetField id={c.id} name={c.name} value={c.daily_budget} disabled={false} onSave={actions.setBudget} />
                    : <>{baht(c.daily_budget)}{c.own_budget === false && <div className="muted small">งบที่ชุดโฆษณา</div>}</>}</td>
                  <td className="num">{baht(c.spend)}</td>
                  <td className="num">{num(c.purchases)}</td>
                  <td className="num">{baht(c.purchase_value)}</td>
                  <td className="num">{c.purchases ? baht(c.spend / c.purchases) : '–'}</td>
                  <td className="num">{c.spend ? num(c.purchase_value / c.spend, 2) : '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
