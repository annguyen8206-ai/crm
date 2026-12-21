import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { registerCommerceRoutes } from '../server/routes/commerce';
import { registerOrderExtraRoutes } from '../server/routes/order-extras';
import { dbStore } from '../server/store';
import {
  parseNumber, findDate, findPoNumber, parsePoText, matchProduct, quantityOf, parsePoPdf, pdfLines,
} from '../server/po-import';
import { commissionReport, rateFor, sanitizePolicy, DEFAULT_POLICY } from '../server/commission';
import type { CustomerRecord, OrderRecord, ProductRecord } from '../server/commerce-types';

// ------------------------------------------------------------------ fixtures

const product = (id: string, sku: string, name: string, extra: Partial<ProductRecord> = {}): ProductRecord =>
  ({ id, sku, name, category: 'Tinh dầu', unit: 'Chai', prices: { LE: 100_000 }, status: 'Đang bán', createdAt: '2026-01-01', ...extra });
const customer = (id: string, name: string, extra: Partial<CustomerRecord> = {}): CustomerRecord =>
  ({ id, code: `KH-${id}`, type: 'B2B', name, phone: '0900000000', branchId: 'ALL', status: 'Đang hoạt động', tags: [], priceTier: 'MT',
    totalOrders: 0, totalRevenue: 0, outstandingDebt: 0, createdAt: '2026-01-01', ...extra });

const PRODUCTS = [
  product('p1', 'TD-SA-10', 'Tinh dầu Sả chanh 10ml', { barcode: '8936000000011' }),
  product('p2', 'TD-BH-10', 'Tinh dầu Bạc hà 10ml'),
  product('p3', 'TD-OQ-50', 'Tinh dầu Oải hương 50ml'),
];
const CUSTOMERS = [
  customer('c1', 'Siêu thị Xanh Q1', { companyName: 'Công ty TNHH Bán lẻ Xanh', taxCode: '0312345678' }),
  customer('c2', 'Tạp hoá Minh'),
];

// ------------------------------------------------------------------ PO reader (pure)

describe('PO text helpers', () => {
  it('reads Vietnamese and English number formats', () => {
    expect(parseNumber('1.200.000')).toBe(1_200_000);
    expect(parseNumber('1,200,000')).toBe(1_200_000);
    expect(parseNumber('12')).toBe(12);
    expect(parseNumber('12,5')).toBe(12.5);
    expect(parseNumber('1.250,50')).toBe(1250.5);
  });

  it('finds dates in several layouts', () => {
    expect(findDate('Ngày đặt hàng: 05/03/2026')).toBe('2026-03-05');
    expect(findDate('Ngày 7 tháng 4 năm 2026')).toBe('2026-04-07');
    expect(findDate('Order date 2026-12-01')).toBe('2026-12-01');
    expect(findDate('no date here')).toBeUndefined();
  });

  it('finds the PO number after its label', () => {
    expect(findPoNumber(['ĐƠN ĐẶT HÀNG', 'Số PO: PO-2026/0153'])).toBe('PO-2026/0153');
    expect(findPoNumber(['Purchase Order No. 4500012345'])).toBe('4500012345');
    expect(findPoNumber(['Số đơn hàng : DH778'])).toBe('DH778');
  });

  it('takes quantity from q × price = amount, not the price', () => {
    expect(quantityOf('Tinh dầu Sả chanh 10ml  Chai  24  85.000  2.040.000')).toEqual({ quantity: 24, unitPrice: 85_000 });
    expect(quantityOf('Bạc hà  12 chai')).toEqual({ quantity: 12 });
  });

  it('matches products by barcode, SKU, name, and remembered alias', () => {
    expect(matchProduct({ name: '1 8936000000011 Sa chanh' }, PRODUCTS)?.productId).toBe('p1');
    expect(matchProduct({ code: 'td-bh-10', name: 'xyz' }, PRODUCTS)).toEqual({ productId: 'p2', matchedBy: 'sku' });
    expect(matchProduct({ name: 'TINH DAU OAI HUONG 50ML' }, PRODUCTS)?.productId).toBe('p3');
    expect(matchProduct({ name: 'Lavender oil 50' }, PRODUCTS)).toBeUndefined();
    const aliases = [{ customerId: 'c1', raw: 'Lavender oil 50 ml', productId: 'p3' }];
    expect(matchProduct({ name: 'Lavender oil 50 ml' }, PRODUCTS, aliases, 'c1')).toEqual({ productId: 'p3', matchedBy: 'alias' });
  });

  it('turns a text PO into a draft: customer, PO no, dates, lines, unmatched rows', () => {
    const lines = [
      'CÔNG TY TNHH BÁN LẺ XANH   MST: 0312345678',
      'ĐƠN ĐẶT HÀNG   Số PO: XANH-PO-0091',
      'Ngày đặt hàng: 10/12/2026   Ngày giao hàng: 15/12/2026',
      'STT  Mã hàng  Tên hàng  ĐVT  SL  Đơn giá  Thành tiền',
      '1  8936000000011  Tinh dầu Sả chanh 10ml  Chai  24  85.000  2.040.000',
      '2  TD-BH-10  Tinh dầu Bạc hà 10ml  Chai  12  85.000  1.020.000',
      '3  NEW-01  Nến thơm quế  Hộp  6  120.000  720.000',
      'Tổng cộng  3.780.000',
    ];
    const d = parsePoText(lines, { customers: CUSTOMERS, products: PRODUCTS });
    expect(d.customer.matchedId).toBe('c1');
    expect(d.poNumber).toBe('XANH-PO-0091');
    expect(d.poDate).toBe('2026-12-10');
    expect(d.expectedDeliveryDate).toBe('2026-12-15');
    expect(d.lines.filter(l => l.productId).map(l => [l.productId, l.quantity])).toEqual([['p1', 24], ['p2', 12]]);
    const un = d.lines.find(l => !l.productId)!;
    expect(un.quantity).toBe(6);
    expect(un.name).toContain('Nến thơm quế');
  });
});

