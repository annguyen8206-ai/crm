import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { findProductByCode, normalizeCode } from '../src/fmcg/barcode';
import { registerCommerceRoutes } from '../server/routes/commerce';
import { dbStore } from '../server/store';

const products = [
  { id: 'a', sku: 'PO-LAV10', barcode: '8936012345678', status: 'Đang bán', name: 'Oải hương' },
  { id: 'b', sku: 'PO-TT10', barcode: '012345678905', status: 'Đang bán', name: 'Tràm trà' },
  { id: 'c', sku: 'PO-OLD', barcode: '8930000000001', status: 'Ngừng bán', name: 'Cũ' },
  { id: 'd', sku: 'PO-NEW', barcode: '8930000000001', status: 'Đang bán', name: 'Mới' },
];

describe('barcode lookup', () => {
  it('matches EAN-13, UPC-A with or without the leading zero, and SKU', () => {
    expect(findProductByCode(products, '8936012345678')?.id).toBe('a');
    expect(findProductByCode(products, ' 8936012345678\n')?.id).toBe('a');
    expect(findProductByCode(products, '0012345678905')?.id).toBe('b');
    expect(findProductByCode(products, '12345678905')?.id).toBe('b');
    expect(findProductByCode(products, 'po-tt10')?.id).toBe('b');
    expect(findProductByCode(products, '999')).toBeUndefined();
    expect(findProductByCode(products, '')).toBeUndefined();
  });

  it('prefers a product that is still on sale when an old one shares the code', () => {
    expect(findProductByCode(products, '8930000000001')?.id).toBe('d');
  });

  it('normalizes only numeric codes by dropping leading zeros', () => {
    expect(normalizeCode('000123')).toBe('123');
    expect(normalizeCode('0')).toBe('0');
    expect(normalizeCode('ab-01')).toBe('AB-01');
  });
});

describe('one barcode, one product', () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.authUser = { id: 'a', email: 'a@x', name: 'Admin', role: 'admin', roleTitle: 'admin', branchId: null } as any; next(); });
  registerCommerceRoutes(app);
  beforeEach(() => dbStore.clearAll());

  it('refuses a barcode another product already has (create and edit)', async () => {
    const a = await request(app).post('/api/products').send({ sku: 'A1', name: 'A', prices: { LE: 1000 }, barcode: '012345678905' });
    expect(a.status).toBe(201);
    const dup = await request(app).post('/api/products').send({ sku: 'B1', name: 'B', prices: { LE: 1000 }, barcode: '12345678905' });
    expect(dup.status).toBe(409);
    expect(dup.body.error).toMatch(/A1/);
    const b = await request(app).post('/api/products').send({ sku: 'B1', name: 'B', prices: { LE: 1000 } });
    expect((await request(app).put(`/api/products/${b.body.product.id}`).send({ barcode: '012345678905' })).status).toBe(409);
    expect((await request(app).put(`/api/products/${a.body.product.id}`).send({ barcode: '012345678905', name: 'A2' })).status).toBe(200);
  });
});
