// ISO-style warehouse records: lot QC status & location, non-conforming issues,
// full stock-take sheet, voucher header fields, stock movement report.
import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { registerCommerceRoutes } from '../server/routes/commerce';
import { registerInventoryRoutes } from '../server/routes/inventory';
import { dbStore } from '../server/store';
import { localDay, movementReport, sellableQty } from '../server/inventory';

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const role = decodeURIComponent(String(req.headers['x-test-role'] || 'admin'));
  req.authUser = { id: 'u', email: 'u@x', name: 'Thủ kho A', role, roleTitle: role, branchId: null } as any;
  next();
});
registerCommerceRoutes(app);
registerInventoryRoutes(app);

const today = localDay();
const plus = (days: number) => localDay(new Date(Date.now() + days * 86_400_000));
let p: any, c: any;
beforeEach(async () => {
  dbStore.clearAll();
  p = (await request(app).post('/api/products').send({ sku: 'LAV10', name: 'Oải hương 10ml', category: 'Tinh dầu', unit: 'Chai', prices: { LE: 150_000, GT: 120_000 }, cost: 60_000 })).body.product;
  c = (await request(app).post('/api/customers').send({ type: 'B2B', name: 'Nhà thuốc A', phone: '0900000301', channel: 'Tạp hoá (GT)' })).body.customer;
});
const receipt = (body: object) => request(app).post('/api/inventory/receipts').send({ reason: 'Nhập mua', partner: 'Nhà máy', ...body });
const order = (qty: number) => request(app).post('/api/orders').send({ customerId: c.id, items: [{ productId: p.id, quantity: qty }] });
const lot = (no: string) => dbStore.lots.find(l => l.lotNo === no)!;

describe('receipt with incoming inspection', () => {
  it('stores document, deliverer, QC and location; a lot awaiting inspection cannot be sold', async () => {
    const r = await receipt({
      docRef: 'HĐ 0001234', docDate: today, deliverer: 'Anh Bình 51C-12345', qcBy: 'QA Lan', qcNote: 'COA kèm theo',
      lines: [
        { productId: p.id, lotNo: 'OK1', expiryDate: plus(300), qty: 5, location: 'a-01-02', docQty: 6 },
        { productId: p.id, lotNo: 'QC1', expiryDate: plus(200), qty: 10, qcStatus: 'Chờ kiểm' },
      ],
    });
    expect(r.status).toBe(201);
    expect(r.body.voucher).toMatchObject({ docRef: 'HĐ 0001234', docDate: today, deliverer: 'Anh Bình 51C-12345', qcBy: 'QA Lan' });
    expect(r.body.voucher.lines[0]).toMatchObject({ location: 'A-01-02', docQty: 6 });
    expect(r.body.voucher.lines[1].qcStatus).toBe('Chờ kiểm');
    expect(lot('OK1').location).toBe('A-01-02');
    expect(lot('QC1').qcStatus).toBe('Chờ kiểm');
    expect(sellableQty(dbStore, p.id)).toBe(5);

    // FEFO would take QC1 first (earlier expiry), but it is not released.
    const bad = await order(6);
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/10 đang chờ kiểm/);
    const ok = await order(5);
    expect(ok.body.order.lotAllocations.map((a: any) => a.lotNo)).toEqual(['OK1']);

    const s = await request(app).get('/api/inventory/summary');
    expect(s.body.rows[0]).toMatchObject({ total: 10, sellable: 0, held: 10 });
    expect(s.body.totals.heldLots).toBe(1);
  });
});

describe('lot status & location', () => {
  beforeEach(async () => { await receipt({ lines: [{ productId: p.id, lotNo: 'L1', expiryDate: plus(300), qty: 8 }] }); });

  it('releases, holds (recall) and records history; a reason is required to hold', async () => {
    const id = lot('L1').id;
    expect((await request(app).put(`/api/inventory/lots/${id}`).send({ qcStatus: 'Tạm giữ' })).status).toBe(400);
    const r = await request(app).put(`/api/inventory/lots/${id}`).send({ qcStatus: 'Tạm giữ', location: 'b-02', note: 'Thu hồi: khiếu nại mùi lạ' });
    expect(r.status).toBe(200);
    expect(r.body.lot).toMatchObject({ qc: 'Tạm giữ', location: 'B-02' });
    expect((await order(1)).status).toBe(400);
    expect((await request(app).get('/api/inventory/lots?qc=Tạm giữ')).body.total).toBe(1);

    await request(app).put(`/api/inventory/lots/${id}`).send({ qcStatus: 'Đạt', note: 'Kết quả kiểm nghiệm đạt' });
    expect(lot('L1').qcStatus).toBeUndefined();
    expect(lot('L1').statusLog!.map(s => s.to)).toEqual(['Tạm giữ', 'Đạt']);
    expect((await order(1)).status).toBe(201);
  });

  it('only warehouse roles may change a lot', async () => {
    const r = await request(app).put(`/api/inventory/lots/${lot('L1').id}`).set('x-test-role', encodeURIComponent('Nhân viên kinh doanh')).send({ location: 'X' });
    expect(r.status).toBe(403);
  });

  it('non-conforming goods leave only as write-off or return to supplier', async () => {
    const id = lot('L1').id;
    await request(app).put(`/api/inventory/lots/${id}`).send({ qcStatus: 'Không đạt', note: 'Nhãn sai' });
    const gift = await request(app).post('/api/inventory/issues').send({ reason: 'Xuất mẫu / tặng', receiver: 'MKT', lines: [{ lotId: id, qty: 1 }] });
    expect(gift.status).toBe(400);
    expect(gift.body.error).toMatch(/chỉ được xuất huỷ hoặc trả nhà cung cấp/);
    const back = await request(app).post('/api/inventory/issues').send({ reason: 'Xuất trả NCC', partner: 'Nhà máy', receiver: 'Anh Bình', docRef: 'BB-01', lines: [{ lotId: id, qty: 8 }] });
    expect(back.status).toBe(201);
    expect(back.body.voucher).toMatchObject({ reason: 'Xuất trả NCC', receiver: 'Anh Bình', docRef: 'BB-01' });
    expect(dbStore.products[0].stock).toBe(0);
  });

  it('a transfer keeps the QC status in the target warehouse', async () => {
    const wh = (await request(app).post('/api/inventory/warehouses').send({ name: 'Kho biệt trữ' })).body.warehouse;
    await request(app).put(`/api/inventory/lots/${lot('L1').id}`).send({ qcStatus: 'Tạm giữ', note: 'Chờ kết quả' });
    expect((await request(app).post('/api/inventory/transfers').send({ toWarehouseId: wh.id, lines: [{ lotId: lot('L1').id, qty: 3 }] })).status).toBe(201);
    expect(dbStore.lots.find(l => l.warehouseId === wh.id)!.qcStatus).toBe('Tạm giữ');
  });
});

