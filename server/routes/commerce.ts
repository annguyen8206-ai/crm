import type { Express, Request } from 'express';
import { dbStore } from '../store';
import { requirePerm, hasPerm, isAdmin, roleKeyOf } from '../rbac';
import { pageOf, digitsOnly, phoneMatches } from '../http-util';
import { scopeList, canAccessBranch, enforceBranchOnCreate } from '../branch-scope';
import type {
  CustomerRecord, ProductRecord, OrderRecord, OrderItem, VisitRecord, OrderStatus, PriceTier, B2BChannel, SalesTarget,
} from '../commerce-types';
import { PRICE_TIERS, CHANNEL_DEFAULT_TIER } from '../commerce-types';
import { evaluatePromotion, localYmd } from '../promotions';
import {
  checkOrderStock, commitOrderStock, releaseOrderStock, returnOrderUnits, receive, sellableQty, StockError,
  nextVoucherCode, warehouseList, MAIN_WAREHOUSE,
} from '../inventory';
import {
  buildOrderItems, orderTotals, paymentStatusOf, approvalReasons, customerStats, receivables, isRevenueOrder,
  pointsToCredit, pointsForAmount, tierForPoints, computeRfm, repurchaseDue, inactiveAccounts, distanceMeters,
  CHECKIN_MAX_DISTANCE_M, repKpis, commerceDashboard, addDays, ymd,
} from '../commerce';
import { planReturn, applyReturnToOrder, POINT_VALUE_VND, grossMargin, type MarginGroup } from '../order-ops';
import { companyInfo } from '../brand';
import { buildInvoicePayload, issueEInvoice } from '../integrations/einvoice';
import { dayOf, codeDay } from '../dates';
import { findDuplicatePo } from '../po-import';
import { rememberPoAliases, rememberPoLayout, autoSendNewOrder } from './order-extras';

const nowIso = () => new Date().toISOString();
const actor = (req: Request) => req.authUser?.name || 'Hệ thống';
const str = (v: unknown, max = 500) => (v == null ? undefined : String(v).trim().slice(0, max) || undefined);
const num = (v: unknown) => (v === '' || v == null || !Number.isFinite(Number(v)) ? undefined : Number(v));

/** Field reps only see their own visits / orders; everyone else sees the branch scope. */
const isRep = (req: Request) => roleKeyOf(req.authUser?.role) === 'sales_rep';

function nextCode(prefix: string, existing: string[], width = 6): string {
  let max = 0;
  for (const c of existing) {
    if (!c?.startsWith(prefix)) continue;
    const n = Number(c.slice(prefix.length));
    if (Number.isFinite(n) && n > max) max = n;
  }
  return `${prefix}${String(max + 1).padStart(width, '0')}`;
}

function orderCode(): string {
  const prefix = `DH-${codeDay()}-`;
  return nextCode(prefix, dbStore.orders.map(o => o.code), 4);
}

/** Refresh derived order stats + loyalty tier on a customer. */
export function recomputeCustomer(customerId: string): void {
  const c = dbStore.customers.find(x => x.id === customerId);
  if (!c) return;
  Object.assign(c, customerStats(customerId, dbStore.orders));
  if (c.type === 'B2C') c.loyaltyTier = tierForPoints(c.lifetimePoints || 0);
}

/** Append to the loyalty-point ledger (earn, spend, claw-back, refund). */
export function logPoints(customerId: string, delta: number, reason: string, ref: string | undefined, by: string): void {
  if (!delta) return;
  const log = (dbStore.collections.pointLedger ||= []) as any[];
  log.unshift({ id: `pt-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`, customerId, delta, reason, ref, by, at: nowIso() });
}

/** Credit loyalty points once an order is delivered + paid. */
function creditPoints(order: OrderRecord): void {
  const pts = pointsToCredit(order);
  if (!pts) return;
  const c = dbStore.customers.find(x => x.id === order.customerId);
  if (!c) return;
  order.pointsEarned = pts;
  c.loyaltyPoints = (c.loyaltyPoints || 0) + pts;
  c.lifetimePoints = (c.lifetimePoints || 0) + pts;
  logPoints(c.id, pts, 'Tích điểm đơn hàng', order.code, 'Hệ thống');
}

/** Payment method that spends the customer's prepaid balance. */
export const CREDIT_METHOD = 'Số dư khách hàng';

/**
 * Change a customer's prepaid balance (số dư trả trước) and log it. Positive =
 * money held for the customer (deposit, overpayment, refund kept on account).
 */
export function adjustCredit(customerId: string, delta: number, reason: string, ref: string | undefined, by: string): number {
  const c = dbStore.customers.find(x => x.id === customerId);
  if (!c || !delta) return c?.creditBalance || 0;
  c.creditBalance = Math.max(0, Math.round((c.creditBalance || 0) + delta));
  const log = (dbStore.collections.creditLedger ||= []) as any[];
  log.unshift({ id: `cr-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`, customerId, delta: Math.round(delta), balanceAfter: c.creditBalance, reason, ref, by, at: nowIso() });
  return c.creditBalance;
}

// Stock now moves by lot (FEFO) — see server/inventory.ts.

/**
 * Apply a payment to an order: caps at the outstanding balance, updates payment
 * status, credits loyalty points and refreshes customer stats. Shared by the
 * manual payment endpoint and the bank-webhook reconciler. Paying with
 * CREDIT_METHOD spends the customer's prepaid balance.
 */
export function recordOrderPayment(
  o: OrderRecord, amount: number, method: string, reference: string | undefined, by: string,
): { ok: true; applied: number; excess: number } | { ok: false; error: string } {
  if (o.status === 'Đã huỷ' || o.status === 'Trả hàng') return { ok: false, error: 'Đơn đã huỷ / trả hàng' };
  const amt = Math.round(Number(amount));
  if (!Number.isFinite(amt) || amt <= 0) return { ok: false, error: 'Số tiền không hợp lệ' };
  const balance = Math.max(0, o.total - o.paidAmount);
  if (balance <= 0) return { ok: false, error: 'Đơn đã thanh toán đủ' };
  let applied = Math.min(amt, balance);
  if (method === CREDIT_METHOD) {
    const available = dbStore.customers.find(x => x.id === o.customerId)?.creditBalance || 0;
    if (available <= 0) return { ok: false, error: 'Khách không có số dư trả trước' };
    applied = Math.min(applied, available);
    adjustCredit(o.customerId, -applied, 'Thanh toán đơn hàng', o.code, by);
  }
  const at = nowIso();
  o.payments.push({ id: `pay-${Date.now()}-${Math.floor(Math.random() * 1000)}`, amount: applied, method, reference, at, by });
  o.paidAmount += applied;
  o.paymentStatus = paymentStatusOf(o.total, o.paidAmount);
  // 100% paid → the sales commission is earned from this moment.
  if (o.paymentStatus === 'Đã thanh toán' && !o.paidInFullAt) o.paidInFullAt = at;
  o.updatedAt = at;
  creditPoints(o);
  recomputeCustomer(o.customerId);
  return { ok: true, applied, excess: amt - applied };
}

/**
 * Net a lump-sum collection (e.g. cash taken on a field visit) against the
 * customer's open orders, oldest due date first. Returns what went where and
 * any amount left over (more than the customer owed).
 */
export function allocateCollection(
  customerId: string, amount: number, method: string, reference: string, by: string,
): { allocations: Array<{ orderId: string; orderCode: string; amount: number }>; unallocated: number } {
  let left = Math.max(0, Math.round(amount));
  const open = receivables(dbStore.orders.filter(o => o.customerId === customerId))
    .sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : a.orderCode < b.orderCode ? -1 : 1));
  const allocations: Array<{ orderId: string; orderCode: string; amount: number }> = [];
  for (const row of open) {
    if (left <= 0) break;
    const o = dbStore.orders.find(x => x.id === row.orderId);
    if (!o) continue;
    const r = recordOrderPayment(o, Math.min(left, row.balance), method, reference, by);
    if ('error' in r) continue;
    allocations.push({ orderId: o.id, orderCode: o.code, amount: r.applied });
    left -= r.applied;
  }
  return { allocations, unallocated: left };
}

/** How money taken on an order can be given back. */
export const REFUND_METHODS = ['Tiền mặt', 'Chuyển khoản', 'Bù trừ công nợ', 'Ghi có cho khách'] as const;

/**
 * Give back `amount` of what was paid on an order (cancel, full or partial
 * return) and record where it went so it never silently vanishes from the books:
 *   Bù trừ công nợ    → paid onto the customer's other open orders, oldest first;
 *   Ghi có cho khách  → kept as the customer's prepaid balance;
 *   Tiền mặt / CK     → handed back.
 * Whatever an offset can't place is kept as prepaid balance. The order keeps a
 * negative line per destination in its payment history.
 */
