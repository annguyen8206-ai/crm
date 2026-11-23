/**
 * Order follow-up rules that are pure (no store access): partial returns,
 * loyalty-point redemption value and gross-margin reporting.
 */
import type { OrderRecord, OrderItem, ProductRecord } from './commerce-types';
import type { LotRecord } from './inventory';
import { isRevenueOrder } from './commerce';
import { dayOf } from './dates';

/** VND one loyalty point is worth when spent on an order (default 100đ ≈ 1% back at 10.000đ/point). */
export const POINT_VALUE_VND = Number(process.env.LOYALTY_POINT_VALUE || 100);

// ---------------------------------------------------------------- partial returns

export interface ReturnLineInput { productId: string; quantity: number; isGift?: boolean }

export interface ReturnPlan {
  lines: Array<{ productId: string; sku: string; name: string; quantity: number; amount: number; isGift?: boolean }>;
  /** Value credited back (line value less the prorated order discount; shipping is not refunded). */
  amount: number;
  /** Order figures after the return. */
  after: { subtotal: number; discountAmount: number; promotionDiscount?: number; pointsDiscount?: number; total: number };
  /** Loyalty points (spent on this order) to give back, proportional to the returned value. */
  pointsBack: number;
  /** Every unit has now come back. */
  complete: boolean;
}

const itemKey = (productId: string, isGift?: boolean) => `${productId}|${isGift ? 'g' : 'p'}`;

/** Work out a partial return without changing anything. Throws on invalid input. */
export function planReturn(order: OrderRecord, input: ReturnLineInput[]): ReturnPlan {
  if (!Array.isArray(input) || !input.length) throw new Error('Chọn ít nhất 1 sản phẩm trả lại');
  const want = new Map<string, number>();
  for (const l of input) {
    const q = Math.round(Number(l?.quantity));
    if (!l?.productId || !Number.isFinite(q) || q <= 0) continue;
    const k = itemKey(l.productId, l.isGift);
    want.set(k, (want.get(k) || 0) + q);
  }
  if (!want.size) throw new Error('Số lượng trả không hợp lệ');
  const lines: ReturnPlan['lines'] = [];
  let removed = 0;
  for (const [k, q] of want) {
    const it = order.items.find(i => itemKey(i.productId, i.isGift) === k);
    if (!it) throw new Error(`Sản phẩm không có trong đơn ${order.code}`);
    if (q > it.quantity) throw new Error(`${it.sku}: chỉ còn ${it.quantity} ${it.unit} có thể trả`);
    const amount = Math.round((it.lineTotal / it.quantity) * q);
    removed += amount;
    lines.push({ productId: it.productId, sku: it.sku, name: it.name, quantity: q, amount, isGift: it.isGift || undefined });
  }
  const subtotal = order.subtotal - removed;
  const ratio = order.subtotal > 0 ? subtotal / order.subtotal : 0;
  const scale = (n?: number) => (n ? Math.round(n * ratio) : n);
  const discountAmount = Math.round(order.discountAmount * ratio);
  const total = Math.max(0, subtotal - discountAmount + order.shippingFee);
  const complete = order.items.every(i => i.quantity - (want.get(itemKey(i.productId, i.isGift)) || 0) <= 0);
  return {
    lines,
    amount: order.total - total,
    after: { subtotal, discountAmount, promotionDiscount: scale(order.promotionDiscount), pointsDiscount: scale(order.pointsDiscount), total },
    pointsBack: order.pointsRedeemed ? Math.floor(order.pointsRedeemed * (1 - ratio)) : 0,
    complete,
  };
}

/** Apply a planned return to the order's lines and totals (stock / money handled by the caller). */
export function applyReturnToOrder(order: OrderRecord, plan: ReturnPlan): void {
  for (const l of plan.lines) {
    const it = order.items.find(i => itemKey(i.productId, i.isGift) === itemKey(l.productId, l.isGift)) as OrderItem;
    const unitNet = it.quantity ? it.lineTotal / it.quantity : 0;
    it.quantity -= l.quantity;
    it.returnedQty = (it.returnedQty || 0) + l.quantity;
    it.lineTotal = Math.round(unitNet * it.quantity);
  }
  // Rounding: keep the sum of lines equal to the subtotal.
  order.subtotal = order.items.reduce((s, i) => s + i.lineTotal, 0);
  order.discountAmount = Math.min(order.subtotal, plan.after.discountAmount);
  order.promotionDiscount = plan.after.promotionDiscount || undefined;
  order.pointsDiscount = plan.after.pointsDiscount || undefined;
  if (plan.pointsBack) order.pointsRedeemed = Math.max(0, (order.pointsRedeemed || 0) - plan.pointsBack) || undefined;
  order.total = Math.max(0, order.subtotal - order.discountAmount + order.shippingFee);
}

