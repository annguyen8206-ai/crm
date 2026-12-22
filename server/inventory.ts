/**
 * Warehouse stock by LOT with expiry dates (quản lý xuất nhập kho & date).
 *
 * - Every unit in stock belongs to a lot: lot number, manufacture date (NSX),
 *   expiry date (HSD, optional for products that don't expire, e.g. diffusers).
 * - Every change is a StockMove (the stock card / thẻ kho). Product.stock is kept
 *   as the derived total so the rest of the app keeps working.
 * - Sales are issued FEFO: earliest expiry first; expired lots are never sold.
 * - Each order remembers which lots it took (lot traceability for complaints
 *   and recalls); cancelling or returning puts the goods back into those lots.
 *
 * Pure-ish functions that mutate the store passed in — routes own persistence.
 */
import type { OrderRecord, ProductRecord } from './commerce-types';
import { dayOf, codeDay } from './dates';

export type MoveType =
  | 'Nhập mua' | 'Nhập trả hàng' | 'Nhập khác' | 'Tồn đầu kỳ'
  | 'Xuất bán' | 'Xuất huỷ' | 'Xuất mẫu / tặng' | 'Xuất trả NCC' | 'Xuất khác'
  | 'Hoàn kho huỷ đơn' | 'Điều chỉnh kiểm kê'
  | 'Xuất chuyển kho' | 'Nhập chuyển kho';

/**
 * Warehouses (kho). Lots without a warehouseId belong to the main warehouse, so
 * data from before multi-warehouse keeps working unchanged.
 */
export const MAIN_WAREHOUSE = 'MAIN';
export interface WarehouseRecord { id: string; code: string; name: string; branchId?: string; address?: string; active?: boolean }
export const whOf = (l: { warehouseId?: string }) => l.warehouseId || MAIN_WAREHOUSE;
export function warehouseList(collections: Record<string, unknown[]>): WarehouseRecord[] {
  const list = ((collections.warehouses || []) as WarehouseRecord[]).filter(w => w && w.id);
  return list.some(w => w.id === MAIN_WAREHOUSE) ? list : [{ id: MAIN_WAREHOUSE, code: 'KHO-CHINH', name: 'Kho chính', active: true }, ...list];
}

export const RECEIPT_REASONS: MoveType[] = ['Nhập mua', 'Nhập trả hàng', 'Nhập khác'];
export const ISSUE_REASONS: MoveType[] = ['Xuất huỷ', 'Xuất mẫu / tặng', 'Xuất trả NCC', 'Xuất khác'];
/** Issues allowed from a lot that QC has not released (non-conforming goods only leave to be destroyed or returned). */
export const NONCONFORMING_ISSUES: MoveType[] = ['Xuất huỷ', 'Xuất trả NCC'];

export interface LotRecord {
  id: string;
  productId: string;
  sku: string;
  lotNo: string;
  mfgDate?: string;        // YYYY-MM-DD
  expiryDate?: string;     // YYYY-MM-DD; none = does not expire
  qty: number;             // on hand
  receivedAt: string;      // ISO
  cost?: number;           // unit cost of this lot
  warehouseId?: string;    // undefined = MAIN_WAREHOUSE
  /** Quality status (ISO 9001 §8.6/8.7, ISO 22000 §8.9): only 'Đạt' lots may be sold. Undefined = 'Đạt' (data before QC tracking). */
  qcStatus?: QcStatus;
  /** Storage location / bin (vị trí kệ – ô), e.g. "A-02-03". */
  location?: string;
  /** History of status / location changes, newest last. */
  statusLog?: Array<{ at: string; by?: string; from?: QcStatus; to?: QcStatus; location?: string; note?: string }>;
}

/** Lot quality status: incoming inspection (chờ kiểm), released (đạt), on hold / recalled (tạm giữ), rejected (không đạt). */
export const QC_STATUSES = ['Chờ kiểm', 'Đạt', 'Tạm giữ', 'Không đạt'] as const;
export type QcStatus = typeof QC_STATUSES[number];
export const qcOf = (l: Pick<LotRecord, 'qcStatus'>): QcStatus => l.qcStatus || 'Đạt';
/** May this lot be sold / issued to customers today? In stock, released by QC, not expired. */
export const isUsable = (l: LotRecord, today: string) => l.qty > 0 && qcOf(l) === 'Đạt' && !(l.expiryDate && l.expiryDate < today);

