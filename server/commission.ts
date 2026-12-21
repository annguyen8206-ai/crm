/**
 * Sales commission (hoa hồng) by company policy.
 *
 * - An order's commission is EARNED only when the order is 100% paid
 *   (paymentStatus "Đã thanh toán"); until then it shows as an estimate.
 * - The rate comes from a tier table on sales value (doanh số):
 *     basis "order" → tier by the order's own value;
 *     basis "month" → tier by the rep's total earned sales in that month
 *                     (one rate for every order earned that month).
 * - Cancelled / fully returned orders earn nothing; partial returns lower the base.
 * - Once accounting records a payout, the amounts paid are frozen in the payout
 *   record, so a later policy change never rewrites what was already paid.
 *
 * Pure functions — routes pass the data in.
 */
import type { OrderRecord } from './commerce-types';
import { dayOf } from './dates';

export interface CommissionTier { from: number; rate: number }   // from = sales value (đ), rate = %
export interface CommissionPolicy {
  basis: 'order' | 'month';
  base: 'goods' | 'total';   // goods = order total without shipping fee
  tiers: CommissionTier[];
  note?: string;
  updatedAt?: string;
  updatedBy?: string;
}
export const DEFAULT_POLICY: CommissionPolicy = {
  basis: 'order',
  base: 'goods',
  tiers: [{ from: 0, rate: 2 }, { from: 10_000_000, rate: 3 }, { from: 50_000_000, rate: 5 }],
  note: 'Chính sách mẫu — Quản trị viên chỉnh lại theo chính sách công ty.',
};

export interface CommissionPayout {
  id: string;
  salesRep: string;
  month: string;             // YYYY-MM (earned month)
  amount: number;
  lines: Array<{ orderId: string; code: string; base: number; rate: number; amount: number }>;
  note?: string;
  paidAt: string;
  by: string;
}

export type CommissionState = 'Chờ thanh toán đủ' | 'Đã ghi nhận' | 'Đã chi';
export interface CommissionRow {
  orderId: string;
  code: string;
  customerName: string;
  salesRep: string;
  createdAt: string;
  status: OrderRecord['status'];
  paymentStatus: OrderRecord['paymentStatus'];
  total: number;
  paidPct: number;           // 0–100
  base: number;
  rate: number;              // % (estimate while pending)
  amount: number;            // earned amount (0 while pending)
  estimate: number;          // base × rate — what it will be once fully paid
  state: CommissionState;
  earnedAt?: string;
  earnedMonth?: string;
  payoutId?: string;
}

export function sanitizePolicy(input: any): CommissionPolicy | { error: string } {
  const basis = input?.basis === 'month' ? 'month' : 'order';
  const base = input?.base === 'total' ? 'total' : 'goods';
  const tiers: CommissionTier[] = (Array.isArray(input?.tiers) ? input.tiers : [])
    .map((t: any) => ({ from: Math.max(0, Math.round(Number(t?.from) || 0)), rate: Number(t?.rate) }))
    .filter((t: CommissionTier) => Number.isFinite(t.rate) && t.rate >= 0 && t.rate <= 100)
    .sort((a: CommissionTier, b: CommissionTier) => a.from - b.from);
  if (!tiers.length) return { error: 'Cần ít nhất 1 bậc hoa hồng' };
  if (new Set(tiers.map(t => t.from)).size !== tiers.length) return { error: 'Hai bậc trùng mốc doanh số' };
  if (tiers[0].from !== 0) tiers.unshift({ from: 0, rate: 0 });
  return { basis, base, tiers, note: input?.note ? String(input.note).slice(0, 500) : undefined };
}

export const rateFor = (value: number, tiers: CommissionTier[]) =>
  [...tiers].sort((a, b) => a.from - b.from).reduce((r, t) => (value >= t.from ? t.rate : r), 0);

const isDead = (o: OrderRecord) => o.status === 'Đã huỷ' || o.status === 'Trả hàng';
export const commissionBase = (o: OrderRecord, p: CommissionPolicy) =>
  Math.max(0, p.base === 'goods' ? o.total - (o.shippingFee || 0) : o.total);

/** When the order became fully paid (older orders: the last money received). */
export function paidInFullAt(o: OrderRecord): string | undefined {
  if (o.paymentStatus !== 'Đã thanh toán' || o.total <= 0) return undefined;
  if (o.paidInFullAt) return o.paidInFullAt;
  const last = [...(o.payments || [])].filter(p => p.amount > 0).sort((a, b) => a.at.localeCompare(b.at)).pop();
  return last?.at || o.updatedAt || o.createdAt;
}

