// Finished-goods issue (phiếu xuất kho kiêm lệnh xuất kho, form QR04.003D): factory → office warehouse and / or
// delivered out on one note, packing spec from the product (PURE GLOBAL QMS), printed carton counts.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { registerCommerceRoutes } from '../server/routes/commerce';
import { registerInventoryRoutes } from '../server/routes/inventory';
import { dbStore } from '../server/store';
import { localDay, nextFgCode } from '../server/inventory';
import { renderVoucherHtml, cartonNote, packSpec } from '../src/fmcg/printVoucher';

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const role = decodeURIComponent(String(req.headers['x-test-role'] || 'admin'));
  req.authUser = { id: 'u', email: 'u@x', name: 'Đặng Thị Khánh', role, roleTitle: role, branchId: null } as any;
  next();
});
registerCommerceRoutes(app);
registerInventoryRoutes(app);

const plus = (days: number) => localDay(new Date(Date.now() + days * 86_400_000));
let oil: any, tram: any, nm: any, vp: any;

beforeEach(async () => {
  dbStore.clearAll();
  delete process.env.FG_CODE_START;
  nm = (await request(app).post('/api/inventory/warehouses').send({ code: 'NM', name: 'Nhà máy' })).body.warehouse;
  vp = (await request(app).post('/api/inventory/warehouses').send({ code: 'VP', name: 'Kho văn phòng' })).body.warehouse;
  oil = (await request(app).post('/api/inventory/products').send({ sku: 'DN10', name: 'Dầu nóng THẢO DƯỢC 10ml', unit: 'Chai', packSize: 72 })).body.product;
  tram = (await request(app).post('/api/inventory/products').send({ sku: 'DRT20', name: 'Dầu tràm Dr Tràm 20ml', unit: 'Chai' })).body.product;
  await request(app).post('/api/inventory/receipts').send({ reason: 'Nhập khác', partner: 'Sản xuất', warehouseId: nm.id, lines: [
    { productId: oil.id, lotNo: '0170-1225/DN/PUR', expiryDate: plus(700), qty: 500 },
    { productId: tram.id, lotNo: '0124/Drt/PUR', expiryDate: plus(700), qty: 100 },
  ] });
});
afterEach(() => { delete process.env.FG_CODE_START; });

const lotOf = (sku: string, wh = nm.id) => dbStore.lots.find(l => l.sku === sku && (l.warehouseId || 'MAIN') === wh)!;
const fg = (body: object, role = 'admin') => request(app).post('/api/inventory/fg-issues').set('x-test-role', encodeURIComponent(role)).send(body);