// ---------------------------------------------------------------- gross margin

export type MarginGroup = 'product' | 'customer' | 'rep' | 'month';

export interface MarginRow {
  key: string; label: string; sub?: string;
  quantity: number;
  revenue: number;          // after line + order discounts, VAT included, excl. shipping
  revenueExVat: number;
  cogs: number;             // cost of goods (lot cost at issue → lot → product cost), gifts included
  grossProfit: number;      // revenueExVat − cogs
  marginPct: number | null; // grossProfit / revenueExVat
  orders: number;
}

/**
 * Gross margin of the revenue orders created in [from, to] (business days).
 * Gift lines carry their cost and no revenue, so promotions show up as margin.
 */
export function grossMargin(
  orders: OrderRecord[], products: ProductRecord[], lots: LotRecord[], from: string, to: string, groupBy: MarginGroup = 'product',
) {
  const prod = new Map(products.map(p => [p.id, p]));
  const lotCost = new Map(lots.map(l => [l.id, l.cost]));
  const groups = new Map<string, MarginRow & { orderIds: Set<string> }>();
  const totals = { revenue: 0, revenueExVat: 0, cogs: 0, grossProfit: 0, missingCost: 0 };

  for (const o of orders) {
    if (!isRevenueOrder(o)) continue;
    const day = dayOf(o.createdAt);
    if (day < from || day > to) continue;
    const orderRatio = o.subtotal > 0 ? (o.subtotal - o.discountAmount) / o.subtotal : 0;

    // Cost per product from the lots actually issued.
    const cogsBy = new Map<string, number>();
    const issued = new Map<string, number>();
    for (const a of o.lotAllocations || []) {
      const unit = a.unitCost ?? lotCost.get(a.lotId) ?? prod.get(a.productId)?.cost;
      if (unit == null) totals.missingCost += a.qty;
      cogsBy.set(a.productId, (cogsBy.get(a.productId) || 0) + a.qty * (unit || 0));
      issued.set(a.productId, (issued.get(a.productId) || 0) + a.qty);
    }

    const qtyBy = new Map<string, number>();
    for (const it of o.items) qtyBy.set(it.productId, (qtyBy.get(it.productId) || 0) + it.quantity);

    for (const [productId, qty] of qtyBy) {
      const p = prod.get(productId);
      const revenue = o.items.filter(i => i.productId === productId).reduce((s, i) => s + i.lineTotal * orderRatio, 0);
      const exVat = revenue / (1 + (p?.vatRate || 0) / 100);
      // Orders from before lot tracking have no allocations: fall back to product cost.
      let cogs = cogsBy.get(productId);
      if (cogs === undefined) {
        if (p?.cost == null) totals.missingCost += qty;
        cogs = qty * (p?.cost || 0);
      }
      const item = o.items.find(i => i.productId === productId);
      const key = groupBy === 'product' ? productId : groupBy === 'customer' ? o.customerId : groupBy === 'rep' ? (o.salesRep || '—') : day.slice(0, 7);
      const label = groupBy === 'product' ? (p?.name || item?.name || productId) : groupBy === 'customer' ? o.customerName : groupBy === 'rep' ? (o.salesRep || 'Chưa gán NV') : key;
      const sub = groupBy === 'product' ? (p?.sku || item?.sku) : groupBy === 'customer' ? o.customerType : undefined;
      const g = groups.get(key) || { key, label, sub, quantity: 0, revenue: 0, revenueExVat: 0, cogs: 0, grossProfit: 0, marginPct: null, orders: 0, orderIds: new Set<string>() };
      g.quantity += qty;
      g.revenue += revenue;
      g.revenueExVat += exVat;
      g.cogs += cogs;
      g.orderIds.add(o.id);
      groups.set(key, g);
    }
  }

  const rows: MarginRow[] = [...groups.values()].map(({ orderIds, ...g }) => {
    const revenue = Math.round(g.revenue), revenueExVat = Math.round(g.revenueExVat), cogs = Math.round(g.cogs);
    const grossProfit = revenueExVat - cogs;
    totals.revenue += revenue; totals.revenueExVat += revenueExVat; totals.cogs += cogs; totals.grossProfit += grossProfit;
    return { ...g, revenue, revenueExVat, cogs, grossProfit, marginPct: revenueExVat ? Math.round((grossProfit / revenueExVat) * 1000) / 10 : null, orders: orderIds.size };
  }).sort((a, b) => (groupBy === 'month' ? a.key.localeCompare(b.key) : b.grossProfit - a.grossProfit));

  return {
    range: { from, to }, groupBy, rows,
    totals: { ...totals, marginPct: totals.revenueExVat ? Math.round((totals.grossProfit / totals.revenueExVat) * 1000) / 10 : null },
  };
}