export function refundOrderPayments(o: OrderRecord, method: string, by: string, amountArg?: number) {
  const amount = Math.max(0, Math.min(Math.round(amountArg ?? o.paidAmount), Math.round(o.paidAmount)));
  const at = nowIso();
  const out = { amount, refunded: 0, credited: 0, offset: [] as Array<{ orderId: string; orderCode: string; amount: number }> };
  if (!amount) return out;
  let left = amount;
  if (method === 'Bù trừ công nợ') {
    const r = allocateCollection(o.customerId, left, 'Bù trừ công nợ', `Chuyển từ đơn ${o.code}`, by);
    out.offset = r.allocations;
    const moved = left - r.unallocated;
    if (moved > 0) o.payments.push({ id: `pay-${Date.now()}-o`, amount: -moved, method: 'Bù trừ công nợ', reference: r.allocations.map(a => a.orderCode).join(', '), at, by });
    left = r.unallocated;
  }
  if (left > 0 && (method === 'Ghi có cho khách' || method === 'Bù trừ công nợ')) {
    adjustCredit(o.customerId, left, method === 'Bù trừ công nợ' ? 'Phần thừa sau bù trừ công nợ' : 'Ghi có tiền hoàn đơn', o.code, by);
    o.payments.push({ id: `pay-${Date.now()}-c`, amount: -left, method: 'Ghi có cho khách', at, by });
    out.credited = left;
    left = 0;
  }
  if (left > 0) {
    o.payments.push({ id: `pay-${Date.now()}-r`, amount: -left, method: `Hoàn tiền (${method})`, at, by });
    out.refunded = left;
  }
  o.refundedAmount = (o.refundedAmount || 0) + amount;
  o.paidAmount -= amount;
  return out;
}

const CUSTOMER_EDITABLE:Array<keyof CustomerRecord> = [
  'name', 'phone', 'email', 'address', 'province', 'district', 'status', 'source', 'tags', 'assignedRep', 'notes',
  'gender', 'dob', 'companyName', 'taxCode', 'contactPerson', 'contactTitle', 'channel', 'parentDistributorId',
  'creditLimit', 'paymentTermDays', 'routeName', 'visitFrequency', 'location', 'priceTier',
];

function sanitizeCustomerPatch(body: any, type: CustomerRecord['type']): Partial<CustomerRecord> {
  const out: Partial<CustomerRecord> = {};
  for (const k of CUSTOMER_EDITABLE) {
    if (!(k in (body || {}))) continue;
    const v = body[k];
    switch (k) {
      case 'tags': out.tags = Array.isArray(v) ? v.map(String).filter(Boolean).slice(0, 30) : []; break;
      case 'creditLimit': case 'paymentTermDays': (out as any)[k] = Math.max(0, num(v) ?? 0); break;
      case 'priceTier': if (PRICE_TIERS.includes(v)) out.priceTier = v; break;
      case 'location':
        out.location = v && Number.isFinite(Number(v.lat)) && Number.isFinite(Number(v.lng)) ? { lat: Number(v.lat), lng: Number(v.lng) } : undefined;
        break;
      default: (out as any)[k] = str(v);
    }
  }
  if (type === 'B2C') out.priceTier = 'LE';
  return out;
}

const PRODUCT_EDITABLE: Array<keyof ProductRecord> = [
  'sku', 'barcode', 'name', 'brand', 'category', 'unit', 'packSize', 'prices', 'cost', 'vatRate',
  'repurchaseCycleDays', 'stock', 'status', 'imageUrl', 'description', 'trackExpiry', 'expiryWarningDays',
  'minStock', 'reorderQty',
];

function sanitizeProductPatch(body: any): Partial<ProductRecord> {
  const out: Partial<ProductRecord> = {};
  for (const k of PRODUCT_EDITABLE) {
    if (!(k in (body || {}))) continue;
    const v = body[k];
    if (k === 'prices') {
      const prices: Partial<Record<PriceTier, number>> = {};
      for (const t of PRICE_TIERS) { const n = num(v?.[t]); if (n !== undefined && n >= 0) prices[t] = n; }
      out.prices = prices;
    } else if (['packSize', 'cost', 'vatRate', 'repurchaseCycleDays', 'stock', 'expiryWarningDays', 'minStock', 'reorderQty'].includes(k)) {
      const n = num(v);
      (out as any)[k] = n === undefined ? undefined : Math.max(0, n);
    } else if (k === 'trackExpiry') {
      out.trackExpiry = v !== false && v !== 'false';
    } else {
      (out as any)[k] = str(v, 2000);
    }
  }
  if (out.sku) out.sku = out.sku.toUpperCase();
  return out;
}

/** Barcodes compare as digits without leading zeros (UPC-A 12 = EAN-13 "0…"); same rule as src/fmcg/barcode.ts. */
const normBarcode = (c?: string) => {
  const s = String(c || '').trim().replace(/\s+/g, '');
  return /^\d+$/.test(s) ? s.replace(/^0+(?=\d)/, '') : s.toUpperCase();
};
/** The other product already holding this barcode, if any — one barcode, one product. */
export function barcodeTakenBy(barcode: string | undefined, exceptId?: string): ProductRecord | undefined {
  const n = normBarcode(barcode);
  if (!n) return undefined;
  return dbStore.products.find(p => p.id !== exceptId && p.barcode && normBarcode(p.barcode) === n);
}

/** Debt / credit fields are hidden from roles that may not see receivables (Marketing). */
function customerForRole<T extends CustomerRecord>(req: Request, c: T): T {
  if (hasPerm(req.authUser?.role, 'canViewReceivables')) return c;
  const { outstandingDebt: _d, creditLimit: _l, paymentTermDays: _t, creditBalance: _b, ...rest } = c;
  return rest as T;
}

/** Allowed manual status transitions → permission needed. */
const TRANSITIONS: Record<OrderStatus, Partial<Record<OrderStatus, 'canManageOrders' | 'canApproveOrders'>>> = {
  'Chờ duyệt': { 'Đã huỷ': 'canManageOrders' },
  'Đã xác nhận': { 'Đang giao': 'canManageOrders', 'Đã giao': 'canManageOrders', 'Đã huỷ': 'canApproveOrders' },
  'Đang giao': { 'Đã giao': 'canManageOrders', 'Trả hàng': 'canApproveOrders' },
  'Đã giao': { 'Trả hàng': 'canApproveOrders' },
  'Đã huỷ': {},
  'Trả hàng': {},
};

/** Oldest overdue debt of a customer, in days (0 = nothing overdue). */
function maxDaysOverdueOf(customerId: string): number {
  return receivables(dbStore.orders.filter(o => o.customerId === customerId)).reduce((m, r) => Math.max(m, r.daysOverdue), 0);
}

/** Warehouse an order ships from: asked for → the customer's branch warehouse → main. */
function orderWarehouse(c: CustomerRecord, asked: unknown): string | { error: string } {
  const list = warehouseList(dbStore.collections).filter(w => w.active !== false);
  if (asked) {
    const w = list.find(x => x.id === String(asked));
    return w ? w.id : { error: 'Kho xuất hàng không hợp lệ' };
  }
  return list.find(w => w.branchId && w.branchId === c.branchId)?.id || MAIN_WAREHOUSE;
}

type Priced = {
  items: OrderItem[];
  totals: ReturnType<typeof orderTotals>;
  promotionCode?: string; promotionDiscount: number;
  pointsRedeemed: number; pointsDiscount: number;
  reasons: string[];
  warehouseId: string;
};

/**
 * Price an order request exactly the same way for create and edit: price list,
 * promotion, loyalty points, stock check in the shipping warehouse.
 * `existing` = the order being edited (its own promotion use doesn't count).
 */
