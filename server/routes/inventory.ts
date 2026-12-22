import type { Express, Request } from 'express';
import { dbStore } from '../store';
import { requirePerm, isAdmin, hasPerm } from '../rbac';
import { companyInfo, fgFormInfo, fgCodeStart } from '../brand';
import { pageOf } from '../http-util';
import { recordAudit } from '../audit';
import { barcodeTakenBy } from './commerce';
import type { ProductRecord } from '../commerce-types';
import {
  RECEIPT_REASONS, ISSUE_REASONS, StockError, receive, issueFromLot, stockSummary, lotView, nextVoucherCode,
  localDay, fefo, transferLot, warehouseList, whOf, reorderSuggestions, MAIN_WAREHOUSE,
  NONCONFORMING_ISSUES, QC_STATUSES, qcOf, setLotStatus, movementReport, nextFgCode,
  type InventoryVoucher, type MoveType, type VoucherLine, type WarehouseRecord, type QcStatus,
} from '../inventory';

const actor = (req: Request) => req.authUser?.name || 'Hệ thống';
const isDate = (s: unknown) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const str = (v: unknown, max = 500) => (v == null ? undefined : String(v).trim().slice(0, max) || undefined);
const posInt = (v: unknown) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n > 0 ? n : 0; };
const qcIn = (v: unknown): QcStatus | undefined => (QC_STATUSES as readonly string[]).includes(String(v)) ? v as QcStatus : undefined;
const loc = (v: unknown) => str(v, 40)?.toUpperCase();

/** Header fields every voucher may carry (ISO forms: căn cứ chứng từ, người giao / nhận, bộ phận, tổ kiểm kê, kiểm tra đầu vào). */
function voucherHeader(b: any): Partial<InventoryVoucher> {
  const h: Partial<InventoryVoucher> = {
    docRef: str(b.docRef, 120), docDate: isDate(b.docDate) ? b.docDate : undefined,
    deliverer: str(b.deliverer, 120), receiver: str(b.receiver, 120), department: str(b.department, 120),
    counters: str(b.counters, 300), qcBy: str(b.qcBy, 120), qcNote: str(b.qcNote, 1000),
  };
  return Object.fromEntries(Object.entries(h).filter(([, v]) => v !== undefined));
}

/** Run all lines or none: snapshot the inventory arrays, restore on error. */
function atomically<T>(fn: () => T): T {
  const lots = dbStore.lots.map(l => ({ ...l }));
  const moves = dbStore.stockMoves.length;
  const stock = new Map(dbStore.products.map(p => [p.id, p.stock]));
  try {
    return fn();
  } catch (e) {
    dbStore.lots = lots;
    dbStore.stockMoves.length = moves;
    for (const p of dbStore.products) p.stock = stock.get(p.id);
    throw e;
  }
}

const activeWarehouse = (id: unknown): string => {
  const wh = id ? String(id) : MAIN_WAREHOUSE;
  const w = warehouseList(dbStore.collections).find(x => x.id === wh);
  if (!w || w.active === false) throw new StockError('Kho không hợp lệ hoặc đã ngừng sử dụng');
  return w.id;
};

/**
 * Goods receipt (phiếu nhập kho, PN). Validates every line first, then posts all
 * or nothing. Body: { reason, partner, note, warehouseId, lines: [{ productId, lotNo, qty, mfgDate, expiryDate, cost }] }.
 */
export function createReceipt(b: any, by: string, extra: Partial<InventoryVoucher> = {}): InventoryVoucher {
  const reason = (RECEIPT_REASONS.includes(b.reason) ? b.reason : 'Nhập mua') as MoveType;
  const input = Array.isArray(b.lines) ? b.lines : [];
  if (!input.length) throw new StockError('Phiếu nhập cần ít nhất 1 dòng hàng');
  const warehouseId = activeWarehouse(b.warehouseId);
  const errors: string[] = [];
  input.forEach((l: any, i: number) => {
    const p = dbStore.products.find(x => x.id === l?.productId);
    const row = `Dòng ${i + 1}`;
    if (!p) return errors.push(`${row}: chưa chọn sản phẩm`);
    if (!posInt(l.qty)) errors.push(`${row} (${p.sku}): số lượng phải > 0`);
    if (!str(l.lotNo, 40)) errors.push(`${row} (${p.sku}): thiếu số lô`);
    if (p.trackExpiry !== false && !isDate(l.expiryDate)) errors.push(`${row} (${p.sku}): thiếu hạn sử dụng`);
    if (l.mfgDate && !isDate(l.mfgDate)) errors.push(`${row} (${p.sku}): ngày sản xuất không hợp lệ`);
    if (isDate(l.mfgDate) && isDate(l.expiryDate) && l.expiryDate <= l.mfgDate) errors.push(`${row} (${p.sku}): HSD phải sau NSX`);
  });
  if (errors.length) throw new StockError(errors.join('; '));

  const code = nextVoucherCode('PN', dbStore.inventoryVouchers.map(v => v.code));
  return atomically(() => {
    const lines: VoucherLine[] = input.map((l: any) => {
      const p = dbStore.products.find(x => x.id === l.productId)!;
      const cost = Number(l.cost) >= 0 && l.cost !== '' && l.cost != null ? Math.round(Number(l.cost)) : undefined;
      const qcStatus = qcIn(l.qcStatus);
      const location = loc(l.location);
      const docQty = posInt(l.docQty) || undefined;
      const lot = receive(dbStore, {
        productId: p.id, lotNo: String(l.lotNo), qty: posInt(l.qty), mfgDate: isDate(l.mfgDate) ? l.mfgDate : undefined,
        expiryDate: p.trackExpiry !== false && isDate(l.expiryDate) ? l.expiryDate : undefined, cost,
        type: reason, ref: code, by, note: str(b.partner, 200), warehouseId, qcStatus, location,
      });
      return {
        productId: p.id, sku: p.sku, name: p.name, lotId: lot.id, lotNo: lot.lotNo, expiryDate: lot.expiryDate, qty: posInt(l.qty), cost,
        ...(qcStatus ? { qcStatus } : {}), ...(location ? { location } : {}), ...(docQty ? { docQty } : {}),
      };
    });
    const v: InventoryVoucher = {
      id: `iv-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`, code, kind: 'in', reason, partner: str(b.partner, 200), note: str(b.note, 2000),
      ...voucherHeader(b),
      lines, createdBy: by, createdAt: new Date().toISOString(), ...(warehouseId !== MAIN_WAREHOUSE ? { warehouseId } : {}), ...extra,
    };
    dbStore.inventoryVouchers.unshift(v);
    return v;
  });
}