describe('finished-goods issue (PXK)', () => {
  it('sends lines up to the office warehouse, keeps lot identity and copies the packing spec', async () => {
    const r = await fg({ receiver: 'Tính tài xế', issueReason: 'Xuất hàng lên kho', vehicle: '70C-123.45', lines: [
      { lotId: lotOf('DN10').id, qty: 288, toWarehouseId: vp.id },
      { lotId: lotOf('DRT20').id, qty: 30, toWarehouseId: vp.id, note: 'GỬI LÊN KHO' },
    ] });
    expect(r.status).toBe(201);
    const v = r.body.voucher;
    expect(v.code).toBe('PXK000001');
    expect(v.kind).toBe('fg');
    expect(v.reason).toBe('Xuất chuyển kho');
    expect(v.toWarehouseId).toBe(vp.id);
    expect(v.lines[0]).toMatchObject({ packSize: 72, unit: 'Chai', toWarehouseId: vp.id });
    expect(v.lines[1].packSize).toBeUndefined();
    expect(v.lines[1].reason).toBe('GỬI LÊN KHO');
    expect(lotOf('DN10').qty).toBe(212);
    expect(lotOf('DN10', vp.id)).toMatchObject({ qty: 288, lotNo: '0170-1225/DN/PUR' });
    expect(dbStore.stockMoves.filter(m => m.ref === v.code).map(m => m.type)).toEqual(['Xuất chuyển kho', 'Nhập chuyển kho', 'Xuất chuyển kho', 'Nhập chuyển kho']);
  });

  it('mixes delivered lines and lines sent to the warehouse on one note', async () => {
    const r = await fg({ receiver: 'A Phong', issueReason: 'Giao hàng Con Cưng + gửi về kho', lines: [
      { lotId: lotOf('DN10').id, qty: 144 },
      { lotId: lotOf('DRT20').id, qty: 60, toWarehouseId: vp.id },
    ] });
    expect(r.status).toBe(201);
    expect(r.body.voucher.reason).toBe('Xuất khác');
    expect(r.body.voucher.toWarehouseId).toBeUndefined();
    expect(dbStore.products.find(p => p.id === oil.id)!.stock).toBe(356);   // delivered out
    expect(dbStore.products.find(p => p.id === tram.id)!.stock).toBe(100);  // only moved
  });

  it('numbers PXK + 6 digits, carrying on from the settings start number', async () => {
    process.env.FG_CODE_START = '26049';
    const a = await fg({ issueReason: 'Xuất hàng lên kho', lines: [{ lotId: lotOf('DN10').id, qty: 1, toWarehouseId: vp.id }] });
    const b = await fg({ issueReason: 'Xuất hàng lên kho', lines: [{ lotId: lotOf('DN10').id, qty: 1, toWarehouseId: vp.id }] });
    expect([a.body.voucher.code, b.body.voucher.code]).toEqual(['PXK026049', 'PXK026050']);
    expect(nextFgCode(['PXK026050', 'PX-261222-01'], 10)).toBe('PXK026051');
  });

  it('refuses lots not released by QC, a reason left empty, mixed source warehouses — all or nothing', async () => {
    expect((await fg({ lines: [{ lotId: lotOf('DN10').id, qty: 1 }] })).body.error).toMatch(/lý do xuất/);
    await request(app).put(`/api/inventory/lots/${lotOf('DRT20').id}`).send({ qcStatus: 'Tạm giữ', note: 'chờ QA' });
    const r = await fg({ issueReason: 'Giao', lines: [{ lotId: lotOf('DN10').id, qty: 10 }, { lotId: lotOf('DRT20').id, qty: 1 }] });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/Tạm giữ/);
    expect(lotOf('DN10').qty).toBe(500);   // rolled back
    expect((await fg({ issueReason: 'Giao', lines: [{ lotId: lotOf('DN10').id, qty: 1, toWarehouseId: nm.id }] })).body.error).toMatch(/trùng kho xuất/);
    expect((await fg({ issueReason: 'Giao', lines: [{ lotId: lotOf('DN10').id, qty: 1 }] }, 'Nhân viên kinh doanh')).status).toBe(403);
  });

  it('prints a sales order shipped from the factory without taking stock twice; an order goes on one note only', async () => {
    await request(app).put(`/api/products/${oil.id}`).send({ prices: { LE: 50_000 }, status: 'Đang bán' });
    const c = (await request(app).post('/api/customers').send({ type: 'B2B', name: 'Con Cưng', phone: '0900000999', channel: 'Tạp hoá (GT)' })).body.customer;
    const o = (await request(app).post('/api/orders').send({ customerId: c.id, warehouseId: nm.id, items: [{ productId: oil.id, quantity: 144 }] })).body.order;
    expect(o.status).toBe('Đã xác nhận');
    expect(lotOf('DN10').qty).toBe(356);                       // the order took the stock (FEFO)
    const list = (await request(app).get(`/api/inventory/fg-issues/orders?warehouseId=${nm.id}`)).body.orders;
    expect(list.map((x: any) => x.code)).toEqual([o.code]);
    expect(list[0].lots[0]).toMatchObject({ lotNo: '0170-1225/DN/PUR', qty: 144, packSize: 72 });
    // Seen from Kho chính, the factory order is reported as waiting elsewhere
    const fromMain = (await request(app).get('/api/inventory/fg-issues/orders?warehouseId=MAIN')).body;
    expect(fromMain.orders).toHaveLength(0);
    expect(fromMain.elsewhere).toEqual([{ warehouseId: nm.id, count: 1 }]);

    const r = await fg({ warehouseId: nm.id, receiver: 'A Phong', issueReason: 'Giao hàng Con Cưng + gửi về kho', lines: [
      { orderId: o.id },
      { lotId: lotOf('DRT20').id, qty: 60, toWarehouseId: vp.id },
    ] });
    expect(r.status).toBe(201);
    expect(r.body.voucher.lines[0]).toMatchObject({ orderCode: o.code, customerName: 'Con Cưng', qty: 144, packSize: 72, lotNo: '0170-1225/DN/PUR' });
    expect(lotOf('DN10').qty).toBe(356);                       // not taken again
    expect(dbStore.stockMoves.filter(m => m.ref === r.body.voucher.code && m.productId === oil.id)).toHaveLength(0);
    expect((await request(app).get(`/api/inventory/fg-issues/orders?warehouseId=${nm.id}`)).body.orders).toHaveLength(0);
    const again = await fg({ warehouseId: nm.id, issueReason: 'Giao', lines: [{ orderId: o.id }] });
    expect(again.body.error).toMatch(/đã có trên phiếu PXK/);
    // An order issued from another warehouse cannot go on the factory's note
    await request(app).post('/api/inventory/receipts').send({ reason: 'Nhập khác', partner: 'x', lines: [{ productId: oil.id, lotNo: 'M1', expiryDate: plus(700), qty: 5 }] });
    const o2 = (await request(app).post('/api/orders').send({ customerId: c.id, items: [{ productId: oil.id, quantity: 1 }] })).body.order;
    expect((await fg({ warehouseId: nm.id, issueReason: 'Giao', lines: [{ orderId: o2.id }] })).status).toBe(400);

    // Cancelling an order already on the note needs a reason; the note then shows it as cancelled
    const noWhy = await request(app).post(`/api/orders/${o.id}/status`).send({ status: 'Đã huỷ' });
    expect(noWhy.status).toBe(400);
    expect(noWhy.body.error).toMatch(/PXK/);
    expect((await request(app).post(`/api/orders/${o.id}/status`).send({ status: 'Đã huỷ', reason: 'Khách huỷ, xe quay đầu' })).status).toBe(200);
    expect(lotOf('DN10').qty).toBe(500);                       // goods back in the factory lot
    const listed = (await request(app).get('/api/inventory/vouchers')).body.vouchers.find((v: any) => v.code === r.body.voucher.code);
    expect(listed.lines[0].orderStatus).toBe('Đã huỷ');
    const pd = (await request(app).get(`/api/inventory/vouchers/${r.body.voucher.id}/print`)).body;
    expect(renderVoucherHtml(pd)).toContain('ĐƠN ĐÃ HUỶ – hàng hoàn kho');
  });

  it('keeps the lot number as printed by the factory', async () => {
    expect(lotOf('DRT20').lotNo).toBe('0124/Drt/PUR');
  });

  it('print data carries the form header and destination names', async () => {
    const v = (await fg({ issueReason: 'Xuất hàng lên kho', lines: [{ lotId: lotOf('DN10').id, qty: 288, toWarehouseId: vp.id }] })).body.voucher;
    const d = (await request(app).get(`/api/inventory/vouchers/${v.id}/print`)).body;
    expect(d.form.code).toBe('QR04.003D');
    expect(d.warehouses[vp.id]).toBe('Kho văn phòng');
    expect(d.from.name).toBe('Nhà máy');
  });
});