function priceOrder(req: Request, c: CustomerRecord, body: any, existing?: OrderRecord): Priced | { error: string } {
  let items: OrderItem[];
  try {
    items = buildOrderItems(body.items, dbStore.products, c.priceTier, hasPerm(req.authUser?.role, 'canApproveOrders'));
  } catch (e: any) {
    return { error: e.message };
  }
  const otherOrders = existing ? dbStore.orders.filter(o => o.id !== existing.id) : dbStore.orders;
  // Promotion (pre-approved by marketing → excluded from the rep-discount check).
  let promotionCode: string | undefined;
  let promotionDiscount = 0;
  const promoCode = str(body.promotionCode, 50)?.toUpperCase();
  if (promoCode) {
    const promo = dbStore.promotions.find(p => p.code === promoCode);
    if (!promo) return { error: `Không có chương trình ${promoCode}` };
    const r = evaluatePromotion(promo, { customer: c, items, products: dbStore.products, orders: otherOrders, today: localYmd() });
    if ('reason' in r) return { error: `CTKM ${promoCode}: ${r.reason}` };
    promotionCode = promo.code;
    promotionDiscount = r.discount;
    items = [...items, ...r.giftItems];
  }
  const wh = orderWarehouse(c, body.warehouseId);
  if (typeof wh !== 'string') return wh;
  // Enough non-expired stock for every line (gifts included) in that warehouse?
  // Checked even for orders that will wait for approval, so nobody approves an order we can't ship.
  const shortage = checkOrderStock(dbStore, { items, warehouseId: wh });
  if (shortage) return { error: shortage };

  const manualDiscount = num(body.discountAmount) || 0;
  const subtotal = items.reduce((s, i) => s + i.lineTotal, 0);
  // Loyalty points spent as money off (B2C). Capped by balance and by what is left to pay.
  let pointsRedeemed = Math.max(0, Math.floor(num(body.redeemPoints) || 0));
  if (pointsRedeemed && c.type !== 'B2C') return { error: 'Chỉ khách lẻ (B2C) dùng được điểm thưởng' };
  if (pointsRedeemed > (c.loyaltyPoints || 0)) return { error: `Khách chỉ còn ${c.loyaltyPoints || 0} điểm` };
  const room = Math.max(0, subtotal - manualDiscount - promotionDiscount);
  pointsRedeemed = Math.min(pointsRedeemed, Math.floor(room / POINT_VALUE_VND));
  const pointsDiscount = pointsRedeemed * POINT_VALUE_VND;

  const totals = orderTotals(items, manualDiscount + promotionDiscount + pointsDiscount, num(body.shippingFee) || 0);
  const reasons = approvalReasons(c, c.outstandingDebt || 0, {
    items, ...totals, paidAmount: existing?.paidAmount || 0,
    discountAmount: Math.max(0, totals.discountAmount - promotionDiscount - pointsDiscount),
  }, maxDaysOverdueOf(c.id));
  return { items, totals, promotionCode, promotionDiscount, pointsRedeemed, pointsDiscount, reasons, warehouseId: wh };
}