// ------------------------------------------------------------------ purchase orders (đơn đặt hàng NCC)
export type PurchaseOrderStatus = 'Đã đặt' | 'Nhận một phần' | 'Đã nhận' | 'Đã huỷ';
export interface PurchaseOrder {
  id: string; code: string; supplier: string; warehouseId: string;
  status: PurchaseOrderStatus; expectedDate?: string; note?: string;
  lines: Array<{ productId: string; sku: string; name: string; unit: string; qty: number; cost?: number; receivedQty: number }>;
  receipts: string[];          // PN voucher codes
  total: number;               // Σ qty × cost
  createdBy?: string; createdAt: string; updatedAt?: string;
}
const purchaseOrders = () => (dbStore.collections.purchaseOrders ||= []) as PurchaseOrder[];
const isOpenPo = (po: PurchaseOrder) => po.status === 'Đã đặt' || po.status === 'Nhận một phần';

/** Units still expected from open purchase orders, per product. */
export function incomingByProduct(): Map<string, number> {
  const m = new Map<string, number>();
  for (const po of purchaseOrders()) {
    if (!isOpenPo(po)) continue;
    for (const l of po.lines) m.set(l.productId, (m.get(l.productId) || 0) + Math.max(0, l.qty - l.receivedQty));
  }
  return m;
}