export interface StockMove {
  id: string;
  at: string;              // ISO
  type: MoveType;
  productId: string;
  sku: string;
  lotId: string;
  lotNo: string;
  expiryDate?: string;
  qty: number;             // + in, − out
  balanceAfter: number;    // product total after the move
  ref?: string;            // voucher code (PN-/PX-/KK-/CK-) or order code (DH-)
  by?: string;
  note?: string;
  warehouseId?: string;
}

export interface VoucherLine {
  productId: string; sku: string; name: string; lotId: string; lotNo: string; expiryDate?: string; qty: number; cost?: number;
  systemQty?: number;       // count: book quantity
  actualQty?: number;       // count: counted quantity
  reason?: string;          // count: cause of the difference; issue: per-line note
  qcStatus?: QcStatus;      // receipt: result of the incoming inspection
  location?: string;        // receipt: where it was put away
  docQty?: number;          // receipt: quantity on the supplier's document (theo chứng từ)
  /** Finished-goods issue: units per carton (quy cách đóng thùng) of the product — synced from PURE GLOBAL QMS — when the note was made. */
  packSize?: number;
  unit?: string;            // finished-goods issue: unit at the time of issue
  toWarehouseId?: string;   // finished-goods issue: this line goes to that warehouse (a transfer); none = delivered / issued out
  /** Finished-goods issue: goods of a sales order — the order already took them from stock (FEFO), the note only prints its lots. */
  orderId?: string;
  orderCode?: string;
  customerName?: string;
  /** Read-only, added when the voucher is read: the order's status now (e.g. "Đã huỷ" after the note was printed). */
  orderStatus?: string;
}
export interface InventoryVoucher {
  id: string;
  code: string;            // PN-261118-01 (nhập), PX-… (xuất), KK-… (kiểm kê), CK-… (chuyển kho), PXK026049 (xuất kho thành phẩm)
  /** fg = finished-goods issue from the factory (phiếu xuất kho kiêm lệnh xuất kho, QR04.003D): lines delivered out and / or sent to another warehouse. */
  kind: 'in' | 'out' | 'count' | 'transfer' | 'fg';
  warehouseId?: string;    // source (out/transfer) or target (in/count)
  toWarehouseId?: string;  // transfer target
  purchaseOrderId?: string;
  reason: MoveType;
  partner?: string;        // supplier / recipient
  note?: string;
  /** Transfer only: who carries the goods — printed on the internal transfer note (phiếu xuất kho kiêm vận chuyển nội bộ). */
  transport?: { order?: string; driver?: string; driverPhone?: string; vehicle?: string; receiver?: string };
  /** Supplier invoice / delivery note / decision number the voucher is based on (căn cứ chứng từ số). */
  docRef?: string;
  docDate?: string;
  /** Receipt: who delivered the goods; issue: who took them; count: count team. */
  deliverer?: string;
  receiver?: string;
  department?: string;
  counters?: string;
  /** Receipt: who did the incoming inspection, and their conclusion. */
  qcBy?: string;
  qcNote?: string;
  /** Finished-goods issue: reason as written on the note (VD "Giao hàng Con Cưng + gửi về kho") and the time of issue. */
  issueReason?: string;
  issuedAt?: string;
  lines: VoucherLine[];
  createdBy?: string;
  createdAt: string;
}

export interface OrderLotAllocation { productId: string; lotId: string; lotNo: string; expiryDate?: string; qty: number; unitCost?: number }

export interface InventoryStore {
  products: ProductRecord[];
  lots: LotRecord[];
  stockMoves: StockMove[];
  inventoryVouchers: InventoryVoucher[];
}

export const EXPIRY_WARNING_DAYS = Number(process.env.EXPIRY_WARNING_DAYS || 90);
const DAY = 86_400_000;

