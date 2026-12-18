import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { registerCommerceRoutes } from '../server/routes/commerce';
import { registerInventoryRoutes } from '../server/routes/inventory';
import { dbStore } from '../server/store';
import { approvalReasons } from '../server/commerce';
import { grossMargin } from '../server/order-ops';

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
  registerInventoryRoutes(app);
  return app;
}
const app = makeApp();
const as = (role: string, name = role) => ({ 'x-test-role': encodeURIComponent(role), 'x-test-name': encodeURIComponent(name) });

async function product(extra: Record<string, unknown> = {}) {
  const r = await request(app).post('/api/products').set(as('admin')).send({
    sku: `SP-${Math.random().toString(36).slice(2, 6)}`, name: 'Tinh dầu sả', unit: 'Chai', stock: 0, cost: 60_000, vatRate: 10,
    prices: { LE: 110_000, NPP: 88_000 }, trackExpiry: false, ...extra,
  });
  return r.body.product;
}
async function stockIn(productId: string, qty: number, lotNo = 'L1', warehouseId?: string, cost?: number) {
  const r = await request(app).post('/api/inventory/receipts').set(as('admin')).send({ warehouseId, lines: [{ productId, lotNo, qty, cost }] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.voucher;
}
async function b2c(name = 'Chị Lan', phone = '0911000001') {
  return (await request(app).post('/api/customers').set(as('admin')).send({ name, phone })).body.customer;
}
async function b2b(extra: Record<string, unknown> = {}) {
  return (await request(app).post('/api/customers').set(as('admin')).send({
    type: 'B2B', name: 'NPP Nam', phone: '0922000001', channel: 'Nhà phân phối', paymentTermDays: 30, ...extra,
  })).body.customer;
}

beforeEach(() => { dbStore.clearAll(); });

describe('edit a pending order', () => {
  it('re-prices on edit and auto-confirms once nothing needs approval', async () => {
    const p = await product();
    await stockIn(p.id, 50);
    const c = await b2c();
    const o = (await request(app).post('/api/orders').set(as('Nhân viên kinh doanh', 'An'))
      .send({ customerId: c.id, items: [{ productId: p.id, quantity: 2, discountPercent: 30 }] })).body.order;
    expect(o.status).toBe('Chờ duyệt');

    const other = await request(app).put(`/api/orders/${o.id}`).set(as('Nhân viên kinh doanh', 'Bình')).send({ items: [{ productId: p.id, quantity: 2 }] });
    expect(other.status).toBe(403);

    const r = await request(app).put(`/api/orders/${o.id}`).set(as('Nhân viên kinh doanh', 'An')).send({ items: [{ productId: p.id, quantity: 3, discountPercent: 5 }] });
    expect(r.status).toBe(200);
    expect(r.body.order).toMatchObject({ status: 'Đã xác nhận', editedBy: 'An', total: Math.round(3 * 110_000 * 0.95) });
    expect(dbStore.products[0].stock).toBe(47);

    const again = await request(app).put(`/api/orders/${o.id}`).set(as('admin')).send({ items: [{ productId: p.id, quantity: 1 }] });
    expect(again.status).toBe(400);
  });
});

describe('overdue debt rule', () => {
  it('asks for approval when a B2B customer has debt overdue beyond the limit', () => {
    const order = { items: [], subtotal: 100, discountAmount: 0, total: 100, paidAmount: 0 };
    expect(approvalReasons({ type: 'B2B', creditLimit: 0 }, 0, order, 45, 30)[0]).toMatch(/quá hạn 45 ngày/);
    expect(approvalReasons({ type: 'B2B', creditLimit: 0 }, 0, order, 10, 30)).toEqual([]);
    expect(approvalReasons({ type: 'B2B', creditLimit: 0 }, 0, { ...order, paidAmount: 100 }, 45, 30)).toEqual([]);
    expect(approvalReasons({ type: 'B2B', creditLimit: 0 }, 0, order, 45, null)).toEqual([]);
  });
});

describe('partial returns', () => {
  it('returns part of a delivered order: stock back to its lot, total shrinks, excess refunded', async () => {
    const p = await product();
    await stockIn(p.id, 20);
    const c = await b2c();
    const o = (await request(app).post('/api/orders').set(as('admin')).send({
      customerId: c.id, items: [{ productId: p.id, quantity: 4 }], payment: { amount: 440_000, method: 'Tiền mặt' },
    })).body.order;
    await request(app).post(`/api/orders/${o.id}/status`).set(as('admin')).send({ status: 'Đã giao' });
    expect(dbStore.customers[0].loyaltyPoints).toBe(44);

    const r = await request(app).post(`/api/orders/${o.id}/returns`).set(as('Kế toán')).send({
      lines: [{ productId: p.id, quantity: 1 }], reason: 'Vỡ chai', refundMethod: 'Ghi có cho khách',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.order).toMatchObject({ status: 'Đã giao', total: 330_000, paidAmount: 330_000, pointsEarned: 33 });
    expect(r.body.order.items[0]).toMatchObject({ quantity: 3, returnedQty: 1 });
    expect(r.body.code).toMatch(/^TH-\d{6}-01$/);
    expect(dbStore.products[0].stock).toBe(17);
    expect(dbStore.lots[0].qty).toBe(17);
    expect(dbStore.customers[0]).toMatchObject({ creditBalance: 110_000, loyaltyPoints: 33 });

    const tooMany = await request(app).post(`/api/orders/${o.id}/returns`).set(as('admin')).send({ lines: [{ productId: p.id, quantity: 9 }], reason: 'x' });
    expect(tooMany.status).toBe(400);

    // Returning the rest closes the order as "Trả hàng".
    const rest = await request(app).post(`/api/orders/${o.id}/returns`).set(as('admin')).send({ lines: [{ productId: p.id, quantity: 3 }], reason: 'Đổi ý', refundMethod: 'Tiền mặt' });
    expect(rest.body.order).toMatchObject({ status: 'Trả hàng', paidAmount: 0 });
    expect(dbStore.products[0].stock).toBe(20);
  });
});

describe('prepaid balance', () => {
  it('deposits, pays an order from the balance and logs every change', async () => {
    const p = await product();
    await stockIn(p.id, 10);
    const c = await b2b();
    const dep = await request(app).post(`/api/customers/${c.id}/credit`).set(as('Kế toán')).send({ amount: 100_000, method: 'Chuyển khoản' });
    expect(dep.body.customer.creditBalance).toBe(100_000);
    const o = (await request(app).post('/api/orders').set(as('admin')).send({
      customerId: c.id, items: [{ productId: p.id, quantity: 2 }], payment: { amount: 176_000, method: 'Số dư khách hàng' },
    })).body.order;
    expect(o.paidAmount).toBe(100_000); // only what the balance held
    expect(dbStore.customers[0].creditBalance).toBe(0);
    const led = await request(app).get(`/api/customers/${c.id}/ledgers`).set(as('admin'));
    expect(led.body.credit.map((x: any) => x.delta)).toEqual([-100_000, 100_000]);

    const repPayout = await request(app).post(`/api/customers/${c.id}/credit`).set(as('Nhân viên kinh doanh', 'An')).send({ amount: -10 });
    expect(repPayout.status).toBe(403);
  });
});

describe('loyalty points on orders', () => {
  it('spends points as money off and gives them back when the order is cancelled', async () => {
    const p = await product();
    await stockIn(p.id, 10);
    const c = await b2c();
    dbStore.customers[0].loyaltyPoints = 500;
    const r = await request(app).post('/api/orders').set(as('admin')).send({ customerId: c.id, items: [{ productId: p.id, quantity: 1 }], redeemPoints: 300 });
    expect(r.body.order).toMatchObject({ pointsRedeemed: 300, pointsDiscount: 30_000, total: 80_000, status: 'Đã xác nhận' });
    expect(dbStore.customers[0].loyaltyPoints).toBe(200);
    await request(app).post(`/api/orders/${r.body.order.id}/status`).set(as('admin')).send({ status: 'Đã huỷ', reason: 'x' });
    expect(dbStore.customers[0].loyaltyPoints).toBe(500);
    const over = await request(app).post('/api/orders').set(as('admin')).send({ customerId: c.id, items: [{ productId: p.id, quantity: 1 }], redeemPoints: 9999 });
    expect(over.status).toBe(400);
  });
});

describe('warehouses', () => {
  it('ships from the branch warehouse, transfers lots and keeps per-warehouse stock', async () => {
    const wh = (await request(app).post('/api/inventory/warehouses').set(as('admin')).send({ code: 'KHO-HCM', name: 'Kho HCM', branchId: 'HCM' })).body.warehouse;
    const p = await product();
    await stockIn(p.id, 10, 'L1');
    const c = (await request(app).post('/api/customers').set(as('admin')).send({ name: 'Khách HCM', phone: '0933000001', branchId: 'HCM' })).body.customer;

    const short = await request(app).post('/api/orders').set(as('admin')).send({ customerId: c.id, items: [{ productId: p.id, quantity: 2 }] });
    expect(short.status).toBe(400);
    expect(short.body.error).toMatch(/kho khác còn 10/);

    const lotId = dbStore.lots[0].id;
    const t = await request(app).post('/api/inventory/transfers').set(as('Thủ kho')).send({ toWarehouseId: wh.id, lines: [{ lotId, qty: 4 }] });
    expect(t.status, JSON.stringify(t.body)).toBe(201);
    expect(t.body.voucher.code).toMatch(/^CK-/);
    expect(dbStore.products[0].stock).toBe(10);

    const o = await request(app).post('/api/orders').set(as('admin')).send({ customerId: c.id, items: [{ productId: p.id, quantity: 3 }] });
    expect(o.status).toBe(201);
    expect(o.body.order.warehouseId).toBe(wh.id);
    const sumHcm = await request(app).get(`/api/inventory/summary?warehouseId=${wh.id}`).set(as('admin'));
    expect(sumHcm.body.rows[0]).toMatchObject({ total: 1 });
    const sumMain = await request(app).get('/api/inventory/summary?warehouseId=MAIN').set(as('admin'));
    expect(sumMain.body.rows[0]).toMatchObject({ total: 6 });

    const off = await request(app).post('/api/inventory/warehouses').set(as('admin')).send({ id: wh.id, name: 'Kho HCM', active: false });
    expect(off.status).toBe(400);
  });

  it('lets the storekeeper add (not edit) a warehouse and prints the transfer note with the driver', async () => {
    const created = await request(app).post('/api/inventory/warehouses').set(as('Thủ kho')).send({ name: 'Kho Nhà máy', address: 'KCN' });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const wh = created.body.warehouse;
    expect(wh.code).toBe('KHO-NHÀ-MÁY');
    const rename = await request(app).post('/api/inventory/warehouses').set(as('Thủ kho')).send({ id: wh.id, name: 'Khác' });
    expect(rename.status).toBe(403);

    const p = await product();
    await stockIn(p.id, 10, 'L9');
    const lotId = dbStore.lots[0].id;
    const t = await request(app).post('/api/inventory/transfers').set(as('Thủ kho'))
      .send({ toWarehouseId: wh.id, transport: { driver: 'Nguyễn Văn Tài', vehicle: '51C-123.45', junk: 'x' }, lines: [{ lotId, qty: 3 }] });
    expect(t.status, JSON.stringify(t.body)).toBe(201);
    expect(t.body.voucher.transport).toEqual({ driver: 'Nguyễn Văn Tài', vehicle: '51C-123.45' });

    const pr = await request(app).get(`/api/inventory/vouchers/${t.body.voucher.id}/print`).set(as('Thủ kho'));
    expect(pr.status).toBe(200);
    expect(pr.body.from).toMatchObject({ id: 'MAIN' });
    expect(pr.body.to).toMatchObject({ id: wh.id, name: 'Kho Nhà máy', address: 'KCN' });
    expect(pr.body.units[p.id]).toBeTruthy();
  });
});

describe('purchase orders + reorder', () => {
  it('suggests reorders and receives a PO in two goes', async () => {
    const p = await product({ minStock: 20, reorderQty: 50 });
    await stockIn(p.id, 5);
    const sug = await request(app).get('/api/inventory/reorder').set(as('admin'));
    expect(sug.body.rows[0]).toMatchObject({ productId: p.id, suggestQty: 50 });

    const po = (await request(app).post('/api/purchase-orders').set(as('Thủ kho')).send({ supplier: 'NCC A', lines: [{ productId: p.id, qty: 50, cost: 55_000 }] })).body.purchaseOrder;
    expect(po.code).toMatch(/^PO-/);
    expect((await request(app).get('/api/inventory/reorder').set(as('admin'))).body.rows).toHaveLength(0);

    const r1 = await request(app).post(`/api/purchase-orders/${po.id}/receive`).set(as('Thủ kho')).send({ lines: [{ productId: p.id, qty: 30, lotNo: 'B1' }] });
    expect(r1.status, JSON.stringify(r1.body)).toBe(201);
    expect(r1.body.purchaseOrder.status).toBe('Nhận một phần');
    expect(dbStore.lots.find(l => l.lotNo === 'B1')?.cost).toBe(55_000);
    const r2 = await request(app).post(`/api/purchase-orders/${po.id}/receive`).set(as('Thủ kho')).send({ lines: [{ productId: p.id, qty: 20, lotNo: 'B2' }] });
    expect(r2.body.purchaseOrder.status).toBe('Đã nhận');
    expect(dbStore.products[0].stock).toBe(55);
  });
});

describe('gross margin', () => {
  it('uses the cost of the lots actually issued, net of VAT', async () => {
    const p = await product({ vatRate: 10 });
    await stockIn(p.id, 10, 'L1', undefined, 50_000);
    const c = await b2c();
    await request(app).post('/api/orders').set(as('admin')).send({ customerId: c.id, items: [{ productId: p.id, quantity: 2 }] });
    const today = new Date().toISOString().slice(0, 7);
    const m = grossMargin(dbStore.orders, dbStore.products, dbStore.lots, `${today}-01`, '2999-12-31', 'product');
    expect(m.rows[0]).toMatchObject({ revenue: 220_000, revenueExVat: 200_000, cogs: 100_000, grossProfit: 100_000, marginPct: 50 });
    const api = await request(app).get('/api/commerce/margin?groupBy=rep').set(as('Nhân viên kinh doanh', 'An'));
    expect(api.status).toBe(403);
  });
});

describe('print + e-invoice', () => {
  it('serves print data and issues a simulated e-invoice once', async () => {
    const p = await product();
    await stockIn(p.id, 5);
    const c = await b2b({ taxCode: '0101234567' });
    const o = (await request(app).post('/api/orders').set(as('admin')).send({ customerId: c.id, items: [{ productId: p.id, quantity: 1 }] })).body.order;
    const pr = await request(app).get(`/api/orders/${o.id}/print`).set(as('admin'));
    expect(pr.body.buyer.taxCode).toBe('0101234567');
    expect(pr.body.order.lotAllocations[0].lotNo).toBe('L1');
    const inv = await request(app).post(`/api/orders/${o.id}/einvoice`).set(as('Kế toán')).send({});
    expect(inv.status).toBe(200);
    expect(inv.body.invoice).toMatchObject({ mode: 'mock', provider: 'simulated' });
  });
});
