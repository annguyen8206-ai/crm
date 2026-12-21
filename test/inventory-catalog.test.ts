// Finished-goods catalogue from PURE GLOBAL QMS: a storekeeper adds / corrects a product's identity, never its prices.
import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { registerCommerceRoutes } from '../server/routes/commerce';
import { registerInventoryRoutes } from '../server/routes/inventory';
import { dbStore } from '../server/store';
import { localDay } from '../server/inventory';

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const role = decodeURIComponent(String(req.headers['x-test-role'] || 'warehouse_keeper'));
  req.authUser = { id: 'u', email: 'u@x', name: 'ISO bridge', role, roleTitle: role, branchId: null } as any;
  next();
});
registerCommerceRoutes(app);
registerInventoryRoutes(app);

const create = (body: object, role = 'warehouse_keeper') => request(app).post('/api/inventory/products').set('x-test-role', role).send(body);
const edit = (id: string, body: object, role = 'warehouse_keeper') => request(app).put(`/api/inventory/products/${id}`).set('x-test-role', role).send(body);

beforeEach(() => { dbStore.clearAll(); });

describe('catalogue from ISO', () => {
  it('a storekeeper creates a product without a price as "Sắp ra mắt"; with a retail price it is on sale', async () => {
    const a = await create({ sku: 'pg-btb-250', name: 'Bọt tắm Pure 250ml', unit: 'Chai', category: 'Hoá mỹ phẩm', prices: { LE: 1 }, cost: 5, status: 'Đang bán' });
    expect(a.status).toBe(201);
    expect(a.body.product).toMatchObject({ sku: 'PG-BTB-250', status: 'Sắp ra mắt', prices: {}, unit: 'Chai' });
    expect(a.body.product.cost).toBeUndefined();
    const b = await create({ sku: 'PG-BTB-500', name: 'Bọt tắm Pure 500ml', priceLE: 180000 });
    expect(b.body.product).toMatchObject({ status: 'Đang bán', prices: { LE: 180000 } });
    expect((await create({ sku: 'PG-BTB-250', name: 'Trùng' })).status).toBe(409);
    expect((await create({ sku: 'Bọt tắm', name: 'Sai SKU' })).status).toBe(400);
  });

  it('roles without inventory or catalogue rights are refused', async () => {
    expect((await create({ sku: 'X1', name: 'X' }, 'sales_rep')).status).toBe(403);
  });

  it('corrects SKU and name (lots follow the SKU), keeps prices, refuses a unit change once stock exists', async () => {
    const p = (await create({ sku: 'TPBTB-099', name: 'Bọt tắm sai tên', unit: 'Chai', priceLE: 100000 })).body.product;
    const r = await request(app).post('/api/inventory/receipts').send({ reason: 'Nhập khác', lines: [{ productId: p.id, lotNo: 'L1', qty: 10, expiryDate: localDay(new Date(Date.now() + 400 * 86_400_000)) }] });
    expect(r.status).toBe(201);
    const e = await edit(p.id, { sku: 'PG-BTB-250', name: 'Bọt tắm Pure 250ml', prices: { LE: 1 }, status: 'Ngừng bán' });
    expect(e.status).toBe(200);
    expect(e.body.product).toMatchObject({ sku: 'PG-BTB-250', name: 'Bọt tắm Pure 250ml', prices: { LE: 100000 }, status: 'Đang bán' });
    expect(dbStore.lots.find((l) => l.lotNo === 'L1')!.sku).toBe('PG-BTB-250');
    expect((await edit(p.id, { unit: 'Hộp' })).status).toBe(400);
    expect((await edit(p.id, { name: '' })).status).toBe(400);
  });

  it('refuses a barcode already on another product', async () => {
    await create({ sku: 'A1', name: 'A', barcode: '8930000000011' });
    const b = (await create({ sku: 'B1', name: 'B' })).body.product;
    expect((await edit(b.id, { barcode: '8930000000011' })).status).toBe(409);
    expect((await edit(b.id, { barcode: '' })).status).toBe(200);
  });
});