/** Smallest valid PDF with one text line per entry (Helvetica, ASCII) — exercises the real PDF reader. */
function makePdf(lines: string[]): Uint8Array {
  const esc = (s: string) => s.replace(/[\\()]/g, m => `\\${m}`);
  const content = `BT /F1 10 Tf ${lines.map((l, i) => `1 0 0 1 40 ${800 - i * 16} Tm (${esc(l)}) Tj`).join(' ')} ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(out);
}

describe('PO PDF reader', () => {
  const pdf = makePdf([
    'Ban Le Xanh  MST: 0312345678',
    'PO No: XANH-PO-0092',
    'Order date: 11/12/2026',
    '1  8936000000011  Sa chanh 10ml  Chai  10  85.000  850.000',
    '2  TD-BH-10  Bac ha 10ml  Chai  5  85.000  425.000',
  ]);

  it('rebuilds table rows from the PDF text layer', async () => {
    const rows = await pdfLines(pdf);
    expect(rows[1]).toContain('XANH-PO-0092');
    expect(rows.some(r => r.includes('TD-BH-10') && r.includes('425.000'))).toBe(true);
  });

  it('parses a PDF PO end to end without AI and flags a PO already ordered', async () => {
    const prior = { id: 'o-old', code: 'DH-1', customerId: 'c1', poNumber: 'xanh-po-0092', status: 'Đã giao' } as OrderRecord;
    const d = await parsePoPdf(pdf, { customers: CUSTOMERS, products: PRODUCTS, orders: [prior] });
    expect(d.source).toBe('text');
    expect(d.customer.matchedId).toBe('c1');
    expect(d.poNumber).toBe('XANH-PO-0092');
    expect(d.poDate).toBe('2026-12-11');
    expect(d.lines.map(l => [l.productId, l.quantity])).toEqual([['p1', 10], ['p2', 5]]);
    expect(d.duplicateOf?.code).toBe('DH-1');
  });
});

// ------------------------------------------------------------------ commission (pure)

const order = (id: string, extra: Partial<OrderRecord>): OrderRecord => ({
  id, code: `DH-${id}`, customerId: 'c1', customerName: 'KH', customerPhone: '0900', customerType: 'B2B', branchId: 'ALL',
  channel: 'Sales thị trường', salesRep: 'An', priceTier: 'MT', items: [], subtotal: 0, discountAmount: 0, shippingFee: 0,
  total: 0, paidAmount: 0, paymentStatus: 'Chưa thanh toán', payments: [], status: 'Đã giao', createdAt: '2026-12-02T03:00:00Z', ...extra,
});

describe('commission', () => {
  const policy = { ...DEFAULT_POLICY }; // 2% / 3% from 10tr / 5% from 50tr, goods value

  it('picks the tier by value', () => {
    expect(rateFor(5_000_000, policy.tiers)).toBe(2);
    expect(rateFor(10_000_000, policy.tiers)).toBe(3);
    expect(rateFor(80_000_000, policy.tiers)).toBe(5);
  });

  it('earns only when 100% paid; shipping fee is not commissionable; cancelled earns nothing', () => {
    const orders = [
      order('a', { total: 12_030_000, shippingFee: 30_000, paidAmount: 12_030_000, paymentStatus: 'Đã thanh toán', paidInFullAt: '2026-12-05T02:00:00Z' }),
      order('b', { total: 20_000_000, paidAmount: 19_000_000, paymentStatus: 'Thanh toán một phần' }),
      order('c', { total: 60_000_000, paidAmount: 60_000_000, paymentStatus: 'Đã thanh toán', status: 'Đã huỷ', paidInFullAt: '2026-12-05T02:00:00Z' }),
    ];
    const r = commissionReport(orders, policy, [], '2026-12');
    const a = r.rows.find(x => x.orderId === 'a')!;
    expect(a).toMatchObject({ state: 'Đã ghi nhận', base: 12_000_000, rate: 3, amount: 360_000 });
    const b = r.rows.find(x => x.orderId === 'b')!;
    expect(b).toMatchObject({ state: 'Chờ thanh toán đủ', amount: 0, estimate: 600_000, paidPct: 95 });
    expect(r.rows.some(x => x.orderId === 'c')).toBe(false);
    expect(r.byRep[0]).toMatchObject({ salesRep: 'An', earned: 360_000, unpaid: 360_000, pendingEstimate: 600_000 });
    // earned in another month → not in this month's report
    expect(commissionReport(orders, policy, [], '2026-11').rows.filter(x => x.state !== 'Chờ thanh toán đủ')).toHaveLength(0);
  });

  it('month basis: the rep\'s monthly total sets one rate for all that month\'s orders', () => {
    const monthly = { ...policy, basis: 'month' as const };
    const orders = ['x', 'y', 'z'].map(id => order(id, { total: 4_000_000, paidAmount: 4_000_000, paymentStatus: 'Đã thanh toán', paidInFullAt: '2026-12-10T02:00:00Z' }));
    const r = commissionReport(orders, monthly, [], '2026-12'); // 12tr total → 3%
    expect(r.rows.every(x => x.rate === 3 && x.amount === 120_000)).toBe(true);
    expect(r.byRep[0].rate).toBe(3);
  });

  it('a payout freezes the amount even if the policy changes later', () => {
    const o = order('a', { total: 5_000_000, paidAmount: 5_000_000, paymentStatus: 'Đã thanh toán', paidInFullAt: '2026-12-05T02:00:00Z' });
    const payout = { id: 'p', salesRep: 'An', month: '2026-12', amount: 100_000, lines: [{ orderId: 'a', code: 'DH-a', base: 5_000_000, rate: 2, amount: 100_000 }], paidAt: '', by: '' };
    const r = commissionReport([o], { ...policy, tiers: [{ from: 0, rate: 10 }] }, [payout], '2026-12');
    expect(r.rows[0]).toMatchObject({ state: 'Đã chi', amount: 100_000, rate: 2 });
  });

  it('validates the policy', () => {
    expect(sanitizePolicy({ tiers: [] })).toHaveProperty('error');
    const p = sanitizePolicy({ basis: 'month', tiers: [{ from: 5_000_000, rate: 4 }] });
    expect(p).toMatchObject({ basis: 'month', tiers: [{ from: 0, rate: 0 }, { from: 5_000_000, rate: 4 }] });
  });
});

// ------------------------------------------------------------------ routes

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const role = decodeURIComponent(String(req.headers['x-test-role'] || 'admin'));
    const name = decodeURIComponent(String(req.headers['x-test-name'] || 'Admin'));
    req.authUser = { id: name, email: `${name}@x`, name, role, roleTitle: role, branchId: null } as any;
    next();
  });
  registerCommerceRoutes(app);
  registerOrderExtraRoutes(app);
  return app;
}
const app = makeApp();
const as = (role: string, name = role) => ({ 'x-test-role': encodeURIComponent(role), 'x-test-name': encodeURIComponent(name) });

async function seed() {
  const p = await request(app).post('/api/products').set(as('admin')).send({ sku: 'TD-SA-10', name: 'Tinh dầu Sả chanh 10ml', unit: 'Chai', stock: 10, prices: { LE: 100_000, MT: 80_000 } });
  const c = await request(app).post('/api/customers').set(as('admin')).send({ type: 'B2B', name: 'Siêu thị Xanh', phone: '0911222333', channel: 'Siêu thị/Chuỗi (MT)', assignedRep: 'An' });
  return { p: p.body.product, c: c.body.customer };
}

beforeEach(() => { dbStore.clearAll(); });

describe('PO orders, stock check, Zalo, commission routes', () => {
  it('stock-check reports a short PO line', async () => {
    const { p, c } = await seed();
    const r = await request(app).post('/api/orders/stock-check').set(as('admin')).send({ customerId: c.id, items: [{ productId: p.id, quantity: 15 }] });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ full: false, summary: 'Thiếu 1/1 mặt hàng' });
    expect(r.body.lines[0]).toMatchObject({ requested: 15, available: 10, short: 5 });
  });

  it('creates a short-delivered PO order, blocks a duplicate PO unless allowed, and remembers aliases', async () => {
    const { p, c } = await seed();
    const body = {
      customerId: c.id, poNumber: 'PO-77', poDate: '2026-12-10',
      items: [{ productId: p.id, quantity: 10, requestedQty: 15 }],
      poAliases: [{ raw: 'Sa chanh 10 ml', productId: p.id }],
    };
    const r = await request(app).post('/api/orders').set(as('admin')).send(body);
    expect(r.status).toBe(201);
    expect(r.body.order).toMatchObject({ poNumber: 'PO-77', poDate: '2026-12-10' });
    expect(r.body.order.items[0]).toMatchObject({ quantity: 10, requestedQty: 15 });
    expect((dbStore.collections.poAliases as any[])[0]).toMatchObject({ customerId: c.id, raw: 'Sa chanh 10 ml' });

    const dup = await request(app).post('/api/orders').set(as('admin')).send({ ...body, items: [{ productId: p.id, quantity: 0 + 1 }] });
    expect(dup.status).toBe(409);
    expect(dup.body.duplicateOf.code).toBe(r.body.order.code);
  });

  it('sends an order to a Zalo group (simulated without a bot) and logs it on the order', async () => {
    const { p, c } = await seed();
    const o = (await request(app).post('/api/orders').set(as('admin')).send({ customerId: c.id, items: [{ productId: p.id, quantity: 2 }] })).body.order;
    const save = await request(app).put('/api/zalo-recipients').set(as('Kế toán')).send({ items: [{ name: 'Nhóm Kho', kind: 'group', chatId: 'g-123' }] });
    expect(save.status).toBe(200);
    const denied = await request(app).put('/api/zalo-recipients').set(as('Nhân viên kinh doanh', 'An')).send({ items: [] });
    expect(denied.status).toBe(403);

    const info = await request(app).get(`/api/orders/${o.id}/zalo`).set(as('admin'));
    expect(info.body.text).toContain(o.code);
    expect(info.body.textNoPrices).not.toContain('Tổng cộng');
    expect(info.body.customer.oaFollower).toBe(false);

    const sent = await request(app).post(`/api/orders/${o.id}/zalo`).set(as('admin')).send({ recipientId: save.body.recipients[0].id });
    expect(sent.status).toBe(200);
    expect(sent.body.mode).toBe('simulated');
    expect(sent.body.order.zaloSends[0]).toMatchObject({ target: 'Nhóm Kho', ok: true });

    const toCustomer = await request(app).post(`/api/orders/${o.id}/zalo`).set(as('admin')).send({ to: 'customer' });
    expect(toCustomer.status).toBe(400); // not an OA follower → copy & paste instead
  });

  it('commission: earned only after full payment; reps see only their own; accountant pays out', async () => {
    const { p, c } = await seed();
    const o = (await request(app).post('/api/orders').set(as('admin')).send({ customerId: c.id, items: [{ productId: p.id, quantity: 5 }] })).body.order;
    expect(o.salesRep).toBe('An');
    const month = new Date().toISOString().slice(0, 7);

    let r = await request(app).get(`/api/commission?month=${month}`).set(as('Nhân viên kinh doanh', 'An'));
    expect(r.body.scope).toBe('mine');
    expect(r.body.rows[0]).toMatchObject({ state: 'Chờ thanh toán đủ', amount: 0 });

    await request(app).post(`/api/orders/${o.id}/payments`).set(as('admin')).send({ amount: o.total / 2, method: 'Tiền mặt' });
    r = await request(app).get(`/api/commission?month=${month}`).set(as('Nhân viên kinh doanh', 'An'));
    expect(r.body.rows[0].state).toBe('Chờ thanh toán đủ');

    await request(app).post(`/api/orders/${o.id}/payments`).set(as('admin')).send({ amount: o.total / 2, method: 'Tiền mặt' });
    r = await request(app).get(`/api/commission?month=${month}`).set(as('Nhân viên kinh doanh', 'An'));
    expect(r.body.rows[0]).toMatchObject({ state: 'Đã ghi nhận', rate: 2, amount: Math.round(o.total * 0.02) });

    const other = await request(app).get(`/api/commission?month=${month}`).set(as('Nhân viên kinh doanh', 'Bình'));
    expect(other.body.rows).toHaveLength(0);

    expect((await request(app).put('/api/commission/policy').set(as('Kế toán')).send({ tiers: [{ from: 0, rate: 9 }] })).status).toBe(403);
    expect((await request(app).post('/api/commission/payouts').set(as('Nhân viên kinh doanh', 'An')).send({ salesRep: 'An', month })).status).toBe(403);
    const pay = await request(app).post('/api/commission/payouts').set(as('Kế toán')).send({ salesRep: 'An', month });
    expect(pay.status).toBe(201);
    r = await request(app).get(`/api/commission?month=${month}`).set(as('admin'));
    expect(r.body.rows[0].state).toBe('Đã chi');
    expect((await request(app).post('/api/commission/payouts').set(as('Kế toán')).send({ salesRep: 'An', month })).status).toBe(400);
  });

  it('product documents: warehouse / catalogue roles manage, everyone can read', async () => {
    const { p } = await seed();
    const denied = await request(app).post('/api/product-documents').set(as('Nhân viên kinh doanh', 'An')).send({ productId: p.id, docType: 'Hồ sơ công bố' });
    expect(denied.status).toBe(403);
    const bad = await request(app).post('/api/product-documents').set(as('Thủ kho')).send({ productId: p.id, docType: 'Phiếu kiểm nghiệm', issuedDate: '2026-05-01', expiryDate: '2026-01-01' });
    expect(bad.status).toBe(400);
    const ok = await request(app).post('/api/product-documents').set(as('Thủ kho')).send({ productId: p.id, docType: 'Phiếu kiểm nghiệm', docNo: 'KN-01', lotNo: 'L01', issuedDate: '2026-05-01' });
    expect(ok.status).toBe(201);
    const list = await request(app).get(`/api/product-documents?productId=${p.id}`).set(as('Nhân viên kinh doanh', 'An'));
    expect(list.body.documents).toHaveLength(1);
    expect((await request(app).delete(`/api/product-documents/${ok.body.document.id}`).set(as('admin'))).status).toBe(200);
  });
});