describe('packing spec and cartons', () => {
  it('works out cartons from units per carton', () => {
    expect(packSpec(72)).toBe('72/THÙNG');
    expect(packSpec(undefined)).toBe('—');
    expect(cartonNote(288, 72, 'Chai')).toBe('4 THÙNG');
    expect(cartonNote(290, 72, 'Chai')).toBe('4 THÙNG + 2 CHAI LẺ');
    expect(cartonNote(30, 72, 'Chai')).toBe('30 CHAI LẺ');
    expect(cartonNote(30, undefined, 'Chai')).toBe('HÀNG LẺ');
    expect(cartonNote(5, 24, 'Thùng')).toBe('5 THÙNG');
  });

  it('prints form QR04.003D with spec, cartons, totals and signatures', () => {
    const h = renderVoucherHtml({
      seller: { name: 'Pure', address: '', taxCode: '', phone: '', bankAccount: '' },
      from: { id: 'nm', code: 'NM', name: 'Nhà máy' }, units: { p1: 'Chai', p2: 'Chai' },
      form: { code: 'QR04.003D', revision: '00', effective: '04.07.2025', company: 'CHI NHÁNH <PURE>', lines: ['Nhà máy: Tân Long'], email: 'a@b', website: 'w', hotline: '1', taxCode: '0313991052', place: 'Tân Long' },
      warehouses: { vp: 'Kho văn phòng' },
      voucher: { id: 'v', code: 'PXK026048', kind: 'fg', reason: 'Xuất khác', issueReason: 'Giao hàng + gửi về kho', receiver: 'Tính tài xế', transport: { vehicle: '70C' },
        issuedAt: '2026-12-22T04:06:00Z', createdAt: '2026-12-22T04:06:00Z', createdBy: 'Đặng Thị Khánh', lines: [
          { productId: 'p1', sku: 'DN10', name: 'Dầu nóng THẢO DƯỢC 10ml', lotId: 'l1', lotNo: '0170-1225/DN/PUR', qty: 288, packSize: 72, unit: 'Chai', toWarehouseId: 'vp' },
          { productId: 'p2', sku: 'DRT20', name: 'Dầu tràm Dr Tràm 20ml', lotId: 'l2', lotNo: '0124/Drt/PUR', qty: 30, unit: 'Chai', reason: 'Mẫu' },
        ] } as any,
    });
    expect(h).toContain('PHIẾU XUẤT KHO KIÊM LỆNH XUẤT KHO');
    expect(h).toContain('QR04.003D');
    expect(h).toContain('CHI NHÁNH &lt;PURE&gt;');
    expect(h).toContain('PXK026048');
    expect(h).toContain('72/THÙNG');
    expect(h).toContain('4 THÙNG<br>GỬI VỀ KHO VĂN PHÒNG');
    expect(h).toContain('HÀNG LẺ<br>GIAO ĐI<br>Mẫu');
    expect(h).toMatch(/TỔNG<\/td><td class="c">318<\/td><td class="c">CHAI<\/td><td><\/td><td class="c">4 THÙNG/);
    expect(h).toContain('Tân Long, ngày 22 tháng 12 năm 2026');
    expect(h).toContain('Thủ Kho');
  });
});