describe('stock-take sheet', () => {
  it('records matched lots too, with counted qty, per-line cause and the count team', async () => {
    await receipt({ lines: [{ productId: p.id, lotNo: 'A', expiryDate: plus(200), qty: 10 }, { productId: p.id, lotNo: 'B', expiryDate: plus(300), qty: 10 }] });
    const r = await request(app).post('/api/inventory/counts').send({
      docRef: 'QĐ-KK-12', counters: 'Thủ kho, Kế toán', note: 'Điều chỉnh theo thực tế',
      lines: [{ lotId: lot('A').id, actualQty: 10 }, { lotId: lot('B').id, actualQty: 7, reason: 'Hư hỏng, vỡ, móp' }],
    });
    expect(r.status).toBe(201);
    expect(r.body.voucher).toMatchObject({ docRef: 'QĐ-KK-12', counters: 'Thủ kho, Kế toán' });
    expect(r.body.voucher.lines.map((l: any) => [l.lotNo, l.systemQty, l.actualQty, l.qty, l.reason])).toEqual([['A', 10, 10, 0, undefined], ['B', 10, 7, -3, 'Hư hỏng, vỡ, móp']]);
    expect(dbStore.stockMoves.filter(m => m.type === 'Điều chỉnh kiểm kê')).toHaveLength(1);
    const dup = await request(app).post('/api/inventory/counts').send({ lines: [{ lotId: lot('A').id, actualQty: 1 }, { lotId: lot('A').id, actualQty: 2 }] });
    expect(dup.status).toBe(400);
  });
});

describe('stock movement report (nhập – xuất – tồn)', () => {
  it('opening + in − out = closing, and later moves do not leak into the period', async () => {
    await receipt({ lines: [{ productId: p.id, lotNo: 'A', expiryDate: plus(300), qty: 20 }] });
    await order(5);
    await request(app).post('/api/inventory/issues').send({ reason: 'Xuất mẫu / tặng', receiver: 'MKT', lines: [{ lotId: lot('A').id, qty: 2 }] });
    const r = await request(app).get(`/api/inventory/report?from=${today}&to=${today}`);
    expect(r.status).toBe(200);
    expect(r.body.rows[0]).toMatchObject({ sku: 'LAV10', opening: 0, inQty: 20, outQty: 7, closing: 13 });
    expect(r.body.totals.closingValue).toBe(13 * 60_000);

    // A period that ended yesterday: nothing happened yet, nothing in stock.
    expect(movementReport(dbStore, plus(-30), plus(-1))).toEqual([]);
    // Moves dated after the period are taken back out of closing.
    dbStore.stockMoves.forEach(m => { m.at = new Date(Date.now() + 2 * 86_400_000).toISOString(); });
    const past = movementReport(dbStore, today, today);
    expect(past).toEqual([]);
  });

  it('transfers cancel out company-wide but count per warehouse', async () => {
    const wh = (await request(app).post('/api/inventory/warehouses').send({ name: 'Kho HN' })).body.warehouse;
    await receipt({ lines: [{ productId: p.id, lotNo: 'A', expiryDate: plus(300), qty: 10 }] });
    await request(app).post('/api/inventory/transfers').send({ toWarehouseId: wh.id, lines: [{ lotId: lot('A').id, qty: 4 }] });
    expect(movementReport(dbStore, today, today)[0]).toMatchObject({ inQty: 10, outQty: 0, closing: 10 });
    expect(movementReport(dbStore, today, today, 'MAIN')[0]).toMatchObject({ inQty: 10, outQty: 4, closing: 6 });
    expect(movementReport(dbStore, today, today, wh.id)[0]).toMatchObject({ opening: 0, inQty: 4, closing: 4 });
  });

  it('rejects a reversed period', async () => {
    expect((await request(app).get(`/api/inventory/report?from=${plus(1)}&to=${today}`)).status).toBe(400);
  });
});