export const localDay = (d = new Date()) => dayOf(d);
export const daysUntil = (ymd: string, today: string) =>
  Math.round((Date.parse(`${ymd}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY);

export type ExpiryStatus = 'Hết hạn' | 'Cận date' | 'Còn hạn' | 'Không hạn';
export function expiryStatus(lot: Pick<LotRecord, 'expiryDate'>, today: string, warnDays = EXPIRY_WARNING_DAYS): ExpiryStatus {
  if (!lot.expiryDate) return 'Không hạn';
  const d = daysUntil(lot.expiryDate, today);
  return d < 0 ? 'Hết hạn' : d <= warnDays ? 'Cận date' : 'Còn hạn';
}
const warnDaysOf = (p?: ProductRecord) => p?.expiryWarningDays || EXPIRY_WARNING_DAYS;

/** Earliest expiry first; lots without expiry last; then oldest receipt. */
export const fefo = (a: LotRecord, b: LotRecord) =>
  (a.expiryDate || '9999-12-31').localeCompare(b.expiryDate || '9999-12-31') || a.receivedAt.localeCompare(b.receivedAt);

let seq = 0;
const uid = (p: string) => `${p}-${Date.now().toString(36)}${(seq++ % 1296).toString(36).padStart(2, '0')}`;

export function productTotal(store: InventoryStore, productId: string): number {
  return store.lots.filter(l => l.productId === productId).reduce((s, l) => s + l.qty, 0);
}
/** Quantity that may be sold today (not expired), optionally in one warehouse. */
export function sellableQty(store: InventoryStore, productId: string, today = localDay(), warehouseId?: string): number {
  return store.lots.filter(l => l.productId === productId && isUsable(l, today) && (!warehouseId || whOf(l) === warehouseId))
    .reduce((s, l) => s + l.qty, 0);
}
function syncProductStock(store: InventoryStore, productId: string): number {
  const total = productTotal(store, productId);
  const p = store.products.find(x => x.id === productId);
  if (p) p.stock = total;
  return total;
}

function move(store: InventoryStore, lot: LotRecord, type: MoveType, qty: number, m: { ref?: string; by?: string; note?: string; at?: string }): StockMove {
  const rec: StockMove = {
    id: uid('mv'), at: m.at || new Date().toISOString(), type, productId: lot.productId, sku: lot.sku,
    lotId: lot.id, lotNo: lot.lotNo, expiryDate: lot.expiryDate, qty,
    balanceAfter: syncProductStock(store, lot.productId), ref: m.ref, by: m.by, note: m.note,
    warehouseId: lot.warehouseId,
  };
  store.stockMoves.push(rec);
  return rec;
}

/** Lot numbers compare without regard to case or surrounding spaces. */
export const lotKey = (lotNo: string) => lotNo.trim().toUpperCase();

/** Find-or-create the lot (same product + lot number) and add stock to it. */
export function receive(store: InventoryStore, input: {
  productId: string; lotNo: string; qty: number; mfgDate?: string; expiryDate?: string; cost?: number;
  type: MoveType; ref?: string; by?: string; note?: string; at?: string; warehouseId?: string;
  /** Quality status of a NEW lot (an existing lot keeps its own); location fills an empty one. */
  qcStatus?: QcStatus; location?: string;
}): LotRecord {
  const p = store.products.find(x => x.id === input.productId);
  if (!p) throw new Error(`Không tìm thấy sản phẩm ${input.productId}`);
  // The lot number is kept as printed on the product (e.g. "0124/Drt/PUR", as in PURE GLOBAL QMS);
  // it is matched without regard to case, so "0124/DRT/PUR" is the same lot.
  const lotNo = input.lotNo.trim();
  const key = lotKey(lotNo);
  const wh = input.warehouseId || MAIN_WAREHOUSE;
  // The same lot number of a product must carry one expiry date, in every warehouse.
  const sameNo = store.lots.find(l => l.productId === p.id && lotKey(l.lotNo) === key && l.expiryDate);
  if (sameNo && input.expiryDate && sameNo.expiryDate !== input.expiryDate) {
    throw new Error(`Lô ${lotNo} của ${p.sku} đã có HSD ${sameNo.expiryDate}, khác ${input.expiryDate}`);
  }
  let lot = store.lots.find(l => l.productId === p.id && lotKey(l.lotNo) === key && whOf(l) === wh);
  if (!lot) {
    lot = {
      id: uid('lot'), productId: p.id, sku: p.sku, lotNo, mfgDate: input.mfgDate, expiryDate: input.expiryDate ?? sameNo?.expiryDate,
      qty: 0, receivedAt: input.at || new Date().toISOString(), cost: input.cost,
      ...(wh !== MAIN_WAREHOUSE ? { warehouseId: wh } : {}),
      ...(input.qcStatus && input.qcStatus !== 'Đạt' ? { qcStatus: input.qcStatus } : {}),
      ...(input.location ? { location: input.location } : {}),
    };
    store.lots.push(lot);
  } else if (input.cost != null && input.qty > 0) {
    // Weighted-average the lot cost when more of the same lot arrives at a new price.
    const before = Math.max(0, lot.qty);
    lot.cost = lot.cost == null ? input.cost : Math.round((lot.cost * before + input.cost * input.qty) / (before + input.qty));
  }
  if (!lot.location && input.location) lot.location = input.location;
  // More goods arriving into a released lot while they still await inspection: hold the whole lot.
  if (input.qcStatus && input.qcStatus !== 'Đạt' && qcOf(lot) === 'Đạt' && lot.qty > 0) {
    (lot.statusLog ||= []).push({ at: new Date().toISOString(), by: input.by, from: 'Đạt', to: input.qcStatus, note: `Nhập thêm ${input.qty} chờ kiểm (${input.ref || ''})` });
    lot.qcStatus = input.qcStatus;
  } else if (input.qcStatus && input.qcStatus !== 'Đạt' && lot.qty <= 0) lot.qcStatus = input.qcStatus;
  lot.qty += input.qty;
  move(store, lot, input.type, input.qty, input);
  return lot;
}

export class StockError extends Error {}

/** Take stock out of one lot (manual issue / write-off). */
export function issueFromLot(store: InventoryStore, lotId: string, qty: number, type: MoveType, m: { ref?: string; by?: string; note?: string }): LotRecord {
  const lot = store.lots.find(l => l.id === lotId);
  if (!lot) throw new StockError('Không tìm thấy lô hàng');
  if (qty > lot.qty) throw new StockError(`Lô ${lot.lotNo} (${lot.sku}) chỉ còn ${lot.qty}`);
  lot.qty -= qty;
  move(store, lot, type, -qty, m);
  return lot;
}

/** Plan a FEFO pick without changing anything. Throws if not enough sellable stock. */
export function planFefo(store: InventoryStore, needs: Map<string, number>, today = localDay(), warehouseId?: string): OrderLotAllocation[] {
  const picks: OrderLotAllocation[] = [];
  const short: string[] = [];
  for (const [productId, need] of needs) {
    let left = need;
    const lots = store.lots
      .filter(l => l.productId === productId && isUsable(l, today) && (!warehouseId || whOf(l) === warehouseId))
      .sort(fefo);
    for (const lot of lots) {
      if (left <= 0) break;
      const take = Math.min(left, lot.qty);
      const p = store.products.find(x => x.id === productId);
      picks.push({ productId, lotId: lot.id, lotNo: lot.lotNo, expiryDate: lot.expiryDate, qty: take, unitCost: lot.cost ?? p?.cost });
      left -= take;
    }
    if (left > 0) {
      const p = store.products.find(x => x.id === productId);
      const elsewhere = warehouseId ? sellableQty(store, productId, today) - (need - left) : 0;
      const held = store.lots.filter(l => l.productId === productId && l.qty > 0 && qcOf(l) !== 'Đạt' && (!warehouseId || whOf(l) === warehouseId)).reduce((s, l) => s + l.qty, 0);
      short.push(`${p?.sku || productId} cần ${need}, còn ${need - left} hàng còn hạn${elsewhere > 0 ? ` trong kho này (kho khác còn ${elsewhere})` : ''}${held ? ` · ${held} đang chờ kiểm / tạm giữ` : ''}`);
    }
  }
  if (short.length) throw new StockError(`Không đủ hàng: ${short.join('; ')}`);
  return picks;
}

const needsOf = (order: Pick<OrderRecord, 'items'>) => {
  const m = new Map<string, number>();
  for (const it of order.items) m.set(it.productId, (m.get(it.productId) || 0) + it.quantity);
  return m;
};

/** Is there enough sellable stock for this order? Returns the shortage text or null. */
export function checkOrderStock(store: InventoryStore, order: Pick<OrderRecord, 'items' | 'warehouseId'>, today = localDay()): string | null {
  try { planFefo(store, needsOf(order), today, order.warehouseId || MAIN_WAREHOUSE); return null; } catch (e: any) { return e.message; }
}

/** Issue an order's goods FEFO from its warehouse and remember the lots on the order. */
export function commitOrderStock(store: InventoryStore, order: OrderRecord, by?: string, today = localDay()): void {
  if (order.lotAllocations?.length) return; // already issued
  const picks = planFefo(store, needsOf(order), today, order.warehouseId || MAIN_WAREHOUSE);
  for (const pick of picks) {
    const lot = store.lots.find(l => l.id === pick.lotId)!;
    lot.qty -= pick.qty;
    move(store, lot, 'Xuất bán', -pick.qty, { ref: order.code, by, note: order.customerName });
  }
  order.lotAllocations = picks;
}

/** Put an issued order's goods back into the lots they came from. */
export function releaseOrderStock(store: InventoryStore, order: OrderRecord, type: 'Hoàn kho huỷ đơn' | 'Nhập trả hàng', by?: string): void {
  const allocations = order.lotAllocations || [];
  if (allocations.length) {
    for (const a of allocations) {
      let lot = store.lots.find(l => l.id === a.lotId);
      if (!lot) { // lot record was removed — recreate it so the stock isn't lost
        const p = store.products.find(x => x.id === a.productId);
        lot = { id: a.lotId, productId: a.productId, sku: p?.sku || '', lotNo: a.lotNo, expiryDate: a.expiryDate, qty: 0, receivedAt: new Date().toISOString(),
          ...(order.warehouseId && order.warehouseId !== MAIN_WAREHOUSE ? { warehouseId: order.warehouseId } : {}) };
        store.lots.push(lot);
      }
      lot.qty += a.qty;
      move(store, lot, type, a.qty, { ref: order.code, by, note: order.customerName });
    }
  } else {
    // Order confirmed before lot tracking existed: return into a dated "HOAN-KHO" lot.
    for (const [productId, qty] of needsOf(order)) {
      receive(store, { productId, lotNo: 'HOAN-KHO', qty, type, ref: order.code, by, note: `${order.customerName} (đơn trước khi quản lý lô)`, warehouseId: order.warehouseId });
    }
  }
  order.lotAllocations = [];
}

/**
 * Partial return: put `qty` of a product back into the lots this order took it
 * from (latest-expiry lot first, so the oldest stock stays sold) and shrink the
 * order's allocations to match.
 */
export function returnOrderUnits(store: InventoryStore, order: OrderRecord, productId: string, qty: number, by?: string, ref?: string): void {
  let left = qty;
  const allocs = (order.lotAllocations || []).filter(a => a.productId === productId)
    .sort((a, b) => (b.expiryDate || '9999-12-31').localeCompare(a.expiryDate || '9999-12-31'));
  for (const a of allocs) {
    if (left <= 0) break;
    const back = Math.min(left, a.qty);
    let lot = store.lots.find(l => l.id === a.lotId);
    if (!lot) {
      const p = store.products.find(x => x.id === productId);
      lot = { id: a.lotId, productId, sku: p?.sku || '', lotNo: a.lotNo, expiryDate: a.expiryDate, qty: 0, receivedAt: new Date().toISOString(),
        ...(order.warehouseId && order.warehouseId !== MAIN_WAREHOUSE ? { warehouseId: order.warehouseId } : {}) };
      store.lots.push(lot);
    }
    lot.qty += back;
    move(store, lot, 'Nhập trả hàng', back, { ref: ref || order.code, by, note: `${order.customerName} · trả một phần ${order.code}` });
    a.qty -= back;
    left -= back;
  }
  order.lotAllocations = (order.lotAllocations || []).filter(a => a.qty > 0);
  if (left > 0) {
    receive(store, { productId, lotNo: 'HOAN-KHO', qty: left, type: 'Nhập trả hàng', ref: ref || order.code, by, note: `${order.customerName} (đơn trước khi quản lý lô)`, warehouseId: order.warehouseId });
  }
}

/** Move part of a lot to another warehouse (keeps lot number, dates and cost). */
export function transferLot(store: InventoryStore, lotId: string, qty: number, toWarehouseId: string, m: { ref?: string; by?: string; note?: string }): { from: LotRecord; to: LotRecord } {
  const from = store.lots.find(l => l.id === lotId);
  if (!from) throw new StockError('Không tìm thấy lô hàng');
  if (whOf(from) === toWarehouseId) throw new StockError(`Lô ${from.lotNo} đã ở kho đích`);
  issueFromLot(store, lotId, qty, 'Xuất chuyển kho', m);
  const to = receive(store, {
    productId: from.productId, lotNo: from.lotNo, qty, mfgDate: from.mfgDate, expiryDate: from.expiryDate, cost: from.cost,
    type: 'Nhập chuyển kho', warehouseId: toWarehouseId, ...m, at: undefined, qcStatus: qcOf(from),
  });
  return { from, to };
}

/**
 * Products that have a stock number but no lots (data from before lot tracking,
 * or a product created with an initial stock) get an opening lot "TON-DAU".
 */
export function ensureOpeningLots(store: InventoryStore, by = 'Hệ thống'): number {
  let n = 0;
  for (const p of store.products) {
    const hasLots = store.lots.some(l => l.productId === p.id);
    if (!hasLots && typeof p.stock === 'number' && p.stock > 0) {
      const qty = p.stock;
      p.stock = 0;
      receive(store, { productId: p.id, lotNo: 'TON-DAU', qty, type: 'Tồn đầu kỳ', by, note: 'Tồn kho trước khi quản lý theo lô' });
      n++;
    }
  }
  return n;
}

/** Per-product stock + expiry summary for the warehouse screen. */
export function stockSummary(store: InventoryStore, today = localDay(), warehouseId?: string) {
  return store.products.map(p => {
    const lots = store.lots.filter(l => l.productId === p.id && l.qty > 0 && (!warehouseId || whOf(l) === warehouseId)).sort(fefo);
    const warn = warnDaysOf(p);
    const by = (s: ExpiryStatus) => lots.filter(l => expiryStatus(l, today, warn) === s).reduce((a, l) => a + l.qty, 0);
    const dated = lots.filter(l => l.expiryDate && l.expiryDate >= today);
    // Where the goods physically are: quantity per warehouse, largest first.
    const perWh = new Map<string, number>();
    for (const l of lots) perWh.set(whOf(l), (perWh.get(whOf(l)) || 0) + l.qty);
    return {
      byWarehouse: [...perWh].map(([warehouseId, qty]) => ({ warehouseId, qty })).sort((a, b) => b.qty - a.qty),
      productId: p.id, sku: p.sku, name: p.name, unit: p.unit, status: p.status, trackExpiry: p.trackExpiry !== false,
      total: lots.reduce((a, l) => a + l.qty, 0),
      sellable: lots.filter(l => isUsable(l, today)).reduce((a, l) => a + l.qty, 0),
      nearExpiry: by('Cận date'), expired: by('Hết hạn'),
      /** Units not sellable because of QC: awaiting inspection, on hold, rejected. */
      held: lots.filter(l => qcOf(l) !== 'Đạt').reduce((a, l) => a + l.qty, 0),
      lotCount: lots.length,
      nextExpiry: dated[0]?.expiryDate,
      value: lots.reduce((a, l) => a + l.qty * (l.cost ?? p.cost ?? 0), 0),
      minStock: p.minStock, reorderQty: p.reorderQty,
    };
  });
}

/** Low-stock threshold of a product (reorder point). */
export const DEFAULT_MIN_STOCK = Number(process.env.DEFAULT_MIN_STOCK || 10);
export const minStockOf = (p: Pick<ProductRecord, 'minStock'>) => (typeof p.minStock === 'number' ? p.minStock : DEFAULT_MIN_STOCK);

/**
 * Products to reorder: active, sellable stock (company-wide) at or below the
 * reorder point. Suggested qty = reorderQty, or enough to reach 2× the point.
 * Quantities already on open purchase orders are counted as incoming.
 */
export function reorderSuggestions(store: InventoryStore, incoming: Map<string, number> = new Map(), today = localDay()) {
  return store.products
    .filter(p => p.status === 'Đang bán')
    .map(p => {
      const sellable = sellableQty(store, p.id, today);
      const min = minStockOf(p);
      const onOrder = incoming.get(p.id) || 0;
      const suggest = Math.max(0, (p.reorderQty || Math.max(1, min * 2 - sellable)) - onOrder);
      return { productId: p.id, sku: p.sku, name: p.name, unit: p.unit, sellable, minStock: min, onOrder, suggestQty: suggest, cost: p.cost };
    })
    .filter(r => r.sellable <= r.minStock && r.suggestQty > 0)
    .sort((a, b) => a.sellable / Math.max(1, a.minStock) - b.sellable / Math.max(1, b.minStock));
}

export function lotView(store: InventoryStore, lot: LotRecord, today = localDay()) {
  const p = store.products.find(x => x.id === lot.productId);
  return {
    ...lot, name: p?.name || lot.sku, unit: p?.unit || '',
    daysLeft: lot.expiryDate ? daysUntil(lot.expiryDate, today) : null,
    status: expiryStatus(lot, today, warnDaysOf(p)),
    qc: qcOf(lot),
  };
}

/** Change a lot's quality status and/or storage location, keeping the history (ISO: identification & status). */
export function setLotStatus(store: InventoryStore, lotId: string, patch: { qcStatus?: QcStatus; location?: string; note?: string }, by?: string): LotRecord {
  const lot = store.lots.find(l => l.id === lotId);
  if (!lot) throw new StockError('Không tìm thấy lô hàng');
  const from = qcOf(lot);
  const to = patch.qcStatus && QC_STATUSES.includes(patch.qcStatus) ? patch.qcStatus : from;
  const location = patch.location !== undefined ? patch.location.trim().toUpperCase().slice(0, 40) : lot.location;
  if (to === from && (location || '') === (lot.location || '') && !patch.note) return lot;
  if (to !== from && to !== 'Đạt' && !patch.note) throw new StockError('Ghi rõ lý do khi chuyển lô sang ' + to);
  (lot.statusLog ||= []).push({ at: new Date().toISOString(), by, ...(to !== from ? { from, to } : {}), ...(location !== lot.location ? { location: location || '' } : {}), note: patch.note });
  if (to === 'Đạt') delete lot.qcStatus; else lot.qcStatus = to;
  if (location) lot.location = location; else delete lot.location;
  return lot;
}

/**
 * Stock movement report for a period (báo cáo nhập – xuất – tồn): per product,
 * opening, receipts, issues and closing quantity. Closing = today's stock minus
 * every move after the period; opening = closing − net moves inside it. With no
 * warehouse filter, transfers between warehouses cancel out and are left out.
 */
export function movementReport(store: InventoryStore, from: string, to: string, warehouseId?: string) {
  const inWh = (w?: string) => !warehouseId || (w || MAIN_WAREHOUSE) === warehouseId;
  const isTransfer = (t: MoveType) => t === 'Xuất chuyển kho' || t === 'Nhập chuyển kho';
  const rows = new Map<string, { productId: string; inQty: number; outQty: number; closing: number; net: number; byType: Record<string, number> }>();
  const row = (productId: string) => {
    let r = rows.get(productId);
    if (!r) rows.set(productId, r = { productId, inQty: 0, outQty: 0, closing: 0, net: 0, byType: {} });
    return r;
  };
  for (const l of store.lots) if (inWh(l.warehouseId)) row(l.productId).closing += l.qty;
  for (const m of store.stockMoves) {
    if (!inWh(m.warehouseId)) continue;
    const day = localDay(new Date(m.at));
    const r = row(m.productId);
    if (day > to) { r.closing -= m.qty; continue; }
    if (day < from) continue;
    r.net += m.qty;
    if (!warehouseId && isTransfer(m.type)) continue;
    if (m.qty > 0) r.inQty += m.qty; else r.outQty -= m.qty;
    r.byType[m.type] = (r.byType[m.type] || 0) + m.qty;
  }
  return [...rows.values()].map(({ net, ...r }) => {
    const p = store.products.find(x => x.id === r.productId);
    return { ...r, opening: r.closing - net, sku: p?.sku || '', name: p?.name || r.productId, unit: p?.unit || '', cost: p?.cost || 0 };
  }).filter(r => r.opening || r.inQty || r.outQty || r.closing)
    .sort((a, b) => a.sku.localeCompare(b.sku));
}

/**
 * Next finished-goods issue number: PXK + 6 digits, one running sequence (PXK026048 → PXK026049).
 * `start` (from settings) lets the CRM carry on from the factory's paper book.
 */
export function nextFgCode(existing: string[], start = 1): string {
  const max = existing.map(c => /^PXK(\d+)$/.exec(c)?.[1]).filter(Boolean).map(Number).reduce((a, b) => Math.max(a, b), Math.max(0, start - 1));
  return `PXK${String(max + 1).padStart(6, '0')}`;
}

/** Next voucher code for today: PN-261118-01 … */
export function nextVoucherCode(prefix: 'PN' | 'PX' | 'KK' | 'CK' | 'TH' | 'PO', existing: string[], now = new Date()): string {
  const day = `${prefix}-${codeDay(now)}-`;
  const max = existing.filter(c => c.startsWith(day)).map(c => Number(c.slice(day.length)) || 0).reduce((a, b) => Math.max(a, b), 0);
  return `${day}${String(max + 1).padStart(2, '0')}`;
}
