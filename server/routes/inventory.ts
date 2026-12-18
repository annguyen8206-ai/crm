import type { Express, Request } from 'express';
import { dbStore } from '../store';
import { requirePerm, isAdmin, hasPerm } from '../rbac';
import { companyInfo } from '../brand';
import { pageOf } from '../http-util';
import {
  RECEIPT_REASONS, ISSUE_REASONS, StockError, receive, issueFromLot, stockSummary, lotView, nextVoucherCode,
  localDay, fefo, transferLot, warehouseList, whOf, reorderSuggestions, MAIN_WAREHOUSE,
  type InventoryVoucher, type MoveType, type VoucherLine, type WarehouseRecord,
} from '../inventory';

const actor = (req: Request) => req.authUser?.name || 'Hệ thống';
const isDate = (s: unknown) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const str = (v: unknown, max = 500) => (v == null ? undefined : String(v).trim().slice(0, max) || undefined);
const posInt = (v: unknown) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n > 0 ? n : 0; };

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
      const lot = receive(dbStore, {
        productId: p.id, lotNo: String(l.lotNo), qty: posInt(l.qty), mfgDate: isDate(l.mfgDate) ? l.mfgDate : undefined,
        expiryDate: p.trackExpiry !== false && isDate(l.expiryDate) ? l.expiryDate : undefined, cost,
        type: reason, ref: code, by, note: str(b.partner, 200), warehouseId,
      });
      return { productId: p.id, sku: p.sku, name: p.name, lotId: lot.id, lotNo: lot.lotNo, expiryDate: lot.expiryDate, qty: posInt(l.qty), cost };
    });
    const v: InventoryVoucher = {
      id: `iv-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`, code, kind: 'in', reason, partner: str(b.partner, 200), note: str(b.note, 2000),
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
        expiredLots: live.filter(l => l.status === 'Hết hạn').length,
        expiredUnits: live.filter(l => l.status === 'Hết hạn').reduce((s, l) => s + l.qty, 0),
      },
    });
  });

  app.get('/api/inventory/lots', requirePerm('canViewInventory'), (req, res) => {
    const { productId, status, includeEmpty, warehouseId } = req.query as Record<string, string | undefined>;
    const today = localDay();
    let rows = dbStore.lots
      .filter(l => (includeEmpty === 'true' || l.qty > 0) && (!productId || l.productId === productId) && (!warehouseId || whOf(l) === warehouseId))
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

  app.get('/api/inventory/vouchers', requirePerm('canViewInventory'), (req, res) => {
    const rows = [...dbStore.inventoryVouchers].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const p = pageOf(rows, req.query);
    res.json({ vouchers: p.page, total: p.total });
  });

  /** Everything a printed voucher needs: company, both warehouses (name + address) and the unit of each line. */
  app.get('/api/inventory/vouchers/:id/print', requirePerm('canViewInventory'), (req, res) => {
    const v = dbStore.inventoryVouchers.find(x => x.id === req.params.id || x.code === req.params.id);
    if (!v) return res.status(404).json({ error: 'Không tìm thấy phiếu' });
    const all = warehouseList(dbStore.collections);
    const wh = (id?: string) => all.find(w => w.id === (id || MAIN_WAREHOUSE));
    res.json({
      voucher: v, seller: companyInfo(), from: wh(v.warehouseId), to: v.toWarehouseId ? wh(v.toWarehouseId) : undefined,
      units: Object.fromEntries(v.lines.map(l => [l.productId, dbStore.products.find(p => p.id === l.productId)?.unit || ''])),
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
    if (reason !== 'Xuất huỷ' && !str(b.note) && !str(b.partner)) return res.status(400).json({ error: 'Ghi rõ người nhận hoặc lý do xuất' });
    const code = nextVoucherCode('PX', dbStore.inventoryVouchers.map(v => v.code));
    try {
      const voucher = atomically(() => {
        const lines: VoucherLine[] = input.map((l: any, i: number) => {
          const qty = posInt(l.qty);
          if (!qty) throw new StockError(`Dòng ${i + 1}: số lượng phải > 0`);
          const lot = issueFromLot(dbStore, String(l.lotId || ''), qty, reason, { ref: code, by: actor(req), note: str(b.note, 200) || str(b.partner, 200) });
          const p = dbStore.products.find(x => x.id === lot.productId);
          return { productId: lot.productId, sku: lot.sku, name: p?.name || lot.sku, lotId: lot.id, lotNo: lot.lotNo, expiryDate: lot.expiryDate, qty };
        });
        const v: InventoryVoucher = { id: `iv-${Date.now()}`, code, kind: 'out', reason, partner: str(b.partner, 200), note: str(b.note, 2000), lines, createdBy: actor(req), createdAt: new Date().toISOString() };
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
        for (const [i, l] of input.entries()) {
          const lot = dbStore.lots.find(x => x.id === l?.lotId);
          if (!lot) throw new StockError(`Dòng ${i + 1}: không tìm thấy lô`);
          const actual = Math.round(Number(l.actualQty));
          if (!Number.isFinite(actual) || actual < 0) throw new StockError(`Dòng ${i + 1} (${lot.lotNo}): số thực tế không hợp lệ`);
          const diff = actual - lot.qty;
          const p = dbStore.products.find(x => x.id === lot.productId);
          lines.push({ productId: lot.productId, sku: lot.sku, name: p?.name || lot.sku, lotId: lot.id, lotNo: lot.lotNo, expiryDate: lot.expiryDate, qty: diff, systemQty: lot.qty });
          if (diff > 0) receive(dbStore, { productId: lot.productId, lotNo: lot.lotNo, qty: diff, type: 'Điều chỉnh kiểm kê', ref: code, by: actor(req), note: str(b.note, 200), warehouseId: lot.warehouseId });
          if (diff < 0) issueFromLot(dbStore, lot.id, -diff, 'Điều chỉnh kiểm kê', { ref: code, by: actor(req), note: str(b.note, 200) });
        }
        const v: InventoryVoucher = { id: `iv-${Date.now()}`, code, kind: 'count', reason: 'Điều chỉnh kiểm kê', note: str(b.note, 2000), lines, createdBy: actor(req), createdAt: new Date().toISOString() };
        dbStore.inventoryVouchers.unshift(v);
        return v;
      });
      res.status(201).json({ success: true, voucher });
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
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
