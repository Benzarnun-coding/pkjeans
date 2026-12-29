import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MetaClient } from '../../ads-engine/src/meta.ts';

// 2026-11-17: one "(Grok)" launch listed the account's ad sets twice for the verified advertiser; the second listing
// hit Meta's account call limit (subcode 2446079) after the campaign was made and left it empty.
const stub = (failFirstListing = false) => {
  const calls: string[] = [];
  let listings = 0;
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = new URL(String(input));
    const path = url.pathname.split('/').slice(2).join('/');
    calls.push(`${init?.method ?? 'GET'} ${path}`);
    const reply = (body: unknown, ok = true) => ({ ok, statusText: '', json: async () => body }) as Response;
    if (path === 'act_1/adsets' && !init?.method) {
      listings++;
      if (failFirstListing && listings === 1) return reply({ error: { message: 'User request limit reached' } }, false);
      return reply({ data: [{ id: 'new', created_time: '2026-11-10', regional_regulated_categories: ['THAILAND_UNIVERSAL'], regional_regulation_identities: { universal_payer: 'p', universal_beneficiary: 'b' } }] });
    }
    if (path === 'act_1/adsets') return reply({ id: 'made' });
    return reply({ targeting: {} }); // the template ad set: made before the Thai rule, names no advertiser
  }) as typeof fetch;
  return { calls, listings: () => listings, restore: () => { globalThis.fetch = real; } };
};

test('the check before a launch and the ad set built after it list the account ad sets once', async () => {
  const s = stub();
  try {
    const meta = new MetaClient('t', 'act_1');
    assert.equal(await meta.verifiedAdvertiser('tpl'), true);
    assert.equal(await meta.createAdsetFrom('tpl', 'camp', 'name', 200), 'made');
    assert.equal(s.listings(), 1);
  } finally { s.restore(); }
});

test('a listing Meta refused is not remembered: the next press asks again', async () => {
  const s = stub(true);
  try {
    const meta = new MetaClient('t', 'act_1');
    await assert.rejects(() => meta.verifiedAdvertiser('tpl'), /User request limit reached/);
    assert.equal(await meta.verifiedAdvertiser('tpl'), true);
    assert.equal(s.listings(), 2);
  } finally { s.restore(); }
});

test("a built ad set says whether Meta may go beyond the audience: the template's answer, off when it has none", async () => {
  const real = globalThis.fetch;
  try {
    for (const [auto, want] of [[{ advantage_audience: 1, individual_setting: { age: 1 } }, 1], [{ advantage_audience: 0 }, 0], [undefined, 0]] as const) {
      let sent = '';
      globalThis.fetch = (async (_u: any, init?: any) => {
        if (init?.method === 'POST') { sent = new URLSearchParams(String(init.body)).get('targeting') ?? ''; return { ok: true, json: async () => ({ id: 'made' }) } as Response; }
        return { ok: true, json: async () => ({ targeting: { age_min: 20, targeting_automation: auto, targeting_optimization: 'none' }, regional_regulated_categories: ['T'], regional_regulation_identities: { universal_payer: 'p' } }) } as Response;
      }) as typeof fetch;
      await new MetaClient('t', 'act_1').createAdsetFrom('tpl', 'c', 'n', 50);
      assert.deepEqual(JSON.parse(sent), { age_min: 20, targeting_automation: { advantage_audience: want } });
    }
  } finally { globalThis.fetch = real; }
});

test('a write Meta wants 30 seconds apart is sent again after the gap; any other refusal is not, and it gives up after 3', async () => {
  const real = globalThis.fetch, gap = MetaClient.spacingMs;
  MetaClient.spacingMs = 0;
  try {
    for (const [codes, sent, ok] of [[[4841018, 0], 2, true], [[1870227], 1, false], [[4841018, 4841018, 4841018, 0], 3, false]] as const) {
      let n = 0;
      globalThis.fetch = (async () => { const c = codes[n++]; return { ok: !c, statusText: '', json: async () => (c ? { error: { message: 'no', error_subcode: c } } : { success: true }) } as Response; }) as typeof fetch;
      const r = await new MetaClient('t', 'act_1').setStatus('c', 'ACTIVE').then(() => true, () => false);
      assert.deepEqual([n, r], [sent, ok]);
    }
  } finally { globalThis.fetch = real; MetaClient.spacingMs = gap; }
});
