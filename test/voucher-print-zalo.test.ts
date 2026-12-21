// Printed warehouse forms (01-VT / 02-VT / 05-VT) and Zalo Bot chat discovery.
import { describe, it, expect, afterEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { renderVoucherHtml } from '../src/fmcg/printVoucher';
import type { VoucherPrintData } from '../src/fmcg/api';
import { fetchZaloBotChats } from '../server/integrations/zalo-notify';
import { registerOrderExtraRoutes } from '../server/routes/order-extras';
import { dbStore } from '../server/store';

const base = (voucher: Partial<VoucherPrintData['voucher']>): VoucherPrintData => ({
  seller: { name: 'Công ty <Pure>', address: 'HCM', taxCode: '0312' } as any,
  from: { id: 'MAIN', code: 'KHO', name: 'Kho chính' },
  units: { p1: 'Chai' },
  voucher: { id: 'v1', code: 'X-01', kind: 'in', reason: 'Nhập mua', createdAt: '2026-12-21T02:00:00Z', createdBy: 'Thủ kho A', lines: [], ...voucher } as any,
});
const line = { productId: 'p1', sku: 'LAV10', name: 'Oải hương', lotId: 'l1', lotNo: 'L1', expiryDate: '2027-06-30', cost: 60_000 };

describe('printed vouchers', () => {
  it('receipt 01-VT: document, deliverer, qty per document vs received, QC and location', () => {
    const h = renderVoucherHtml(base({ kind: 'in', partner: 'Nhà máy', deliverer: 'Anh Bình', docRef: 'HĐ 99', qcBy: 'QA Lan', lines: [{ ...line, qty: 100, docQty: 110, qcStatus: 'Chờ kiểm', location: 'A-01' }] }));
    expect(h).toContain('Mẫu số <b>01-VT</b>');
    expect(h).toContain('PHIẾU NHẬP KHO');
    expect(h).toMatch(/110<\/td><td class="r">100<\/td>/);
    expect(h).toContain('Chờ kiểm · A-01');
    expect(h).toContain('Anh Bình');
    expect(h).toContain('6.000.000');                 // 100 × 60.000
    expect(h).toContain('Công ty &lt;Pure&gt;');       // escaped
  });

  it('issue 02-VT: write-off asks the destruction board to sign', () => {
    const h = renderVoucherHtml(base({ kind: 'out', reason: 'Xuất huỷ', receiver: 'Chị Mai', docRef: 'QĐ-H-1', lines: [{ ...line, qty: 5 }] }));
    expect(h).toContain('Mẫu số <b>02-VT</b>');
    expect(h).toContain('Hội đồng huỷ');
    expect(h).toContain('Chị Mai');
  });

  it('count 05-VT: book vs counted, surplus / shortage columns and cause', () => {
    const h = renderVoucherHtml(base({ kind: 'count', counters: 'Thủ kho, Kế toán', lines: [
      { ...line, qty: -3, systemQty: 10, actualQty: 7, reason: 'Hư hỏng' },
      { ...line, lotNo: 'L2', qty: 0, systemQty: 5, actualQty: 5 },
    ] }));
    expect(h).toContain('BIÊN BẢN KIỂM KÊ');
    expect(h).toContain('Hư hỏng');
    expect(h).toContain('Thủ kho, Kế toán');
    expect(h).toMatch(/>10<\/td><td class="r">7<\/td><td class="r"><\/td><td class="r">3<\/td>/);
  });
});

describe('Zalo Bot chat discovery', () => {
  afterEach(() => { vi.unstubAllGlobals(); delete process.env.ZALO_BOT_TOKEN; });

  it('needs a token', async () => {
    expect(await fetchZaloBotChats()).toMatchObject({ ok: false });
  });

  it('lists groups and people from getUpdates (single update or list), and the route remembers them', async () => {
    process.env.ZALO_BOT_TOKEN = '1:abc';
    const calls: string[] = [];
    let reply: any = { ok: true, result: { message: { chat: { id: 'g1', chat_type: 'GROUP' }, from: { display_name: 'Lan' }, text: 'test bot', date: 1797820000 } } };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => { calls.push(url); return new Response(JSON.stringify(reply)); }));
    const r = await fetchZaloBotChats();
    expect(calls[0]).toMatch(/\/bot1:abc\/getUpdates$/);
    expect(r).toEqual({ ok: true, chats: [expect.objectContaining({ chatId: 'g1', kind: 'group', title: 'Nhóm Zalo', lastText: 'test bot' })] });

    dbStore.clearAll();
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.authUser = { id: 'u', name: 'Admin', role: 'admin', roleTitle: 'admin', branchId: null } as any; next(); });
    registerOrderExtraRoutes(app);
    expect((await request(app).post('/api/zalo-recipients/discover')).body.chats.map((c: any) => c.chatId)).toEqual(['g1']);
    reply = { ok: true, result: [{ message: { chat: { id: 'u9', chat_type: 'PRIVATE' }, from: { display_name: 'Anh Bình' }, text: 'hi' } }] };
    const second = await request(app).post('/api/zalo-recipients/discover');
    expect(second.body.chats.map((c: any) => [c.chatId, c.kind, c.title])).toEqual([['u9', 'person', 'Anh Bình'], ['g1', 'group', 'Nhóm Zalo']]);
    expect(second.body.fresh).toBe(1);
  });

  it('reports the API error (e.g. webhook already set)', async () => {
    process.env.ZALO_BOT_TOKEN = '1:abc';
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: false, description: 'Webhook is set' }), { status: 409 })));
    expect(await fetchZaloBotChats()).toEqual({ ok: false, error: 'Webhook is set' });
  });
});