export function registerCommerceRoutes(app: Express): void {
  // ================================================================ customers
  app.get('/api/customers', requirePerm('canViewCustomers'), (req, res) => {
    const { type, search, status, channel, assignedRep, tag, province } = req.query as Record<string, string | undefined>;
    let rows = scopeList(req, [...dbStore.customers], c => c.branchId);
    if (type === 'B2B' || type === 'B2C') rows = rows.filter(c => c.type === type);
    if (status) rows = rows.filter(c => c.status === status);
    if (channel) rows = rows.filter(c => c.channel === channel);
    if (assignedRep) rows = rows.filter(c => c.assignedRep === assignedRep);
    if (tag) rows = rows.filter(c => c.tags?.includes(tag));
    if (province) rows = rows.filter(c => c.province === province);
    if (search) {
      const s = search.toLowerCase().trim();
      const d = digitsOnly(s);
      rows = rows.filter(c =>
        c.name.toLowerCase().includes(s) || c.code.toLowerCase().includes(s) ||
        (c.companyName || '').toLowerCase().includes(s) || (c.taxCode || '').includes(s) ||
        (d.length >= 3 && digitsOnly(c.phone).includes(d)));
    }
    rows.sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt));
    const p = pageOf(rows, req.query);
    res.json({ customers: p.page.map(c => customerForRole(req, c)), total: p.total, limit: p.limit, offset: p.offset });
  });

  app.get('/api/customers/rfm', requirePerm('canViewCustomers'), (req, res) => {
    const customers = scopeList(req, dbStore.customers, c => c.branchId);
    const rows = computeRfm(customers, dbStore.orders);
    const segments: Record<string, { B2B: number; B2C: number }> = {};
    rows.forEach(r => { (segments[r.segment] ||= { B2B: 0, B2C: 0 })[r.type] += 1; });
    res.json({ rows, segments });
  });

  app.get('/api/customers/:id', requirePerm('canViewCustomers'), (req, res) => {
    const c = dbStore.customers.find(x => x.id === req.params.id);
    if (!c) return res.status(404).json({ error: 'Không tìm thấy khách hàng' });
    if (!canAccessBranch(req, c.branchId)) return res.status(403).json({ error: 'Khách hàng thuộc chi nhánh khác' });
    const orders = dbStore.orders.filter(o => o.customerId === c.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const visits = dbStore.visits.filter(v => v.customerId === c.id).sort((a, b) => b.plannedDate.localeCompare(a.plannedDate));
    const rfm = computeRfm(dbStore.customers.filter(x => x.type === c.type), dbStore.orders).find(r => r.customerId === c.id);
    const outlets = c.channel === 'Nhà phân phối' ? dbStore.customers.filter(x => x.parentDistributorId === c.id) : [];
    const tickets = dbStore.tickets.filter(t => t.patientId === c.id || (c.phone && phoneMatches(t.patientPhone, c.phone)));
    // Debt only for the roles that work with it (Marketing sees purchases, not debt).
    const debt = hasPerm(req.authUser?.role, 'canViewReceivables') ? receivables(orders) : [];
    res.json({ customer: customerForRole(req, c), orders, visits, rfm, receivables: debt, outlets: outlets.map(o => customerForRole(req, o)), tickets });
  });

  app.post('/api/customers', requirePerm('canManageCustomers'), (req, res) => {
    const body = req.body || {};
    const type: CustomerRecord['type'] = body.type === 'B2B' ? 'B2B' : 'B2C';
    const name = str(body.name, 200);
    const phone = str(body.phone, 30);
    if (!name) return res.status(400).json({ error: 'Thiếu tên khách hàng' });
    if (!phone || digitsOnly(phone).length < 9) return res.status(400).json({ error: 'Số điện thoại không hợp lệ' });
    const dup = dbStore.customers.find(c => c.type === type && phoneMatches(c.phone, phone));
    if (dup) return res.status(409).json({ error: `Số điện thoại đã thuộc khách hàng ${dup.code} – ${dup.name}`, existingId: dup.id });

    const patch = sanitizeCustomerPatch(body, type);
    const channel = (type === 'B2B' ? (patch.channel as B2BChannel) || 'Tạp hoá (GT)' : undefined);
    const prefix = type === 'B2B' ? 'KH-B2B-' : 'KH-B2C-';
    const c: CustomerRecord = {
      ...patch,
      id: `cus-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      code: nextCode(prefix, dbStore.customers.map(x => x.code)),
      type,
      name,
      phone,
      branchId: enforceBranchOnCreate(req, str(body.branchId)) || 'ALL',
      status: (patch.status as CustomerRecord['status']) || (type === 'B2B' ? 'Đang hoạt động' : 'Đang hoạt động'),
      tags: patch.tags || [],
      assignedRep: patch.assignedRep || (isRep(req) ? actor(req) : undefined),
      channel,
      priceTier: type === 'B2C' ? 'LE' : (patch.priceTier || CHANNEL_DEFAULT_TIER[channel!] || 'GT'),
      paymentTermDays: type === 'B2B' ? patch.paymentTermDays ?? 0 : undefined,
      creditLimit: type === 'B2B' ? patch.creditLimit ?? 0 : undefined,
      loyaltyTier: type === 'B2C' ? 'Thành viên' : undefined,
      loyaltyPoints: type === 'B2C' ? 0 : undefined,
      lifetimePoints: type === 'B2C' ? 0 : undefined,
      totalOrders: 0, totalRevenue: 0, outstandingDebt: 0,
      createdAt: nowIso(),
    };
    dbStore.customers.unshift(c);
    res.status(201).json({ success: true, customer: c });
  });

  app.put('/api/customers/:id', requirePerm('canManageCustomers'), (req, res) => {
    const c = dbStore.customers.find(x => x.id === req.params.id);
    if (!c) return res.status(404).json({ error: 'Không tìm thấy khách hàng' });
    if (!canAccessBranch(req, c.branchId)) return res.status(403).json({ error: 'Khách hàng thuộc chi nhánh khác' });
    const patch = sanitizeCustomerPatch(req.body, c.type);
    // Credit terms are a finance decision.
    if (('creditLimit' in patch || 'paymentTermDays' in patch || 'priceTier' in patch) && !hasPerm(req.authUser?.role, 'canApproveOrders')) {
      delete patch.creditLimit; delete patch.paymentTermDays; delete patch.priceTier;
    }
    if (patch.phone) {
      const dup = dbStore.customers.find(x => x.id !== c.id && x.type === c.type && phoneMatches(x.phone, patch.phone!));
      if (dup) return res.status(409).json({ error: `Số điện thoại đã thuộc khách hàng ${dup.code}`, existingId: dup.id });
    }
    Object.assign(c, patch, { updatedAt: nowIso() });
    res.json({ success: true, customer: c });
  });

  app.delete('/api/customers/:id', (req, res) => {
    if (!isAdmin(req.authUser?.role)) return res.status(403).json({ error: 'Chỉ quản trị viên được xoá khách hàng' });
    const idx = dbStore.customers.findIndex(x => x.id === req.params.id);
    if (idx < 0) return res.status(404).json({ error: 'Không tìm thấy khách hàng' });
    if (dbStore.orders.some(o => o.customerId === req.params.id)) {
      return res.status(409).json({ error: 'Khách hàng đã có đơn hàng — hãy chuyển sang "Ngừng giao dịch" thay vì xoá' });
    }
    dbStore.customers.splice(idx, 1);
    res.json({ success: true });
  });

  app.post('/api/customers/:id/points/redeem', requirePerm('canManageLoyalty'), (req, res) => {
    const c = dbStore.customers.find(x => x.id === req.params.id);
    if (!c || c.type !== 'B2C') return res.status(404).json({ error: 'Không tìm thấy khách hàng B2C' });
    const points = Math.floor(Number(req.body?.points));
    if (!Number.isFinite(points) || points <= 0) return res.status(400).json({ error: 'Số điểm không hợp lệ' });
    if (points > (c.loyaltyPoints || 0)) return res.status(400).json({ error: `Khách chỉ còn ${c.loyaltyPoints || 0} điểm` });
    c.loyaltyPoints = (c.loyaltyPoints || 0) - points;
    const log = (dbStore.collections.pointLedger ||= []) as any[];
    log.unshift({ id: `pt-${Date.now()}`, customerId: c.id, delta: -points, reason: str(req.body?.reason) || 'Đổi điểm', by: actor(req), at: nowIso() });
    res.json({ success: true, customer: c });
  });

  /** Prepaid balance: deposit (nạp tiền trước) or pay out (rút / hoàn lại) money held for a customer. */
  app.post('/api/customers/:id/credit', requirePerm('canManageOrders'), (req, res) => {
    const c = dbStore.customers.find(x => x.id === req.params.id);
    if (!c) return res.status(404).json({ error: 'Không tìm thấy khách hàng' });
    if (!canAccessBranch(req, c.branchId)) return res.status(403).json({ error: 'Khách hàng thuộc chi nhánh khác' });
    const amount = Math.round(Number(req.body?.amount));
    if (!Number.isFinite(amount) || amount === 0) return res.status(400).json({ error: 'Số tiền không hợp lệ' });
    if (amount < 0 && !hasPerm(req.authUser?.role, 'canApproveOrders')) return res.status(403).json({ error: 'Chỉ Kế toán / Quản lý được hoàn số dư cho khách' });
    if (amount < 0 && -amount > (c.creditBalance || 0)) return res.status(400).json({ error: `Số dư chỉ còn ${(c.creditBalance || 0).toLocaleString('vi-VN')}đ` });
    const method = str(req.body?.method, 50) || 'Tiền mặt';
    const reason = str(req.body?.reason, 300) || (amount > 0 ? `Khách nạp trước (${method})` : `Hoàn số dư cho khách (${method})`);
    adjustCredit(c.id, amount, reason, str(req.body?.reference, 100), actor(req));
    // A deposit can settle open debt straight away when asked.
    let applied: ReturnType<typeof allocateCollection> | undefined;
    if (amount > 0 && req.body?.applyToDebt) {
      applied = allocateCollection(c.id, Math.min(amount, c.creditBalance || 0), CREDIT_METHOD, 'Cấn trừ số dư', actor(req));
    }
    res.json({ success: true, customer: c, applied });
  });

  app.get('/api/customers/:id/ledgers', requirePerm('canViewCustomers'), (req, res) => {
    const c = dbStore.customers.find(x => x.id === req.params.id);
    if (!c) return res.status(404).json({ error: 'Không tìm thấy khách hàng' });
    if (!canAccessBranch(req, c.branchId)) return res.status(403).json({ error: 'Khách hàng thuộc chi nhánh khác' });
    const points = ((dbStore.collections.pointLedger || []) as any[]).filter(x => x.customerId === c.id).slice(0, 200);
    const credit = hasPerm(req.authUser?.role, 'canViewReceivables')
      ? ((dbStore.collections.creditLedger || []) as any[]).filter(x => x.customerId === c.id).slice(0, 200) : [];
    res.json({ points, credit, creditBalance: hasPerm(req.authUser?.role, 'canViewReceivables') ? c.creditBalance || 0 : undefined });
  });

  // ================================================================ products
  app.get('/api/products', (req, res) => {
    const { search, category, status, brand } = req.query as Record<string, string | undefined>;
    let rows = [...dbStore.products];
    if (category) rows = rows.filter(p => p.category === category);
    if (brand) rows = rows.filter(p => p.brand === brand);
    if (status) rows = rows.filter(p => p.status === status);
    if (search) {
      const s = search.toLowerCase().trim();
      rows = rows.filter(p => p.name.toLowerCase().includes(s) || p.sku.toLowerCase().includes(s) || (p.barcode || '').includes(s));
    }
    const p = pageOf(rows, req.query);
    // Cost price (giá vốn) reveals margins — only finance, catalogue and warehouse roles see it.
    const seesCost = hasPerm(req.authUser?.role, 'canViewFinancialBI', 'canManageProducts', 'canManageInventory');
    const page = seesCost ? p.page : p.page.map(({ cost: _c, ...rest }) => rest);
    res.json({ products: page, total: p.total, limit: p.limit, offset: p.offset });
  });

  app.post('/api/products', requirePerm('canManageProducts'), (req, res) => {
    const patch = sanitizeProductPatch(req.body);
    if (!patch.sku || !patch.name) return res.status(400).json({ error: 'Cần mã SKU và tên sản phẩm' });
    if (!patch.prices?.LE) return res.status(400).json({ error: 'Cần giá bán lẻ (LE)' });
    if (dbStore.products.some(p => p.sku === patch.sku)) return res.status(409).json({ error: `SKU ${patch.sku} đã tồn tại` });
    const dupCode = barcodeTakenBy(patch.barcode);
    if (dupCode) return res.status(409).json({ error: `Mã vạch ${patch.barcode} đã gắn cho ${dupCode.sku} – ${dupCode.name}` });
    const p: ProductRecord = {
      ...patch,
      id: `prd-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      sku: patch.sku, name: patch.name,
      category: patch.category || 'Khác',
      unit: patch.unit || 'Cái',
      prices: patch.prices,
      status: (patch.status as ProductRecord['status']) || 'Đang bán',
      createdAt: nowIso(),
    };
    dbStore.products.unshift(p);
    // An initial stock figure becomes an opening lot on the stock card.
    const opening = p.stock || 0;
    p.stock = 0;
    if (opening > 0) receive(dbStore, { productId: p.id, lotNo: 'TON-DAU', qty: opening, type: 'Tồn đầu kỳ', by: actor(req), note: 'Tồn kho khi tạo sản phẩm' });
    res.status(201).json({ success: true, product: p });
  });

  app.put('/api/products/:id', requirePerm('canManageProducts'), (req, res) => {
    const p = dbStore.products.find(x => x.id === req.params.id);
    if (!p) return res.status(404).json({ error: 'Không tìm thấy sản phẩm' });
    const patch = sanitizeProductPatch(req.body);
    if (patch.sku && patch.sku !== p.sku && dbStore.products.some(x => x.sku === patch.sku)) {
      return res.status(409).json({ error: `SKU ${patch.sku} đã tồn tại` });
    }
    if (patch.prices && !patch.prices.LE) return res.status(400).json({ error: 'Cần giá bán lẻ (LE)' });
    const dupCode = barcodeTakenBy(patch.barcode, p.id);
    if (dupCode) return res.status(409).json({ error: `Mã vạch ${patch.barcode} đã gắn cho ${dupCode.sku} – ${dupCode.name}` });
    delete patch.stock; // stock only changes through warehouse vouchers and orders
    Object.assign(p, patch, { updatedAt: nowIso() });
    res.json({ success: true, product: p });
  });

  app.delete('/api/products/:id', requirePerm('canManageProducts'), (req, res) => {
    const idx = dbStore.products.findIndex(x => x.id === req.params.id);
    if (idx < 0) return res.status(404).json({ error: 'Không tìm thấy sản phẩm' });
    // Sold, or has warehouse history (lots / stock card): archive, never delete —
    // deleting would orphan its lots and break the stock card and lot trace.
    const id = req.params.id;
    if (dbStore.orders.some(o => o.items.some(i => i.productId === id)) ||
        dbStore.lots.some(l => l.productId === id) || dbStore.stockMoves.some(m => m.productId === id)) {
      dbStore.products[idx].status = 'Ngừng bán';
      return res.json({ success: true, archived: true, product: dbStore.products[idx] });
    }
    dbStore.products.splice(idx, 1);
    res.json({ success: true });
  });

  // ================================================================ orders
  app.get('/api/orders', requirePerm('canViewOrders'), (req, res) => {
    const { status, customerId, type, salesRep, from, to, search, paymentStatus } = req.query as Record<string, string | undefined>;
    let rows = scopeList(req, [...dbStore.orders], o => o.branchId);
    if (isRep(req)) rows = rows.filter(o => o.salesRep === actor(req) || o.createdBy === actor(req));
    if (status) rows = rows.filter(o => o.status === status);
    if (paymentStatus) rows = rows.filter(o => o.paymentStatus === paymentStatus);
    if (customerId) rows = rows.filter(o => o.customerId === customerId);
    if (type === 'B2B' || type === 'B2C') rows = rows.filter(o => o.customerType === type);
    if (salesRep) rows = rows.filter(o => o.salesRep === salesRep);
    if (from) rows = rows.filter(o => dayOf(o.createdAt) >= from);
    if (to) rows = rows.filter(o => dayOf(o.createdAt) <= to);
    if (search) {
      const s = search.toLowerCase().trim();
      rows = rows.filter(o => o.code.toLowerCase().includes(s) || o.customerName.toLowerCase().includes(s) || digitsOnly(o.customerPhone).includes(digitsOnly(s) || '§'));
    }
    rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const p = pageOf(rows, req.query);
    res.json({ orders: p.page, total: p.total, limit: p.limit, offset: p.offset });
  });

  app.get('/api/orders/:id', requirePerm('canViewOrders'), (req, res) => {
    const o = dbStore.orders.find(x => x.id === req.params.id || x.code === req.params.id);
    if (!o) return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
    if (!canAccessBranch(req, o.branchId)) return res.status(403).json({ error: 'Đơn hàng thuộc chi nhánh khác' });
    // Same rule as the list: a field rep sees only their own orders.
    if (isRep(req) && o.salesRep !== actor(req) && o.createdBy !== actor(req)) return res.status(403).json({ error: 'Đây không phải đơn của bạn' });
    res.json({ order: o });
  });

  app.post('/api/orders', requirePerm('canManageOrders'), (req, res) => {
    const body = req.body || {};
    const c = dbStore.customers.find(x => x.id === body.customerId);
    if (!c) return res.status(400).json({ error: 'Chưa chọn khách hàng hợp lệ' });
    if (!canAccessBranch(req, c.branchId)) return res.status(403).json({ error: 'Khách hàng thuộc chi nhánh khác' });
    if (c.status === 'Ngừng giao dịch') return res.status(400).json({ error: 'Khách hàng đã ngừng giao dịch' });

    const poNumber = str(body.poNumber, 60);
    const dupPo = findDuplicatePo(dbStore.orders, c.id, poNumber);
    if (dupPo && !body.allowDuplicatePo) {
      return res.status(409).json({ error: `PO ${poNumber} của khách này đã lên đơn ${dupPo.code}`, duplicateOf: { orderId: dupPo.id, code: dupPo.code } });
    }
    const priced = priceOrder(req, c, body);
    if ('error' in priced) return res.status(400).json({ error: priced.error });
    const { items, totals, promotionCode, promotionDiscount, pointsRedeemed, pointsDiscount, reasons, warehouseId } = priced;

    const upfrontWanted = Math.min(totals.total, Math.max(0, num(body.payment?.amount) || 0));
    const payMethod = str(body.payment?.method) || 'Tiền mặt';
    const createdAt = nowIso();
    const o: OrderRecord = {
      id: `ord-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      code: orderCode(),
      customerId: c.id, customerName: c.name, customerPhone: c.phone, customerType: c.type,
      branchId: c.branchId,
      channel: str(body.channel) || (c.type === 'B2B' ? 'Sales thị trường' : 'Zalo'),
      salesRep: str(body.salesRep) || c.assignedRep || actor(req),
      priceTier: c.priceTier,
      items,
      ...totals,
      promotionCode,
      promotionDiscount: promotionDiscount || undefined,
      pointsRedeemed: pointsRedeemed || undefined,
      pointsDiscount: pointsDiscount || undefined,
      warehouseId: warehouseId !== MAIN_WAREHOUSE ? warehouseId : undefined,
      paidAmount: 0,
      paymentStatus: 'Chưa thanh toán',
      payments: [],
      status: 'Chờ duyệt',
      dueDate: c.type === 'B2B' && c.paymentTermDays ? addDays(dayOf(createdAt), c.paymentTermDays) : dayOf(createdAt),
      deliveryAddress: str(body.deliveryAddress) || c.address,
      expectedDeliveryDate: str(body.expectedDeliveryDate, 10),
      visitId: str(body.visitId, 80),
      poNumber,
      poDate: /^\d{4}-\d{2}-\d{2}$/.test(String(body.poDate || '')) ? String(body.poDate) : undefined,
      notes: str(body.notes, 2000),
      createdBy: actor(req),
      createdAt,
    };
    // Points are spent as soon as the order exists (given back if it is cancelled).
    if (pointsRedeemed) {
      c.loyaltyPoints = (c.loyaltyPoints || 0) - pointsRedeemed;
      logPoints(c.id, -pointsRedeemed, 'Dùng điểm trừ tiền đơn', o.code, actor(req));
    }
    dbStore.orders.unshift(o);
    // Upfront payment (cash / transfer / prepaid balance). With prepaid balance the
    // amount actually applied may be smaller — the approval check uses what was paid.
    if (upfrontWanted > 0) {
      const r = recordOrderPayment(o, upfrontWanted, payMethod, str(body.payment?.reference), actor(req));
      if ('error' in r && payMethod === CREDIT_METHOD) {
        dbStore.orders.shift();
        if (pointsRedeemed) { c.loyaltyPoints = (c.loyaltyPoints || 0) + pointsRedeemed; logPoints(c.id, pointsRedeemed, 'Hoàn điểm (đơn không tạo được)', o.code, actor(req)); }
        return res.status(400).json({ error: r.error });
      }
    }
    const finalReasons = approvalReasons(c, c.outstandingDebt || 0, {
      items, ...totals, paidAmount: o.paidAmount, discountAmount: Math.max(0, totals.discountAmount - promotionDiscount - pointsDiscount),
    }, maxDaysOverdueOf(c.id));
    if (!finalReasons.length) {
      o.status = 'Đã xác nhận';
      commitOrderStock(dbStore, o, actor(req));
    } else {
      o.approvalReasons = finalReasons;
    }
    void reasons;
    if (o.visitId) {
      const v = dbStore.visits.find(x => x.id === o.visitId);
      if (v) v.orderId = o.id;
    }
    recomputeCustomer(c.id);
    if (poNumber) { rememberPoAliases(c.id, body.poAliases); rememberPoLayout(c.id, body.poFingerprint); }
    autoSendNewOrder(o, actor(req));
    res.status(201).json({ success: true, order: o, needsApproval: finalReasons.length > 0 });
  });

  /**
   * Edit an order that is still waiting for approval (lines, discounts, promotion,
   * points, delivery info). Recalculated exactly like a new order: if nothing
   * needs approval any more it is confirmed and the stock issued.
   */
  app.put('/api/orders/:id', requirePerm('canManageOrders'), (req, res) => {
    const o = dbStore.orders.find(x => x.id === req.params.id);
    if (!o) return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
    if (!canAccessBranch(req, o.branchId)) return res.status(403).json({ error: 'Đơn hàng thuộc chi nhánh khác' });
    if (isRep(req) && o.salesRep !== actor(req) && o.createdBy !== actor(req)) return res.status(403).json({ error: 'Đây không phải đơn của bạn' });
    if (o.status !== 'Chờ duyệt') return res.status(400).json({ error: `Chỉ sửa được đơn đang chờ duyệt (đơn đang "${o.status}")` });
    const c = dbStore.customers.find(x => x.id === o.customerId);
    if (!c) return res.status(400).json({ error: 'Khách hàng của đơn không còn tồn tại' });
    const body = req.body || {};

    // Give the order's points back while re-pricing, so they can be re-spent.
    const heldPoints = o.pointsRedeemed || 0;
    c.loyaltyPoints = (c.loyaltyPoints || 0) + heldPoints;
    const priced = priceOrder(req, c, { ...body, warehouseId: body.warehouseId ?? o.warehouseId }, o);
    if ('error' in priced) { c.loyaltyPoints -= heldPoints; return res.status(400).json({ error: priced.error }); }
    const { items, totals, promotionCode, promotionDiscount, pointsRedeemed, pointsDiscount, warehouseId } = priced;
    if (totals.total < o.paidAmount) { c.loyaltyPoints -= heldPoints; return res.status(400).json({ error: `Tổng mới (${totals.total.toLocaleString('vi-VN')}đ) nhỏ hơn số đã thu (${o.paidAmount.toLocaleString('vi-VN')}đ)` }); }
    c.loyaltyPoints -= pointsRedeemed;
    if (pointsRedeemed !== heldPoints) logPoints(c.id, heldPoints - pointsRedeemed, 'Sửa điểm dùng cho đơn', o.code, actor(req));

    Object.assign(o, {
      items, ...totals, promotionCode, promotionDiscount: promotionDiscount || undefined,
      pointsRedeemed: pointsRedeemed || undefined, pointsDiscount: pointsDiscount || undefined,
      warehouseId: warehouseId !== MAIN_WAREHOUSE ? warehouseId : undefined,
      paymentStatus: paymentStatusOf(totals.total, o.paidAmount),
      editedAt: nowIso(), editedBy: actor(req), updatedAt: nowIso(),
    });
    if ('deliveryAddress' in body) o.deliveryAddress = str(body.deliveryAddress) || c.address;
    if ('expectedDeliveryDate' in body) o.expectedDeliveryDate = str(body.expectedDeliveryDate, 10);
    if ('notes' in body) o.notes = str(body.notes, 2000);
    if ('channel' in body && str(body.channel)) o.channel = str(body.channel)!;
    if ('poNumber' in body) o.poNumber = str(body.poNumber, 60);
    if ('poDate' in body) o.poDate = /^\d{4}-\d{2}-\d{2}$/.test(String(body.poDate || '')) ? String(body.poDate) : undefined;

    const reasons = approvalReasons(c, c.outstandingDebt || 0, {
      items, ...totals, paidAmount: o.paidAmount, discountAmount: Math.max(0, totals.discountAmount - promotionDiscount - pointsDiscount),
    }, maxDaysOverdueOf(c.id));
    if (!reasons.length) {
      try { commitOrderStock(dbStore, o, actor(req)); } catch (e: any) {
        if (e instanceof StockError) return res.status(400).json({ error: e.message });
        throw e;
      }
      o.status = 'Đã xác nhận';
      o.approvalReasons = undefined;
    } else {
      o.approvalReasons = reasons;
    }
    recomputeCustomer(c.id);
    res.json({ success: true, order: o, needsApproval: reasons.length > 0 });
  });

  /**
   * Partial return (trả hàng một phần) of a delivered / in-delivery order.
   * Body: { lines: [{ productId, quantity, isGift? }], reason, refundMethod }.
   * Goods go back into the lots they came from; the order total shrinks; money
   * paid above the new total is refunded / offset / kept as prepaid balance.
   */
  app.post('/api/orders/:id/returns', requirePerm('canApproveOrders'), (req, res) => {
    const o = dbStore.orders.find(x => x.id === req.params.id);
    if (!o) return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
    if (!canAccessBranch(req, o.branchId)) return res.status(403).json({ error: 'Đơn hàng thuộc chi nhánh khác' });
    if (o.status !== 'Đang giao' && o.status !== 'Đã giao') return res.status(400).json({ error: 'Chỉ trả hàng cho đơn đang giao / đã giao' });
    const reason = str(req.body?.reason, 500);
    if (!reason) return res.status(400).json({ error: 'Cần lý do trả hàng' });
    let plan: ReturnType<typeof planReturn>;
    try { plan = planReturn(o, req.body?.lines); } catch (e: any) { return res.status(400).json({ error: e.message }); }

    const code = nextVoucherCode('TH', dbStore.orders.flatMap(x => (x.returns || []).map(r => r.code)));
    for (const l of plan.lines) returnOrderUnits(dbStore, o, l.productId, l.quantity, actor(req), code);
    applyReturnToOrder(o, plan);
    const c = dbStore.customers.find(x => x.id === o.customerId);
    // Points spent on the returned share come back; points earned shrink to the new total.
    if (c && plan.pointsBack) {
      c.loyaltyPoints = (c.loyaltyPoints || 0) + plan.pointsBack;
      logPoints(c.id, plan.pointsBack, 'Hoàn điểm trả hàng', code, actor(req));
    }
    if (c && o.pointsEarned) {
      const keep = pointsForAmount(o.total);
      const back = Math.max(0, o.pointsEarned - keep);
      if (back) {
        c.loyaltyPoints = Math.max(0, (c.loyaltyPoints || 0) - back);
        c.lifetimePoints = Math.max(0, (c.lifetimePoints || 0) - back);
        o.pointsEarned = keep;
        logPoints(c.id, -back, 'Thu hồi điểm trả hàng', code, actor(req));
      }
    }
    const refundMethod = str(req.body?.refundMethod, 50) || 'Tiền mặt';
    // A complete return leaves nothing to pay for (shipping included) → give back everything.
    const giveBack = plan.complete ? o.paidAmount : Math.max(0, o.paidAmount - o.total);
    const refund = giveBack > 0 ? refundOrderPayments(o, refundMethod, actor(req), giveBack) : undefined;
    (o.returns ||= []).push({ id: `ret-${Date.now()}`, code, lines: plan.lines, amount: plan.amount, reason, refundMethod: refund ? refundMethod : undefined, at: nowIso(), by: actor(req) });
    if (plan.complete) {
      o.status = 'Trả hàng';
      o.cancelledReason = reason;
    }
    o.paymentStatus = paymentStatusOf(o.total, o.paidAmount);
    o.updatedAt = nowIso();
    recomputeCustomer(o.customerId);
    res.json({ success: true, order: o, returned: plan.amount, refund, code });
  });

  app.post('/api/orders/:id/approve', requirePerm('canApproveOrders'), (req, res) => {
    const o = dbStore.orders.find(x => x.id === req.params.id);
    if (!o) return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
    if (!canAccessBranch(req, o.branchId)) return res.status(403).json({ error: 'Đơn hàng thuộc chi nhánh khác' });
    if (o.status !== 'Chờ duyệt') return res.status(400).json({ error: `Đơn đang ở trạng thái "${o.status}"` });
    try {
      commitOrderStock(dbStore, o, actor(req));
    } catch (e: any) {
      if (e instanceof StockError) return res.status(400).json({ error: e.message });
      throw e;
    }
    o.status = 'Đã xác nhận';
    o.approvedBy = actor(req);
    o.approvedAt = nowIso();
    o.updatedAt = o.approvedAt;
    recomputeCustomer(o.customerId);
    res.json({ success: true, order: o });
  });

  app.post('/api/orders/:id/status', (req, res) => {
    const o = dbStore.orders.find(x => x.id === req.params.id);
    if (!o) return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
    if (!canAccessBranch(req, o.branchId)) return res.status(403).json({ error: 'Đơn hàng thuộc chi nhánh khác' });
    const to = req.body?.status as OrderStatus;
    const needed = TRANSITIONS[o.status]?.[to];
    if (!needed) return res.status(400).json({ error: `Không thể chuyển "${o.status}" → "${to}"` });
    if (!hasPerm(req.authUser?.role, needed)) return res.status(403).json({ error: 'Vai trò của bạn không được phép thực hiện thao tác này' });
    if (isRep(req) && o.salesRep !== actor(req) && o.createdBy !== actor(req)) {
      return res.status(403).json({ error: 'Đây không phải đơn của bạn' });
    }
    // The goods of an order on a finished-goods issue note (PXK) have physically left the warehouse:
    // cancelling or returning it puts them back into stock, so say why (the note shows the order as cancelled).
    if (to === 'Đã huỷ' || to === 'Trả hàng') {
      const pxk = dbStore.inventoryVouchers.find(v => v.kind === 'fg' && v.lines.some(l => l.orderId === o.id));
      if (pxk && !str(req.body?.reason, 500)) {
        return res.status(400).json({ error: `Đơn đã xuất kho theo phiếu ${pxk.code} — ghi rõ lý do ${to === 'Đã huỷ' ? 'huỷ' : 'trả hàng'} (hàng đã quay về kho chưa?)` });
      }
    }
    const wasCommitted = isRevenueOrder(o);
    o.status = to;
    o.updatedAt = nowIso();
    if (to === 'Đã giao') o.deliveredAt = o.updatedAt;
    let refund: ReturnType<typeof refundOrderPayments> | undefined;
    if (to === 'Đã huỷ' || to === 'Trả hàng') {
      o.cancelledReason = str(req.body?.reason, 500);
      // Money already taken on this order must go somewhere — back to the
      // customer, or netted against their other open orders.
      if (o.paidAmount > 0) refund = refundOrderPayments(o, str(req.body?.refundMethod, 50) || 'Tiền mặt', actor(req));
      if (wasCommitted) releaseOrderStock(dbStore, o, to === 'Trả hàng' ? 'Nhập trả hàng' : 'Hoàn kho huỷ đơn', actor(req));
      // Returned goods: take back any loyalty points the order earned.
      if (o.pointsEarned) {
        const c = dbStore.customers.find(x => x.id === o.customerId);
        if (c) {
          c.loyaltyPoints = Math.max(0, (c.loyaltyPoints || 0) - o.pointsEarned);
          c.lifetimePoints = Math.max(0, (c.lifetimePoints || 0) - o.pointsEarned);
          logPoints(c.id, -o.pointsEarned, to === 'Trả hàng' ? 'Thu hồi điểm trả hàng' : 'Thu hồi điểm huỷ đơn', o.code, actor(req));
        }
        o.pointsEarned = 0;
      }
      // Points the customer spent on this order come back.
      if (o.pointsRedeemed) {
        const c = dbStore.customers.find(x => x.id === o.customerId);
        if (c) {
          c.loyaltyPoints = (c.loyaltyPoints || 0) + o.pointsRedeemed;
          logPoints(c.id, o.pointsRedeemed, 'Hoàn điểm đã dùng', o.code, actor(req));
        }
        o.pointsRedeemed = 0;
      }
    }
    creditPoints(o);
    recomputeCustomer(o.customerId);
    res.json({ success: true, order: o, refund });
  });

  app.post('/api/orders/:id/payments', requirePerm('canManageOrders'), (req, res) => {
    const o = dbStore.orders.find(x => x.id === req.params.id);
    if (!o) return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
    if (!canAccessBranch(req, o.branchId)) return res.status(403).json({ error: 'Đơn hàng thuộc chi nhánh khác' });
    const amount = Math.round(Number(req.body?.amount));
    const balance = o.total - o.paidAmount;
    // Manual entry: refuse an overpayment outright (likely a typo) rather than capping it.
    if (Number.isFinite(amount) && amount > balance + 0.5) return res.status(400).json({ error: `Số tiền vượt quá công nợ còn lại (${balance.toLocaleString('vi-VN')}đ)` });
    const r = recordOrderPayment(o, amount, str(req.body?.method) || 'Chuyển khoản', str(req.body?.reference), actor(req));
    if ('error' in r) return res.status(400).json({ error: r.error });
    res.json({ success: true, order: o });
  });

  app.get('/api/receivables', requirePerm('canViewReceivables'), (req, res) => {
    let orders = scopeList(req, dbStore.orders, o => o.branchId);
    if (isRep(req)) orders = orders.filter(o => o.salesRep === actor(req));
    const rows = receivables(orders);
    const byCustomer = new Map<string, { customerId: string; customerName: string; balance: number; overdue: number; maxDaysOverdue: number; creditLimit: number }>();
    for (const r of rows) {
      const c = dbStore.customers.find(x => x.id === r.customerId);
      const a = byCustomer.get(r.customerId) || { customerId: r.customerId, customerName: r.customerName, balance: 0, overdue: 0, maxDaysOverdue: 0, creditLimit: c?.creditLimit || 0 };
      a.balance += r.balance;
      if (r.daysOverdue > 0) a.overdue += r.balance;
      a.maxDaysOverdue = Math.max(a.maxDaysOverdue, r.daysOverdue);
      byCustomer.set(r.customerId, a);
    }
    res.json({
      rows,
      byCustomer: [...byCustomer.values()].sort((a, b) => b.overdue - a.overdue || b.balance - a.balance),
      total: rows.reduce((s, r) => s + r.balance, 0),
      overdue: rows.filter(r => r.daysOverdue > 0).reduce((s, r) => s + r.balance, 0),
    });
  });

  // ================================================================ visits
  app.get('/api/visits', requirePerm('canViewSales'), (req, res) => {
    const { date, from, to, salesRep, status, customerId } = req.query as Record<string, string | undefined>;
    let rows = scopeList(req, [...dbStore.visits], v => v.branchId);
    if (isRep(req)) rows = rows.filter(v => v.salesRep === actor(req));
    if (date) rows = rows.filter(v => v.plannedDate === date);
    if (from) rows = rows.filter(v => v.plannedDate >= from);
    if (to) rows = rows.filter(v => v.plannedDate <= to);
    if (salesRep) rows = rows.filter(v => v.salesRep === salesRep);
    if (status) rows = rows.filter(v => v.status === status);
    if (customerId) rows = rows.filter(v => v.customerId === customerId);
    rows.sort((a, b) => a.plannedDate.localeCompare(b.plannedDate) || a.customerName.localeCompare(b.customerName));
    const p = pageOf(rows, req.query);
    res.json({ visits: p.page, total: p.total, limit: p.limit, offset: p.offset });
  });

  app.post('/api/visits', requirePerm('canManageVisits'), (req, res) => {
    const body = req.body || {};
    const ids: string[] = Array.isArray(body.customerIds) ? body.customerIds : [body.customerId];
    const plannedDate = str(body.plannedDate, 10) || ymd(new Date());
    const rep = isRep(req) ? actor(req) : (str(body.salesRep) || actor(req));
    const created: VisitRecord[] = [];
    for (const id of ids) {
      const c = dbStore.customers.find(x => x.id === id);
      if (!c || !canAccessBranch(req, c.branchId)) continue;
      if (dbStore.visits.some(v => v.customerId === c.id && v.plannedDate === plannedDate && v.salesRep === rep && v.status !== 'Bỏ lỡ')) continue;
      const v: VisitRecord = {
        id: `vis-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        customerId: c.id, customerName: c.name, customerAddress: c.address,
        salesRep: rep, branchId: c.branchId, plannedDate,
        purpose: str(body.purpose) || 'Lấy đơn',
        status: 'Kế hoạch',
        notes: str(body.notes, 1000),
        createdAt: nowIso(),
      };
      dbStore.visits.push(v);
      created.push(v);
    }
    if (!created.length) return res.status(400).json({ error: 'Không tạo được lịch viếng thăm (khách không hợp lệ hoặc đã có lịch trong ngày)' });
    res.status(201).json({ success: true, visits: created });
  });

  const findVisit = (req: Request) => {
    const v = dbStore.visits.find(x => x.id === req.params.id);
    if (!v) return { error: [404, 'Không tìm thấy lịch viếng thăm'] as const };
    if (!canAccessBranch(req, v.branchId)) return { error: [403, 'Lịch thuộc chi nhánh khác'] as const };
    if (isRep(req) && v.salesRep !== actor(req)) return { error: [403, 'Đây không phải lịch của bạn'] as const };
    return { v };
  };

  app.post('/api/visits/:id/check-in', requirePerm('canManageVisits'), (req, res) => {
    const { v, error } = findVisit(req);
    if (error) return res.status(error[0]).json({ error: error[1] });
    if (v!.status !== 'Kế hoạch') return res.status(400).json({ error: `Lịch đang ở trạng thái "${v!.status}"` });
    const loc = req.body?.location;
    v!.checkInAt = nowIso();
    v!.status = 'Đã check-in';
    if (loc && Number.isFinite(Number(loc.lat)) && Number.isFinite(Number(loc.lng))) {
      v!.checkInLocation = { lat: Number(loc.lat), lng: Number(loc.lng), accuracy: num(loc.accuracy) };
      const c = dbStore.customers.find(x => x.id === v!.customerId);
      if (c?.location) {
        v!.distanceMeters = distanceMeters(c.location, v!.checkInLocation);
        v!.locationFlag = v!.distanceMeters > CHECKIN_MAX_DISTANCE_M;
      } else if (c && req.body?.saveAsOutletLocation) {
        c.location = { lat: v!.checkInLocation.lat, lng: v!.checkInLocation.lng };
      }
    }
    res.json({ success: true, visit: v });
  });

  app.post('/api/visits/:id/check-out', requirePerm('canManageVisits'), (req, res) => {
    const { v, error } = findVisit(req);
    if (error) return res.status(error[0]).json({ error: error[1] });
    if (v!.status !== 'Đã check-in') return res.status(400).json({ error: 'Cần check-in trước khi kết thúc viếng thăm' });
    const b = req.body || {};
    v!.status = 'Hoàn thành';
    v!.checkOutAt = nowIso();
    v!.outcome = str(b.outcome, 200);
    v!.notes = str(b.notes, 2000) ?? v!.notes;
    if (b.orderId && dbStore.orders.some(o => o.id === b.orderId)) v!.orderId = b.orderId;
    // Cash collected on the visit is netted against the outlet's oldest open orders.
    const collected = Math.max(0, Math.round(num(b.collectedAmount) || 0));
    let collection: ReturnType<typeof allocateCollection> | undefined;
    if (collected > 0) {
      collection = allocateCollection(v!.customerId, collected, str(b.collectionMethod) || 'Tiền mặt', `Viếng thăm ${v!.id}`, actor(req));
      v!.collectedAmount = collected - collection.unallocated || undefined;
      if (collection.unallocated > 0) {
        // More than the outlet owed: keep it as prepaid balance for its next orders.
        adjustCredit(v!.customerId, collection.unallocated, 'Thu thừa khi viếng thăm', `Viếng thăm ${v!.id}`, actor(req));
        v!.notes = [v!.notes, `Thu thừa ${collection.unallocated.toLocaleString('vi-VN')}đ so với công nợ — đã ghi vào số dư trả trước của khách.`].filter(Boolean).join('\n');
      }
    }
    if (Array.isArray(b.stockCheck)) {
      v!.stockCheck = b.stockCheck
        .filter((s: any) => s && s.productId && Number.isFinite(Number(s.quantity)))
        .map((s: any) => ({ productId: String(s.productId), quantity: Number(s.quantity) }));
    }
    if (Array.isArray(b.photoFileIds)) v!.photoFileIds = b.photoFileIds.map(String).slice(0, 10);
    res.json({ success: true, visit: v, collection });
  });

  app.put('/api/visits/:id', requirePerm('canManageVisits'), (req, res) => {
    const { v, error } = findVisit(req);
    if (error) return res.status(error[0]).json({ error: error[1] });
    const b = req.body || {};
    if (b.plannedDate && v!.status === 'Kế hoạch') v!.plannedDate = String(b.plannedDate).slice(0, 10);
    if (b.purpose) v!.purpose = str(b.purpose)!;
    if (b.notes !== undefined) v!.notes = str(b.notes, 2000);
    if (b.status === 'Bỏ lỡ' && v!.status === 'Kế hoạch') v!.status = 'Bỏ lỡ';
    if (b.salesRep && !isRep(req)) v!.salesRep = str(b.salesRep)!;
    res.json({ success: true, visit: v });
  });

  // ================================================================ analytics
  app.get('/api/commerce/dashboard', (req, res) => {
    const today = ymd(new Date());
    const from = String(req.query.from || addDays(today, -29)).slice(0, 10);
    const to = String(req.query.to || today).slice(0, 10);
    let orders = scopeList(req, dbStore.orders, o => o.branchId);
    const seesAll = hasPerm(req.authUser?.role, 'canViewFinancialBI');
    if (!seesAll) orders = orders.filter(o => o.salesRep === actor(req) || o.createdBy === actor(req));
    const customers = scopeList(req, dbStore.customers, c => c.branchId);
    const sellable = (p: ProductRecord) => (dbStore.lots.some(l => l.productId === p.id) ? sellableQty(dbStore, p.id) : p.stock);
    res.json({ ...commerceDashboard(customers, orders, dbStore.products, from, to, new Date(), sellable), scope: seesAll ? 'company' : 'mine' });
  });

  /** Gross margin (lãi gộp) by product / customer / rep / month. */
  app.get('/api/commerce/margin', requirePerm('canViewFinancialBI'), (req, res) => {
    const today = ymd(new Date());
    const from = String(req.query.from || `${today.slice(0, 7)}-01`).slice(0, 10);
    const to = String(req.query.to || today).slice(0, 10);
    const g = String(req.query.groupBy || 'product');
    const groupBy = (['product', 'customer', 'rep', 'month'].includes(g) ? g : 'product') as MarginGroup;
    res.json(grossMargin(scopeList(req, dbStore.orders, o => o.branchId), dbStore.products, dbStore.lots, from, to, groupBy));
  });

  /** Everything a printed delivery note / sales invoice needs (seller, buyer, lines, lots). */
  app.get('/api/orders/:id/print', requirePerm('canViewOrders'), (req, res) => {
    const o = dbStore.orders.find(x => x.id === req.params.id);
    if (!o) return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
    if (!canAccessBranch(req, o.branchId)) return res.status(403).json({ error: 'Đơn hàng thuộc chi nhánh khác' });
    if (isRep(req) && o.salesRep !== actor(req) && o.createdBy !== actor(req)) return res.status(403).json({ error: 'Đây không phải đơn của bạn' });
    const c = dbStore.customers.find(x => x.id === o.customerId);
    const wh = warehouseList(dbStore.collections).find(w => w.id === (o.warehouseId || MAIN_WAREHOUSE));
    const debt = hasPerm(req.authUser?.role, 'canViewReceivables') ? c?.outstandingDebt : undefined;
    res.json({
      order: o, seller: companyInfo(), warehouse: wh,
      buyer: c ? { name: c.name, companyName: c.companyName, taxCode: c.taxCode, address: c.address, phone: c.phone, contactPerson: c.contactPerson, code: c.code } : undefined,
      vatRates: Object.fromEntries(o.items.map(i => [i.productId, dbStore.products.find(p => p.id === i.productId)?.vatRate ?? 0])),
      customerDebt: debt,
    });
  });

  /** Issue the e-invoice (hoá đơn điện tử) for a confirmed order. */
  app.post('/api/orders/:id/einvoice', requirePerm('canApproveOrders'), async (req, res) => {
    const o = dbStore.orders.find(x => x.id === req.params.id);
    if (!o) return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
    if (!canAccessBranch(req, o.branchId)) return res.status(403).json({ error: 'Đơn hàng thuộc chi nhánh khác' });
    if (!isRevenueOrder(o)) return res.status(400).json({ error: 'Chỉ xuất hoá đơn cho đơn đã xác nhận / đang giao / đã giao' });
    if (o.einvoice && o.einvoice.mode === 'live') return res.status(409).json({ error: `Đơn đã có hoá đơn số ${o.einvoice.number}` });
    const c = dbStore.customers.find(x => x.id === o.customerId);
    const b = req.body || {};
    const payload = buildInvoicePayload(o, c, dbStore.products, { name: str(b.buyerName, 200), taxCode: str(b.taxCode, 20), address: str(b.address, 300), email: str(b.email, 200) });
    const r = await issueEInvoice(payload, actor(req));
    if ('error' in r) return res.status(502).json({ error: r.error });
    o.einvoice = r.invoice;
    o.updatedAt = nowIso();
    res.json({ success: true, order: o, invoice: r.invoice });
  });

  app.get('/api/commerce/kpi', requirePerm('canViewSales'), (req, res) => {
    const month = String(req.query.month || ymd(new Date()).slice(0, 7)).slice(0, 7);
    const targets = (dbStore.collections.salesTargets || []) as SalesTarget[];
    let rows = repKpis(month, scopeList(req, dbStore.orders, o => o.branchId), scopeList(req, dbStore.visits, v => v.branchId), dbStore.customers, targets);
    if (isRep(req)) rows = rows.filter(r => r.salesRep === actor(req));
    res.json({ month, rows });
  });

  app.get('/api/commerce/repurchase-due', requirePerm('canViewCustomers'), (req, res) => {
    const ahead = Math.min(60, Math.max(0, Number(req.query.aheadDays) || 7));
    const rows = repurchaseDue(scopeList(req, dbStore.customers, c => c.branchId), dbStore.orders, dbStore.products, new Date(), ahead);
    res.json({ rows, total: rows.length });
  });

  app.get('/api/commerce/inactive-accounts', requirePerm('canViewSales'), (req, res) => {
    let rows = inactiveAccounts(scopeList(req, dbStore.customers, c => c.branchId));
    if (isRep(req)) rows = rows.filter(r => r.customer.assignedRep === actor(req));
    res.json({ rows: rows.map(r => ({ ...r.customer, daysSinceLastOrder: r.daysSinceLastOrder, limitDays: r.limit })), total: rows.length });
  });
}