const round = (n: number) => Math.round(n);

/**
 * Commission rows for `month`: every order EARNED in that month, plus every order
 * of the same reps still waiting to be fully paid (estimates). Orders without a
 * sales rep are skipped.
 */
export function commissionReport(
  orders: OrderRecord[], policy: CommissionPolicy, payouts: CommissionPayout[], month: string,
): { rows: CommissionRow[]; byRep: Array<{ salesRep: string; earnedBase: number; rate?: number; earned: number; paidOut: number; unpaid: number; pendingEstimate: number; pendingOrders: number }> } {
  const paidLine = new Map<string, { payout: CommissionPayout; line: CommissionPayout['lines'][number] }>();
  for (const p of payouts) for (const l of p.lines) paidLine.set(l.orderId, { payout: p, line: l });

  const live = orders.filter(o => o.salesRep && !isDead(o));
  const earnedMonthOf = (o: OrderRecord) => { const at = paidInFullAt(o); return at ? dayOf(at).slice(0, 7) : undefined; };

  // basis "month": the rep's earned sales in a month decide that month's rate.
  const monthTotals = new Map<string, number>();
  if (policy.basis === 'month') {
    for (const o of live) {
      const m = earnedMonthOf(o);
      if (!m) continue;
      const k = `${o.salesRep}|${m}`;
      monthTotals.set(k, (monthTotals.get(k) || 0) + commissionBase(o, policy));
    }
  }
  const rateOf = (o: OrderRecord, m: string, extra = 0) =>
    policy.basis === 'month' ? rateFor((monthTotals.get(`${o.salesRep}|${m}`) || 0) + extra, policy.tiers) : rateFor(commissionBase(o, policy), policy.tiers);

  const rows: CommissionRow[] = [];
  for (const o of live) {
    const base = commissionBase(o, policy);
    const earnedAt = paidInFullAt(o);
    const em = earnedMonthOf(o);
    const paid = paidLine.get(o.id);
    const common = {
      orderId: o.id, code: o.code, customerName: o.customerName, salesRep: o.salesRep!, createdAt: o.createdAt,
      status: o.status, paymentStatus: o.paymentStatus, total: o.total,
      paidPct: o.total > 0 ? Math.min(100, Math.round((o.paidAmount / o.total) * 100)) : 0,
    };
    if (paid) {
      if (paid.payout.month !== month) continue;
      rows.push({ ...common, base: paid.line.base, rate: paid.line.rate, amount: paid.line.amount, estimate: paid.line.amount, state: 'Đã chi', earnedAt, earnedMonth: paid.payout.month, payoutId: paid.payout.id });
    } else if (em) {
      if (em !== month) continue;
      const rate = rateOf(o, em);
      const amount = round(base * rate / 100);
      rows.push({ ...common, base, rate, amount, estimate: amount, state: 'Đã ghi nhận', earnedAt, earnedMonth: em });
    } else {
      // Not fully paid yet: estimate at today's rate (month basis: as if it were paid this month).
      const rate = rateOf(o, month, base);
      rows.push({ ...common, base, rate, amount: 0, estimate: round(base * rate / 100), state: 'Chờ thanh toán đủ' });
    }
  }
  rows.sort((a, b) => (a.state === b.state ? b.createdAt.localeCompare(a.createdAt) : a.state === 'Chờ thanh toán đủ' ? 1 : b.state === 'Chờ thanh toán đủ' ? -1 : 0));

  const reps = new Map<string, { salesRep: string; earnedBase: number; rate?: number; earned: number; paidOut: number; unpaid: number; pendingEstimate: number; pendingOrders: number }>();
  for (const r of rows) {
    const a = reps.get(r.salesRep) || { salesRep: r.salesRep, earnedBase: 0, earned: 0, paidOut: 0, unpaid: 0, pendingEstimate: 0, pendingOrders: 0 };
    if (r.state === 'Chờ thanh toán đủ') { a.pendingEstimate += r.estimate; a.pendingOrders += 1; }
    else {
      a.earnedBase += r.base; a.earned += r.amount;
      if (r.state === 'Đã chi') a.paidOut += r.amount; else a.unpaid += r.amount;
    }
    reps.set(r.salesRep, a);
  }
  for (const a of reps.values()) if (policy.basis === 'month') a.rate = rateFor(monthTotals.get(`${a.salesRep}|${month}`) || 0, policy.tiers);
  return { rows, byRep: [...reps.values()].sort((a, b) => b.earned - a.earned || b.pendingEstimate - a.pendingEstimate) };
}