/** Warehouse: receipts (PN), issues (PX), stock counts (KK), lots & expiry, stock card. */
export function registerInventoryRoutes(app: Express): void {
  app.get('/api/inventory/summary', requirePerm('canViewInventory'), (req, res) => {
    const wh = str(req.query.warehouseId, 80);
    const rows = stockSummary(dbStore, undefined, wh);
    const today = localDay();
    const live = dbStore.lots.filter(l => l.qty > 0 && (!wh || whOf(l) === wh)).map(l => lotView(dbStore, l, today));
    res.json({
      rows,
      totals: {
        units: rows.reduce((s, r) => s + r.total, 0),
        value: rows.reduce((s, r) => s + r.value, 0),
        nearExpiryLots: live.filter(l => l.status === 'Cận date').length,
        heldLots: live.filter(l => l.qc !== 'Đạt').length,
        expiredLots: live.filter(l => l.status === 'Hết hạn').length,
        expiredUnits: live.filter(l => l.status === 'Hết hạn').reduce((s, l) => s + l.qty, 0),
      },
    });
  });

  app.get('/api/inventory/lots', requirePerm('canViewInventory'), (req, res) => {
    const { productId, status, includeEmpty, warehouseId, qc } = req.query as Record<string, string | undefined>;
    const today = localDay();
    let rows = dbStore.lots
      .filter(l => (includeEmpty === 'true' || l.qty > 0) && (!productId || l.productId === productId) && (!warehouseId || whOf(l) === warehouseId) && (!qc || qcOf(l) === qc))
      .sort(fefo)
      .map(l => lotView(dbStore, l, today));
    if (status) rows = rows.filter(l => l.status === status);
    res.json({ lots: rows, total: rows.length });
  });

  /** Lot traceability: every move of one lot, with the orders it went to. */
  app.get('/api/inventory/lots/:id/trace', requirePerm('canViewInventory'), (req, res) => {
    const lot = dbStore.lots.find(l => l.id === req.params.id);
    if (!lot) return res.status(404).json({ error: 'Không tìm thấy lô hàng' });
    const moves = dbStore.stockMoves.filter(m => m.lotId === lot.id).sort((a, b) => a.at.localeCompare(b.at));
    const orders = dbStore.orders
      .filter(o => (o.lotAllocations || []).some(a => a.lotId === lot.id))
      .map(o => ({ id: o.id, code: o.code, customerName: o.customerName, customerPhone: o.customerPhone, status: o.status, createdAt: o.createdAt,
        qty: (o.lotAllocations || []).filter(a => a.lotId === lot.id).reduce((s, a) => s + a.qty, 0) }));
    res.json({ lot: lotView(dbStore, lot), moves, orders });
  });

  /**
   * Lot status & location (ISO: identification, status, non-conforming product, recall).
   * Body: { qcStatus?: 'Chờ kiểm'|'Đạt'|'Tạm giữ'|'Không đạt', location?, note? }.
   */
  app.put('/api/inventory/lots/:id', requirePerm('canManageInventory'), (req, res) => {
    const b = req.body || {};
    if (b.qcStatus !== undefined && !qcIn(b.qcStatus)) return res.status(400).json({ error: 'Trạng thái lô không hợp lệ' });
    try {
      const lot = setLotStatus(dbStore, req.params.id, { qcStatus: qcIn(b.qcStatus), location: b.location === undefined ? undefined : String(b.location || ''), note: str(b.note, 500) }, actor(req));
      res.json({ success: true, lot: lotView(dbStore, lot) });
    } catch (e: any) {
      res.status(e instanceof StockError ? 400 : 500).json({ error: e.message });
    }
  });

  /** Stock movement report (nhập – xuất – tồn) for a period. Query: from, to (YYYY-MM-DD), warehouseId. */
  app.get('/api/inventory/report', requirePerm('canViewInventory'), (req, res) => {
    const today = localDay();
    const to = isDate(req.query.to) ? String(req.query.to) : today;
    const from = isDate(req.query.from) ? String(req.query.from) : `${to.slice(0, 7)}-01`;
    if (from > to) return res.status(400).json({ error: 'Từ ngày phải trước đến ngày' });
    const rows = movementReport(dbStore, from, to, str(req.query.warehouseId, 80));
    const sum = (k: 'opening' | 'inQty' | 'outQty' | 'closing') => rows.reduce((s, r) => s + r[k], 0);
    const val = (k: 'opening' | 'inQty' | 'outQty' | 'closing') => rows.reduce((s, r) => s + r[k] * r.cost, 0);
    res.json({ from, to, rows, totals: { opening: sum('opening'), inQty: sum('inQty'), outQty: sum('outQty'), closing: sum('closing'), openingValue: val('opening'), closingValue: val('closing') } });
  });

  /** Stock card (thẻ kho). */
  app.get('/api/inventory/moves', requirePerm('canViewInventory'), (req, res) => {
    const { productId, lotId, type, from, to, warehouseId } = req.query as Record<string, string | undefined>;
    let rows = dbStore.stockMoves;
    if (warehouseId) rows = rows.filter(m => (m.warehouseId || MAIN_WAREHOUSE) === warehouseId);
    if (productId) rows = rows.filter(m => m.productId === productId);
    if (lotId) rows = rows.filter(m => m.lotId === lotId);
    if (type) rows = rows.filter(m => m.type === type);
    if (from) rows = rows.filter(m => localDay(new Date(m.at)) >= from);
    if (to) rows = rows.filter(m => localDay(new Date(m.at)) <= to);
    rows = [...rows].sort((a, b) => b.at.localeCompare(a.at));
    const p = pageOf(rows, req.query);
    res.json({ moves: p.page, total: p.total });
  });

  /** Lines of a finished-goods issue carry the order's current status (an order cancelled after the note shows as such). */
  const withOrderStatus = (v: InventoryVoucher): InventoryVoucher => (v.kind !== 'fg' || !v.lines.some(l => l.orderId) ? v : {
    ...v, lines: v.lines.map(l => (l.orderId ? { ...l, orderStatus: dbStore.orders.find(o => o.id === l.orderId)?.status } : l)),
  });

  app.get('/api/inventory/vouchers', requirePerm('canViewInventory'), (req, res) => {
    const rows = [...dbStore.inventoryVouchers].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const p = pageOf(rows, req.query);
    res.json({ vouchers: p.page.map(withOrderStatus), total: p.total });
  });

  /** Everything a printed voucher needs: company, both warehouses (name + address) and the unit of each line. */
  app.get('/api/inventory/vouchers/:id/print', requirePerm('canViewInventory'), (req, res) => {
    const v = dbStore.inventoryVouchers.find(x => x.id === req.params.id || x.code === req.params.id);
    if (!v) return res.status(404).json({ error: 'Không tìm thấy phiếu' });
    const all = warehouseList(dbStore.collections);
    const wh = (id?: string) => all.find(w => w.id === (id || MAIN_WAREHOUSE));
    res.json({
      voucher: withOrderStatus(v), seller: companyInfo(), from: wh(v.warehouseId), to: v.toWarehouseId ? wh(v.toWarehouseId) : undefined,
      units: Object.fromEntries(v.lines.map(l => [l.productId, l.unit || dbStore.products.find(p => p.id === l.productId)?.unit || ''])),
      ...(v.kind === 'fg' ? {
        form: fgFormInfo(),
        warehouses: Object.fromEntries(v.lines.filter(l => l.toWarehouseId).map(l => [l.toWarehouseId!, wh(l.toWarehouseId)?.name || l.toWarehouseId!])),
      } : {}),
    });
  });

  // ------------------------------------------------------------------ receipt (PN)
  app.post('/api/inventory/receipts', requirePerm('canManageInventory'), (req, res) => {
    try {
      const voucher = createReceipt(req.body || {}, actor(req));
      res.status(201).json({ success: true, voucher });
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  });

  // ------------------------------------------------------------------ issue (PX)
  app.post('/api/inventory/issues', requirePerm('canManageInventory'), (req, res) => {
    const b = req.body || {};
    const reason = (ISSUE_REASONS.includes(b.reason) ? b.reason : 'Xuất khác') as MoveType;
    const input = Array.isArray(b.lines) ? b.lines : [];
    if (!input.length) return res.status(400).json({ error: 'Phiếu xuất cần ít nhất 1 dòng hàng' });
    if (reason !== 'Xuất huỷ' && !str(b.note) && !str(b.partner) && !str(b.receiver)) return res.status(400).json({ error: 'Ghi rõ người nhận hoặc lý do xuất' });
    const code = nextVoucherCode('PX', dbStore.inventoryVouchers.map(v => v.code));
    try {
      const voucher = atomically(() => {
        let fromWh: string | undefined;
        const lines: VoucherLine[] = input.map((l: any, i: number) => {
          const qty = posInt(l.qty);
          if (!qty) throw new StockError(`Dòng ${i + 1}: số lượng phải > 0`);
          const src = dbStore.lots.find(x => x.id === String(l.lotId || ''));
          if (src && qcOf(src) !== 'Đạt' && !NONCONFORMING_ISSUES.includes(reason)) {
            throw new StockError(`Dòng ${i + 1}: lô ${src.lotNo} (${src.sku}) đang "${qcOf(src)}" — chỉ được xuất huỷ hoặc trả nhà cung cấp`);
          }
          if (src) fromWh ||= whOf(src);
          const lot = issueFromLot(dbStore, String(l.lotId || ''), qty, reason, { ref: code, by: actor(req), note: str(l.reason, 200) || str(b.note, 200) || str(b.partner, 200) });
          const p = dbStore.products.find(x => x.id === lot.productId);
          return { productId: lot.productId, sku: lot.sku, name: p?.name || lot.sku, lotId: lot.id, lotNo: lot.lotNo, expiryDate: lot.expiryDate, qty, cost: lot.cost ?? p?.cost, ...(str(l.reason, 200) ? { reason: str(l.reason, 200) } : {}) };
        });
        const v: InventoryVoucher = {
          id: `iv-${Date.now()}`, code, kind: 'out', reason, partner: str(b.partner, 200), note: str(b.note, 2000), ...voucherHeader(b), lines,
          ...(fromWh && fromWh !== MAIN_WAREHOUSE ? { warehouseId: fromWh } : {}), createdBy: actor(req), createdAt: new Date().toISOString(),
        };
        dbStore.inventoryVouchers.unshift(v);
        return v;
      });
      res.status(201).json({ success: true, voucher });
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  });

  // ------------------------------------------------------------------ stock count (KK)
  /** Body: { note, lines: [{ lotId, actualQty }] } — differences become adjustment moves. */
  app.post('/api/inventory/counts', requirePerm('canManageInventory'), (req, res) => {
    const b = req.body || {};
    const input = Array.isArray(b.lines) ? b.lines : [];
    if (!input.length) return res.status(400).json({ error: 'Phiếu kiểm kê cần ít nhất 1 lô' });
    const code = nextVoucherCode('KK', dbStore.inventoryVouchers.map(v => v.code));
    try {
      const voucher = atomically(() => {
        const lines: VoucherLine[] = [];
        const seen = new Set<string>();
        let countWh: string | undefined;
        for (const [i, l] of input.entries()) {
          const lot = dbStore.lots.find(x => x.id === l?.lotId);
          if (!lot) throw new StockError(`Dòng ${i + 1}: không tìm thấy lô`);
          if (seen.has(lot.id)) throw new StockError(`Dòng ${i + 1}: lô ${lot.lotNo} (${lot.sku}) bị nhập hai lần`);
          seen.add(lot.id);
          countWh ||= whOf(lot);
          const actual = Math.round(Number(l.actualQty));
          if (!Number.isFinite(actual) || actual < 0) throw new StockError(`Dòng ${i + 1} (${lot.lotNo}): số thực tế không hợp lệ`);
          const diff = actual - lot.qty;
          const why = str(l.reason, 200);
          const p = dbStore.products.find(x => x.id === lot.productId);
          // Every counted lot is recorded (the count sheet), not only the ones that differ.
          lines.push({ productId: lot.productId, sku: lot.sku, name: p?.name || lot.sku, lotId: lot.id, lotNo: lot.lotNo, expiryDate: lot.expiryDate, qty: diff, systemQty: lot.qty, actualQty: actual, cost: lot.cost ?? p?.cost, ...(why ? { reason: why } : {}) });
          const note = why || str(b.note, 200);
          if (diff > 0) receive(dbStore, { productId: lot.productId, lotNo: lot.lotNo, qty: diff, type: 'Điều chỉnh kiểm kê', ref: code, by: actor(req), note, warehouseId: lot.warehouseId });
          if (diff < 0) issueFromLot(dbStore, lot.id, -diff, 'Điều chỉnh kiểm kê', { ref: code, by: actor(req), note });
        }
        const v: InventoryVoucher = {
          id: `iv-${Date.now()}`, code, kind: 'count', reason: 'Điều chỉnh kiểm kê', note: str(b.note, 2000), ...voucherHeader(b), lines,
          ...(countWh && countWh !== MAIN_WAREHOUSE ? { warehouseId: countWh } : {}), createdBy: actor(req), createdAt: new Date().toISOString(),
        };
        dbStore.inventoryVouchers.unshift(v);
        return v;
      });
      res.status(201).json({ success: true, voucher });
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  });

  // ------------------------------------------------------------------ finished-goods catalogue (from PURE GLOBAL QMS)
  /**
   * A storekeeper may add a finished product made by the factory and correct its identity (SKU, name, unit,
   * barcode, category, pack size, expiry tracking) — e.g. from PURE GLOBAL QMS, so a QA-released batch goes
   * under the right product. Prices, cost and selling status stay with the catalogue managers (/api/products):
   * a product added here without a retail price is "Sắp ra mắt" until they price it.
   * Body: { sku, name, unit, category, barcode, packSize, trackExpiry, priceLE? }.
   */
  const SKU_RE = /^[A-Z0-9][A-Z0-9._/-]*$/;
  const identityOf = (b: any) => {
    const out: Partial<ProductRecord> = {};
    for (const k of ['sku', 'name', 'unit', 'category', 'barcode'] as const) {
      if (k in b) (out as any)[k] = str(b[k], k === 'name' ? 200 : 60) || '';
    }
    if (out.sku) out.sku = out.sku.toUpperCase();
    if ('packSize' in b) out.packSize = posInt(b.packSize) || undefined;
    if ('trackExpiry' in b) out.trackExpiry = b.trackExpiry !== false && b.trackExpiry !== 'false';
    return out;
  };
  const logCatalog = (req: Request, action: string, details: string) => recordAudit({
    userId: req.authUser?.id || '', userName: req.authUser?.name || '', role: req.authUser?.role || '',
    action, module: 'Sản phẩm', ip: req.ip, details,
  });

  app.post('/api/inventory/products', requirePerm('canManageProducts', 'canManageInventory'), (req, res) => {
    const b = req.body || {};
    const p = identityOf(b);
    if (!p.sku || !p.name) return res.status(400).json({ error: 'Cần mã SKU và tên sản phẩm' });
    if (!SKU_RE.test(p.sku)) return res.status(400).json({ error: 'Mã SKU chỉ gồm chữ không dấu, số và - _ . /' });
    if (dbStore.products.some(x => x.sku === p.sku)) return res.status(409).json({ error: `SKU ${p.sku} đã tồn tại` });
    const dup = barcodeTakenBy(p.barcode);
    if (dup) return res.status(409).json({ error: `Mã vạch ${p.barcode} đã gắn cho ${dup.sku} – ${dup.name}` });
    const le = Math.round(Number(b.priceLE));
    const priced = Number.isFinite(le) && le > 0;
    const rec: ProductRecord = {
      ...p,
      id: `prd-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      sku: p.sku, name: p.name,
      barcode: p.barcode || undefined,
      category: p.category || 'Khác',
      unit: p.unit || 'Chai',
      prices: priced ? { LE: le } : {},
      status: priced ? 'Đang bán' : 'Sắp ra mắt',
      stock: 0,
      createdAt: new Date().toISOString(),
    };
    dbStore.products.unshift(rec);
    logCatalog(req, 'PRODUCT_CREATE', `${rec.sku} – ${rec.name} (${rec.unit})${priced ? '' : ' · chưa có giá bán'}`);
    res.status(201).json({ success: true, product: rec });
  });

  app.put('/api/inventory/products/:id', requirePerm('canManageProducts', 'canManageInventory'), (req, res) => {
    const p = dbStore.products.find(x => x.id === req.params.id);
    if (!p) return res.status(404).json({ error: 'Không tìm thấy sản phẩm' });
    const patch = identityOf(req.body || {});
    if ('sku' in patch && !patch.sku) return res.status(400).json({ error: 'Cần mã SKU' });
    if ('name' in patch && !patch.name) return res.status(400).json({ error: 'Cần tên sản phẩm' });
    if ('unit' in patch && !patch.unit) delete patch.unit;
    if ('category' in patch && !patch.category) delete patch.category;
    if (patch.sku && patch.sku !== p.sku) {
      if (!SKU_RE.test(patch.sku)) return res.status(400).json({ error: 'Mã SKU chỉ gồm chữ không dấu, số và - _ . /' });
      if (dbStore.products.some(x => x.sku === patch.sku)) return res.status(409).json({ error: `SKU ${patch.sku} đã tồn tại` });
    }
    const dup = barcodeTakenBy(patch.barcode, p.id);
    if (dup) return res.status(409).json({ error: `Mã vạch ${patch.barcode} đã gắn cho ${dup.sku} – ${dup.name}` });
    // Stock and orders are counted in the unit: changing it once there is history would change what they mean.
    if (patch.unit && patch.unit !== p.unit && (dbStore.lots.some(l => l.productId === p.id) || dbStore.stockMoves.some(m => m.productId === p.id) ||
        dbStore.orders.some(o => o.items.some(i => i.productId === p.id)))) {
      return res.status(400).json({ error: `Sản phẩm ${p.sku} đã có tồn kho / đơn hàng theo đơn vị "${p.unit}" — không đổi đơn vị được` });
    }
    if ('barcode' in patch && !patch.barcode) patch.barcode = undefined;
    const before = `${p.sku} – ${p.name} (${p.unit})`;
    // Lots carry the SKU for display and trace: keep them in step.
    if (patch.sku && patch.sku !== p.sku) for (const l of dbStore.lots) if (l.productId === p.id) l.sku = patch.sku;
    Object.assign(p, patch, { updatedAt: new Date().toISOString() });
    logCatalog(req, 'PRODUCT_UPDATE', `${before} → ${p.sku} – ${p.name} (${p.unit})`);
    res.json({ success: true, product: p });
  });

  // ------------------------------------------------------------------ warehouses
  app.get('/api/inventory/warehouses', (_req, res) => {
    const list = warehouseList(dbStore.collections);
    const stock = new Map<string, { units: number; value: number }>();
    for (const l of dbStore.lots) {
      if (l.qty <= 0) continue;
      const s = stock.get(whOf(l)) || { units: 0, value: 0 };
      s.units += l.qty;
      s.value += l.qty * (l.cost ?? dbStore.products.find(p => p.id === l.productId)?.cost ?? 0);
      stock.set(whOf(l), s);
    }
    res.json({ warehouses: list.map(w => ({ ...w, ...(stock.get(w.id) || { units: 0, value: 0 }) })) });
  });

  /** Create / rename / deactivate a warehouse. Body: { id?, code, name, branchId, address, active }. */
  app.post('/api/inventory/warehouses', (req, res) => {
    const b = req.body || {};
    // A storekeeper may add a new warehouse (e.g. the factory warehouse, from PURE GLOBAL QMS); renaming or closing one stays with the admin.
    const mayCreate = !b.id && hasPerm(req.authUser?.role, 'canManageInventory');
    if (!isAdmin(req.authUser?.role) && !mayCreate) return res.status(403).json({ error: 'Chỉ Quản trị viên được sửa kho; Thủ kho chỉ được thêm kho mới' });
    const name = str(b.name, 120);
    if (!name) return res.status(400).json({ error: 'Cần tên kho' });
    const all = warehouseList(dbStore.collections);
    const id = str(b.id, 60);
    const code = (str(b.code, 30) || name).toUpperCase().replace(/\s+/g, '-');
    if (all.some(w => w.code === code && w.id !== id)) return res.status(409).json({ error: `Mã kho ${code} đã tồn tại` });
    if (id && !all.some(w => w.id === id)) return res.status(404).json({ error: 'Không tìm thấy kho' });
    if (id === MAIN_WAREHOUSE && b.active === false) return res.status(400).json({ error: 'Không thể ngừng kho chính' });
    if (id && b.active === false && dbStore.lots.some(l => whOf(l) === id && l.qty > 0)) {
      return res.status(400).json({ error: 'Kho còn hàng — chuyển hết hàng sang kho khác trước khi ngừng sử dụng' });
    }
    const rec: WarehouseRecord = { id: id || `wh-${Date.now().toString(36)}`, code, name, branchId: str(b.branchId, 60), address: str(b.address, 300), active: b.active !== false };
    dbStore.collections.warehouses = [...all.filter(w => w.id !== rec.id), rec];
    res.json({ success: true, warehouse: rec });
  });

  // ------------------------------------------------------------------ transfer (CK)
  /** Body: { toWarehouseId, note, lines: [{ lotId, qty }] } — lots keep number, dates and cost. */
  app.post('/api/inventory/transfers', requirePerm('canManageInventory'), (req, res) => {
    const b = req.body || {};
    const input = Array.isArray(b.lines) ? b.lines : [];
    if (!input.length) return res.status(400).json({ error: 'Phiếu chuyển kho cần ít nhất 1 lô' });
    try {
      const to = activeWarehouse(b.toWarehouseId);
      const code = nextVoucherCode('CK', dbStore.inventoryVouchers.map(v => v.code));
      const voucher = atomically(() => {
        const lines: VoucherLine[] = [];
        let fromWh: string | undefined;
        for (const [i, l] of input.entries()) {
          const qty = posInt(l?.qty);
          if (!qty) throw new StockError(`Dòng ${i + 1}: số lượng phải > 0`);
          const src = dbStore.lots.find(x => x.id === l?.lotId);
          if (!src) throw new StockError(`Dòng ${i + 1}: không tìm thấy lô`);
          if (fromWh && whOf(src) !== fromWh) throw new StockError('Một phiếu chuyển chỉ lấy hàng từ một kho');
          fromWh = whOf(src);
          transferLot(dbStore, src.id, qty, to, { ref: code, by: actor(req), note: str(b.note, 200) });
          const p = dbStore.products.find(x => x.id === src.productId);
          lines.push({ productId: src.productId, sku: src.sku, name: p?.name || src.sku, lotId: src.id, lotNo: src.lotNo, expiryDate: src.expiryDate, qty, cost: src.cost });
        }
        const t = b.transport || {};
        const transport = { order: str(t.order, 200), driver: str(t.driver, 120), driverPhone: str(t.driverPhone, 30), vehicle: str(t.vehicle, 60), receiver: str(t.receiver, 120) };
        const hasTransport = Object.values(transport).some(Boolean);
        const v: InventoryVoucher = {
          id: `iv-${Date.now()}`, code, kind: 'transfer', reason: 'Xuất chuyển kho', note: str(b.note, 2000), lines,
          warehouseId: fromWh, toWarehouseId: to, createdBy: actor(req), createdAt: new Date().toISOString(),
          ...(hasTransport ? { transport: JSON.parse(JSON.stringify(transport)) } : {}),
        };
        dbStore.inventoryVouchers.unshift(v);
        return v;
      });
      res.status(201).json({ success: true, voucher });
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  });

  // ------------------------------------------------------------------ finished-goods issue (PXK, form QR04.003D)
  /**
   * Phiếu xuất kho kiêm lệnh xuất kho: finished goods leave one warehouse (normally the factory).
   * Each line either goes to another warehouse (toWarehouseId → a transfer: the lot keeps its number,
   * dates, cost and QC status) or is delivered / issued out (stock is deducted, "Xuất khác").
   * One note may mix both ("Giao hàng Con Cưng + gửi về kho"). Only QC-released ("Đạt"), unexpired lots.
   * Goods for a customer go through a sales order issued from this warehouse: { orderId } lines print the
   * lots the order already took (FEFO, when it was confirmed) and do not take stock again — so the debt,
   * invoice and recall trace stay on the order.
   * The packing spec (units per carton, from PURE GLOBAL QMS) is copied onto each line.
   * Body: { warehouseId?, receiver, issueReason, vehicle, issuedAt, note, lines: [{ lotId, qty, toWarehouseId?, note? } | { orderId, note? }] }.
   */
  /** Sales orders that can go on a finished-goods issue from this warehouse: confirmed, stock taken, not yet on a PXK. */
  const ORDER_ON_NOTE: string[] = ['Đã xác nhận', 'Đang giao', 'Đã giao'];
  const onFgNote = () => new Map(dbStore.inventoryVouchers.filter(v => v.kind === 'fg').flatMap(v => v.lines.filter(l => l.orderId).map(l => [l.orderId!, v.code] as const)));
  app.get('/api/inventory/fg-issues/orders', requirePerm('canManageInventory'), (req, res) => {
    const wh = str(req.query.warehouseId, 80) || MAIN_WAREHOUSE;
    const used = onFgNote();
    const waiting = dbStore.orders.filter(o => ORDER_ON_NOTE.includes(o.status) && o.lotAllocations?.length && !used.has(o.id));
    // Orders waiting in other warehouses: lets the form say "N đơn đang chờ ở Kho chính" instead of an empty list.
    const elsewhere = new Map<string, number>();
    for (const o of waiting) { const w = o.warehouseId || MAIN_WAREHOUSE; if (w !== wh) elsewhere.set(w, (elsewhere.get(w) || 0) + 1); }
    const orders = waiting
      .filter(o => (o.warehouseId || MAIN_WAREHOUSE) === wh)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 200)
      .map(o => ({
        id: o.id, code: o.code, customerName: o.customerName, status: o.status, createdAt: o.createdAt,
        lots: o.lotAllocations!.map(a => {
          const p = dbStore.products.find(x => x.id === a.productId);
          return { productId: a.productId, name: p?.name || a.productId, unit: p?.unit || '', packSize: p?.packSize, lotNo: a.lotNo, qty: a.qty };
        }),
      }));
    res.json({ orders, elsewhere: [...elsewhere].map(([warehouseId, count]) => ({ warehouseId, count })) });
  });

  app.post('/api/inventory/fg-issues', requirePerm('canManageInventory'), (req, res) => {
    const b = req.body || {};
    const input = Array.isArray(b.lines) ? b.lines : [];
    if (!input.length) return res.status(400).json({ error: 'Phiếu xuất cần ít nhất 1 lô' });
    const issueReason = str(b.issueReason, 300);
    if (!issueReason) return res.status(400).json({ error: 'Ghi rõ lý do xuất' });
    const issuedAt = str(b.issuedAt, 40);
    if (issuedAt && Number.isNaN(Date.parse(issuedAt))) return res.status(400).json({ error: 'Thời gian xuất không hợp lệ' });
    const day = localDay();
    try {
      const code = nextFgCode(dbStore.inventoryVouchers.map(v => v.code), fgCodeStart());
      const voucher = atomically(() => {
        const lines: VoucherLine[] = [];
        let fromWh: string | undefined = b.warehouseId ? activeWarehouse(b.warehouseId) : undefined;
        const by = actor(req);
        const used = onFgNote();
        const seenOrders = new Set<string>();
        for (const [i, l] of input.entries()) {
          const row = `Dòng ${i + 1}`;
          if (l?.orderId) {
            const o = dbStore.orders.find(x => x.id === String(l.orderId));
            if (!o) throw new StockError(`${row}: không tìm thấy đơn hàng`);
            if (seenOrders.has(o.id)) throw new StockError(`${row}: đơn ${o.code} bị chọn hai lần`);
            seenOrders.add(o.id);
            if (used.has(o.id)) throw new StockError(`${row}: đơn ${o.code} đã có trên phiếu ${used.get(o.id)}`);
            if (!ORDER_ON_NOTE.includes(o.status) || !o.lotAllocations?.length) throw new StockError(`${row}: đơn ${o.code} đang "${o.status}" — chỉ đơn đã xác nhận (đã trừ kho) mới lên phiếu xuất`);
            const ow = o.warehouseId || MAIN_WAREHOUSE;
            if (fromWh && ow !== fromWh) throw new StockError(`${row}: đơn ${o.code} xuất từ kho khác — đổi kho xuất của đơn thành kho này trước`);
            fromWh = ow;
            const lineNote = str(l.note, 200);
            for (const a of o.lotAllocations) {
              const p = dbStore.products.find(x => x.id === a.productId);
              lines.push({
                productId: a.productId, sku: p?.sku || a.productId, name: p?.name || a.productId, lotId: a.lotId, lotNo: a.lotNo, expiryDate: a.expiryDate, qty: a.qty, cost: a.unitCost,
                unit: p?.unit, ...(p?.packSize ? { packSize: p.packSize } : {}), orderId: o.id, orderCode: o.code, customerName: o.customerName, ...(lineNote ? { reason: lineNote } : {}),
              });
            }
            continue;
          }
          const qty = posInt(l?.qty);
          if (!qty) throw new StockError(`${row}: số lượng phải > 0`);
          const src = dbStore.lots.find(x => x.id === l?.lotId);
          if (!src) throw new StockError(`${row}: không tìm thấy lô`);
          if (fromWh && whOf(src) !== fromWh) throw new StockError('Một phiếu chỉ xuất hàng từ một kho');
          fromWh = whOf(src);
          if (qcOf(src) !== 'Đạt') throw new StockError(`${row}: lô ${src.lotNo} (${src.sku}) đang "${qcOf(src)}" — chỉ thành phẩm QA đã duyệt Đạt mới được xuất`);
          if (src.expiryDate && src.expiryDate < day) throw new StockError(`${row}: lô ${src.lotNo} (${src.sku}) đã hết hạn`);
          const p = dbStore.products.find(x => x.id === src.productId);
          const lineNote = str(l.note, 200);
          const m = { ref: code, by, note: [issueReason, lineNote].filter(Boolean).join(' · ').slice(0, 200) };
          let to: string | undefined;
          if (l.toWarehouseId) {
            to = activeWarehouse(l.toWarehouseId);
            if (to === fromWh) throw new StockError(`${row}: kho nhận trùng kho xuất`);
            transferLot(dbStore, src.id, qty, to, m);
          } else {
            issueFromLot(dbStore, src.id, qty, 'Xuất khác', m);
          }
          lines.push({
            productId: src.productId, sku: src.sku, name: p?.name || src.sku, lotId: src.id, lotNo: src.lotNo, expiryDate: src.expiryDate, qty, cost: src.cost ?? p?.cost,
            unit: p?.unit, ...(p?.packSize ? { packSize: p.packSize } : {}), ...(to ? { toWarehouseId: to } : {}), ...(lineNote ? { reason: lineNote } : {}),
          });
        }
        const dests = [...new Set(lines.map(l => l.toWarehouseId || ''))];
        const vehicle = str(b.vehicle, 60);
        const v: InventoryVoucher = {
          id: `iv-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`, code, kind: 'fg',
          reason: dests.every(Boolean) ? 'Xuất chuyển kho' : lines.every(l => l.orderId) ? 'Xuất bán' : 'Xuất khác', issueReason,
          receiver: str(b.receiver, 120), note: str(b.note, 2000), lines,
          ...(fromWh && fromWh !== MAIN_WAREHOUSE ? { warehouseId: fromWh } : {}),
          ...(dests.length === 1 && dests[0] ? { toWarehouseId: dests[0] } : {}),
          ...(vehicle ? { transport: { vehicle } } : {}),
          issuedAt: issuedAt ? new Date(issuedAt).toISOString() : new Date().toISOString(),
          createdBy: by, createdAt: new Date().toISOString(),
        };
        dbStore.inventoryVouchers.unshift(v);
        return v;
      });
      res.status(201).json({ success: true, voucher });
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  });

  // ------------------------------------------------------------------ reorder + purchase orders
  app.get('/api/inventory/reorder', requirePerm('canViewInventory'), (_req, res) => {
    res.json({ rows: reorderSuggestions(dbStore, incomingByProduct()) });
  });

  app.get('/api/purchase-orders', requirePerm('canViewInventory'), (req, res) => {
    const { status } = req.query as Record<string, string | undefined>;
    let rows = [...purchaseOrders()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    if (status === 'open') rows = rows.filter(isOpenPo);
    else if (status) rows = rows.filter(r => r.status === status);
    const p = pageOf(rows, req.query);
    res.json({ purchaseOrders: p.page, total: p.total });
  });

  /** Body: { supplier, warehouseId, expectedDate, note, lines: [{ productId, qty, cost }] }. */
  app.post('/api/purchase-orders', requirePerm('canManageInventory'), (req, res) => {
    const b = req.body || {};
    const supplier = str(b.supplier, 200);
    if (!supplier) return res.status(400).json({ error: 'Cần tên nhà cung cấp' });
    const input = Array.isArray(b.lines) ? b.lines : [];
    const lines: PurchaseOrder['lines'] = [];
    for (const [i, l] of input.entries()) {
      const p = dbStore.products.find(x => x.id === l?.productId);
      const qty = posInt(l?.qty);
      if (!p || !qty) return res.status(400).json({ error: `Dòng ${i + 1}: chọn sản phẩm và số lượng > 0` });
      const cost = Number(l.cost) >= 0 && l.cost !== '' && l.cost != null ? Math.round(Number(l.cost)) : p.cost;
      const same = lines.find(x => x.productId === p.id);
      if (same) same.qty += qty;
      else lines.push({ productId: p.id, sku: p.sku, name: p.name, unit: p.unit, qty, cost, receivedQty: 0 });
    }
    if (!lines.length) return res.status(400).json({ error: 'Đơn đặt hàng cần ít nhất 1 sản phẩm' });
    let warehouseId: string;
    try { warehouseId = activeWarehouse(b.warehouseId); } catch (e: any) { return res.status(400).json({ error: e.message }); }
    const po: PurchaseOrder = {
      id: `po-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      code: nextVoucherCode('PO', purchaseOrders().map(x => x.code)),
      supplier, warehouseId, status: 'Đã đặt', expectedDate: isDate(b.expectedDate) ? b.expectedDate : undefined, note: str(b.note, 2000),
      lines, receipts: [], total: lines.reduce((s, l) => s + l.qty * (l.cost || 0), 0),
      createdBy: actor(req), createdAt: new Date().toISOString(),
    };
    purchaseOrders().unshift(po);
    res.status(201).json({ success: true, purchaseOrder: po });
  });

  /** Receive goods against a PO → a PN voucher. Body: { note, lines: [{ productId, qty, lotNo, mfgDate, expiryDate, cost }] }. */
  app.post('/api/purchase-orders/:id/receive', requirePerm('canManageInventory'), (req, res) => {
    const po = purchaseOrders().find(x => x.id === req.params.id);
    if (!po) return res.status(404).json({ error: 'Không tìm thấy đơn đặt hàng' });
    if (!isOpenPo(po)) return res.status(400).json({ error: `Đơn đặt hàng đang "${po.status}"` });
    const input = (Array.isArray(req.body?.lines) ? req.body.lines : []).filter((l: any) => posInt(l?.qty));
    for (const l of input) {
      const pl = po.lines.find(x => x.productId === l.productId);
      if (!pl) return res.status(400).json({ error: 'Sản phẩm không có trong đơn đặt hàng' });
    }
    try {
      const voucher = createReceipt({
        ...voucherHeader(req.body || {}),
        reason: 'Nhập mua', partner: po.supplier, warehouseId: po.warehouseId, note: str(req.body?.note, 2000) || `Nhận hàng ${po.code}`,
        lines: input.map((l: any) => ({ ...l, cost: l.cost ?? po.lines.find(x => x.productId === l.productId)?.cost })),
      }, actor(req), { purchaseOrderId: po.id });
      for (const l of voucher.lines) {
        const pl = po.lines.find(x => x.productId === l.productId)!;
        pl.receivedQty += l.qty;
      }
      po.receipts.push(voucher.code);
      po.status = po.lines.every(l => l.receivedQty >= l.qty) ? 'Đã nhận' : 'Nhận một phần';
      po.updatedAt = new Date().toISOString();
      res.status(201).json({ success: true, purchaseOrder: po, voucher });
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  });

  /** Cancel what has not arrived yet (or close a partly received PO). */
  app.post('/api/purchase-orders/:id/cancel', requirePerm('canManageInventory'), (req, res) => {
    const po = purchaseOrders().find(x => x.id === req.params.id);
    if (!po) return res.status(404).json({ error: 'Không tìm thấy đơn đặt hàng' });
    if (!isOpenPo(po)) return res.status(400).json({ error: `Đơn đặt hàng đang "${po.status}"` });
    po.status = po.receipts.length ? 'Đã nhận' : 'Đã huỷ';
    po.note = [po.note, `${po.receipts.length ? 'Đóng đơn (không chờ phần còn lại)' : 'Huỷ'}: ${str(req.body?.reason, 300) || '—'}`].filter(Boolean).join('\n');
    po.updatedAt = new Date().toISOString();
    res.json({ success: true, purchaseOrder: po });
  });
}
