// Typed client for the consumer-goods CRM endpoints (server/routes/commerce.ts).
import { request } from '../utils/apiClient';
import type {
  CustomerRecord as Customer, ProductRecord as Product, OrderRecord as Order, VisitRecord as Visit, SalesTarget,
} from '../../server/commerce-types';
import type { RfmRow, ReceivableRow, RepKpi, RepurchaseDue } from '../../server/commerce';
import type { PromotionRecord as Promotion } from '../../server/promotions';
import type { OrderItem } from '../../server/commerce-types';

export type { Customer, Product, Order, Visit, SalesTarget, RfmRow, ReceivableRow, RepKpi, RepurchaseDue, Promotion };
import type { LotRecord, StockMove, InventoryVoucher, ExpiryStatus, QcStatus } from '../../server/inventory';
export type { StockMove, InventoryVoucher, ExpiryStatus, QcStatus };
export const QC_STATUSES: QcStatus[] = ['Chờ kiểm', 'Đạt', 'Tạm giữ', 'Không đạt'];
export type VoucherHeader = Partial<Pick<InventoryVoucher, 'docRef' | 'docDate' | 'deliverer' | 'receiver' | 'department' | 'counters' | 'qcBy' | 'qcNote'>>;
export interface MovementRow { productId: string; sku: string; name: string; unit: string; cost: number; opening: number; inQty: number; outQty: number; closing: number; byType: Record<string, number> }
export interface MovementReport { from: string; to: string; rows: MovementRow[]; totals: { opening: number; inQty: number; outQty: number; closing: number; openingValue: number; closingValue: number } }
import type { WarehouseRecord } from '../../server/inventory';
import type { MarginRow } from '../../server/order-ops';
export type { MarginRow };
export type Warehouse = WarehouseRecord & { units: number; value: number };
export interface PurchaseOrder {
  id: string; code: string; supplier: string; warehouseId: string; status: 'Đã đặt' | 'Nhận một phần' | 'Đã nhận' | 'Đã huỷ';
  expectedDate?: string; note?: string; receipts: string[]; total: number; createdBy?: string; createdAt: string;
  lines: Array<{ productId: string; sku: string; name: string; unit: string; qty: number; cost?: number; receivedQty: number }>;
}
export interface ReorderRow { productId: string; sku: string; name: string; unit: string; sellable: number; minStock: number; onOrder: number; suggestQty: number; cost?: number }
export interface LedgerRow { id: string; customerId: string; delta: number; balanceAfter?: number; reason: string; ref?: string; by: string; at: string }
export interface RefundResult { amount: number; refunded: number; credited: number; offset: Array<{ orderCode: string; amount: number }> }
export interface PrintData {
  order: Order; seller: { name: string; taxCode: string; address: string; phone: string; bankAccount: string };
  buyer?: { name: string; companyName?: string; taxCode?: string; address?: string; phone: string; contactPerson?: string; code: string };
  warehouse?: WarehouseRecord; vatRates: Record<string, number>; customerDebt?: number;
}
export interface VoucherPrintData {
  voucher: InventoryVoucher; seller: PrintData['seller']; from?: WarehouseRecord; to?: WarehouseRecord; units: Record<string, string>;
  /** Finished-goods issue (PXK) only: header of form QR04.003D and the names of the warehouses lines go to. */
  form?: FgFormInfo; warehouses?: Record<string, string>;
}
import type { FgFormInfo } from '../../server/brand';
export type { FgFormInfo };
export interface FgIssueInput {
  receiver?: string; issueReason: string; vehicle?: string; issuedAt?: string; note?: string;
  warehouseId?: string;
  lines: Array<{ lotId: string; qty: number; toWarehouseId?: string; note?: string } | { orderId: string; note?: string }>;
}
/** A sales order that can go on a finished-goods issue (its stock already taken, FEFO). */
export interface FgOrder {
  id: string; code: string; customerName: string; status: string; createdAt: string;
  lots: Array<{ productId: string; name: string; unit: string; packSize?: number; lotNo: string; qty: number }>;
}
export type LotView = LotRecord & { name: string; unit: string; daysLeft: number | null; status: ExpiryStatus; qc: QcStatus };
export interface StockRow {
  productId: string; sku: string; name: string; unit: string; status: string; trackExpiry: boolean;
  total: number; sellable: number; nearExpiry: number; expired: number; lotCount: number; nextExpiry?: string; value: number;
  minStock?: number; reorderQty?: number;
  /** Quantity held in each warehouse, largest first. */
  byWarehouse: Array<{ warehouseId: string; qty: number }>;
  held?: number;
}
export interface PromotionOffer { code: string; name: string; discount: number; summary: string; giftItems: OrderItem[] }
import type { PoDraft } from '../../server/po-import';
import type { ZaloRecipient } from '../../server/integrations/zalo-notify';
import type { CommissionPolicy, CommissionRow, CommissionPayout } from '../../server/commission';
import type { ProductDocument, OrderZaloSend } from '../../server/commerce-types';
export type { PoDraft, ZaloRecipient, CommissionPolicy, CommissionRow, CommissionPayout, ProductDocument, OrderZaloSend };
export interface StockCheck {
  warehouseId: string; warehouseName: string; full: boolean; summary: string;
  lines: Array<{ productId: string; sku?: string; name?: string; unit?: string; requested: number; available: number; short: number; otherWarehouses: number }>;
}
export interface ZaloInfo {
  text: string; textNoPrices: string; recipients: ZaloRecipient[];
  status: { configured: boolean; mode: 'live' | 'simulated'; provider?: string; detail?: string };
  customer: { viaOa: boolean; oaFollower: boolean; zaloLink?: string };
  sends: OrderZaloSend[];
}
export interface CommissionRepRow { salesRep: string; earnedBase: number; rate?: number; earned: number; paidOut: number; unpaid: number; pendingEstimate: number; pendingOrders: number }

const qs = (params?: Record<string, unknown>) => {
  const q = new URLSearchParams();
  Object.entries(params || {}).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== '') q.set(k, String(v)); });
  const s = q.toString();
  return s ? `?${s}` : '';
};
const post = (body: unknown) => ({ method: 'POST', body: JSON.stringify(body ?? {}) });
const put = (body: unknown) => ({ method: 'PUT', body: JSON.stringify(body ?? {}) });

export interface OrderInput {
  items: Array<{ productId: string; quantity: number; discountPercent?: number; unitPrice?: number; requestedQty?: number }>;
  discountAmount?: number; shippingFee?: number; channel?: string; salesRep?: string; notes?: string;
  deliveryAddress?: string; expectedDeliveryDate?: string; promotionCode?: string; redeemPoints?: number; warehouseId?: string;
  poNumber?: string; poDate?: string;
}

export interface CustomerDetail {
  customer: Customer; orders: Order[]; visits: Visit[]; rfm?: RfmRow;
  receivables: ReceivableRow[]; outlets: Customer[]; tickets: any[];
}

export interface Dashboard {
  range: { from: string; to: string };
  revenue: number; revenueByType: { B2B: number; B2C: number }; orderCount: number; avgOrderValue: number;
  pendingApproval: number; newCustomers: number; activeCustomers: number; customerCounts: { B2B: number; B2C: number };
  daily: Array<{ date: string; B2B: number; B2C: number }>;
  topProducts: Array<{ productId: string; name: string; sku: string; quantity: number; revenue: number }>;
  topCustomers: Array<{ customerId: string; name: string; type: string; revenue: number; orders: number }>;
  statusCounts: Record<string, number>; receivableTotal: number; overdueTotal: number; aging: Record<string, number>;
  lowStock: Array<{ id: string; sku: string; name: string; stock: number; minStock: number }>;
  scope: 'company' | 'mine';
}

export const crm = {
  customers: {
    list: (p?: { type?: string; search?: string; status?: string; channel?: string; assignedRep?: string; limit?: number }) =>
      request<{ customers: Customer[]; total: number }>(`/customers${qs({ limit: 2000, ...p })}`),
    get: (id: string) => request<CustomerDetail>(`/customers/${id}`),
    create: (data: Partial<Customer>) => request<{ customer: Customer }>('/customers', post(data)),
    update: (id: string, data: Partial<Customer>) => request<{ customer: Customer }>(`/customers/${id}`, put(data)),
    remove: (id: string) => request<{ success: boolean }>(`/customers/${id}`, { method: 'DELETE' }),
    rfm: () => request<{ rows: RfmRow[]; segments: Record<string, { B2B: number; B2C: number }> }>('/customers/rfm'),
    redeem: (id: string, points: number, reason?: string) => request<{ customer: Customer }>(`/customers/${id}/points/redeem`, post({ points, reason })),
    credit: (id: string, data: { amount: number; method?: string; reason?: string; reference?: string; applyToDebt?: boolean }) =>
      request<{ customer: Customer; applied?: { allocations: Array<{ orderCode: string; amount: number }>; unallocated: number } }>(`/customers/${id}/credit`, post(data)),
    ledgers: (id: string) => request<{ points: LedgerRow[]; credit: LedgerRow[]; creditBalance?: number }>(`/customers/${id}/ledgers`),
  },
  products: {
    list: (p?: { search?: string; category?: string; status?: string }) => request<{ products: Product[]; total: number }>(`/products${qs({ limit: 5000, ...p })}`),
    create: (data: Partial<Product>) => request<{ product: Product }>('/products', post(data)),
    update: (id: string, data: Partial<Product>) => request<{ product: Product }>(`/products/${id}`, put(data)),
    remove: (id: string) => request<{ success: boolean; archived?: boolean }>(`/products/${id}`, { method: 'DELETE' }),
  },
  orders: {
    list: (p?: Record<string, string | number | undefined>) => request<{ orders: Order[]; total: number }>(`/orders${qs({ limit: 2000, ...p })}`),
    create: (data: OrderInput & {
      customerId: string; visitId?: string; payment?: { amount: number; method: string; reference?: string };
      allowDuplicatePo?: boolean; poAliases?: Array<{ raw: string; productId: string }>; poFingerprint?: string[];
    }) =>
      request<{ order: Order; needsApproval: boolean }>('/orders', post(data)),
    update: (id: string, data: OrderInput) => request<{ order: Order; needsApproval: boolean }>(`/orders/${id}`, put(data)),
    approve: (id: string) => request<{ order: Order }>(`/orders/${id}/approve`, post({})),
    setStatus: (id: string, status: Order['status'], reason?: string, refundMethod?: string) =>
      request<{ order: Order; refund?: RefundResult }>(`/orders/${id}/status`, post({ status, reason, refundMethod })),
    returnItems: (id: string, data: { lines: Array<{ productId: string; quantity: number; isGift?: boolean }>; reason: string; refundMethod?: string }) =>
      request<{ order: Order; returned: number; refund?: RefundResult; code: string }>(`/orders/${id}/returns`, post(data)),
    printData: (id: string) => request<PrintData>(`/orders/${id}/print`),
    einvoice: (id: string, data: { buyerName?: string; taxCode?: string; address?: string; email?: string }) =>
      request<{ order: Order }>(`/orders/${id}/einvoice`, post(data)),
    pay: (id: string, amount: number, method: string, reference?: string) => request<{ order: Order }>(`/orders/${id}/payments`, post({ amount, method, reference })),
    /** Read a customer PO (PDF) into a draft — nothing is saved. */
    parsePo: async (file: File) => {
      const token = localStorage.getItem('vitcrm_access_token');
      const res = await fetch('/api/orders/parse-po', {
        method: 'POST',
        headers: { 'Content-Type': 'application/pdf', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: file,
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Không đọc được PO (${res.status})`);
      return (await res.json()) as { draft: PoDraft };
    },
    stockCheck: (data: { customerId?: string; warehouseId?: string; items: Array<{ productId: string; quantity: number }> }) =>
      request<StockCheck>('/orders/stock-check', post(data)),
    zalo: (id: string) => request<ZaloInfo>(`/orders/${id}/zalo`),
    sendZalo: (id: string, data: { recipientId?: string; to?: 'customer'; text?: string; manual?: boolean; target?: string }) =>
      request<{ success: boolean; mode?: string; order: Order }>(`/orders/${id}/zalo`, post(data)),
  },
  zaloRecipients: {
    list: () => request<{ recipients: ZaloRecipient[] }>('/zalo-recipients'),
    save: (items: ZaloRecipient[]) => request<{ recipients: ZaloRecipient[] }>('/zalo-recipients', put({ items })),
    /** Groups / people who recently messaged the Zalo Bot, with their chat_id. */
    discover: () => request<{ chats: Array<{ chatId: string; kind: 'group' | 'person'; title: string; lastText?: string; at: string }>; fresh: number }>('/zalo-recipients/discover', post({})),
  },
  productDocs: {
    list: (productId?: string) => request<{ documents: ProductDocument[] }>(`/product-documents${qs({ productId })}`),
    create: (data: Partial<ProductDocument>) => request<{ document: ProductDocument }>('/product-documents', post(data)),
    update: (id: string, data: Partial<ProductDocument>) => request<{ document: ProductDocument }>(`/product-documents/${id}`, put(data)),
    remove: (id: string) => request<{ success: boolean }>(`/product-documents/${id}`, { method: 'DELETE' }),
  },
  commission: {
    report: (month: string, salesRep?: string) => request<{
      month: string; policy: CommissionPolicy; scope: 'all' | 'mine'; rows: CommissionRow[]; byRep: CommissionRepRow[]; payouts: CommissionPayout[];
    }>(`/commission${qs({ month, salesRep })}`),
    savePolicy: (p: CommissionPolicy) => request<{ policy: CommissionPolicy }>('/commission/policy', put(p)),
    payout: (salesRep: string, month: string, note?: string) => request<{ payout: CommissionPayout }>('/commission/payouts', post({ salesRep, month, note })),
  },
  receivables: () => request<{
    rows: ReceivableRow[]; total: number; overdue: number;
    byCustomer: Array<{ customerId: string; customerName: string; balance: number; overdue: number; maxDaysOverdue: number; creditLimit: number }>;
  }>('/receivables'),
  visits: {
    list: (p?: { date?: string; from?: string; to?: string; salesRep?: string; status?: string; customerId?: string }) =>
      request<{ visits: Visit[]; total: number }>(`/visits${qs({ limit: 2000, ...p })}`),
    plan: (data: { customerIds: string[]; plannedDate: string; purpose: string; salesRep?: string; notes?: string }) =>
      request<{ visits: Visit[] }>('/visits', post(data)),
    checkIn: (id: string, location?: { lat: number; lng: number; accuracy?: number }, saveAsOutletLocation?: boolean) =>
      request<{ visit: Visit }>(`/visits/${id}/check-in`, post({ location, saveAsOutletLocation })),
    checkOut: (id: string, data: { outcome?: string; notes?: string; orderId?: string; collectedAmount?: number; collectionMethod?: string }) =>
      request<{ visit: Visit; collection?: { allocations: Array<{ orderId: string; orderCode: string; amount: number }>; unallocated: number } }>(`/visits/${id}/check-out`, post(data)),
    update: (id: string, data: Partial<Visit>) => request<{ visit: Visit }>(`/visits/${id}`, put(data)),
  },
  dashboard: (from?: string, to?: string) => request<Dashboard>(`/commerce/dashboard${qs({ from, to })}`),
  margin: (p: { from?: string; to?: string; groupBy?: 'product' | 'customer' | 'rep' | 'month' }) =>
    request<{ rows: MarginRow[]; totals: { revenue: number; revenueExVat: number; cogs: number; grossProfit: number; marginPct: number | null; missingCost: number } }>(`/commerce/margin${qs(p)}`),
  kpi: (month?: string) => request<{ month: string; rows: RepKpi[] }>(`/commerce/kpi${qs({ month })}`),
  repurchaseDue: (aheadDays = 7) => request<{ rows: RepurchaseDue[]; total: number }>(`/commerce/repurchase-due${qs({ aheadDays })}`),
  inactiveAccounts: () => request<{ rows: Array<Customer & { daysSinceLastOrder: number | null; limitDays: number }>; total: number }>('/commerce/inactive-accounts'),
  collection: {
    get: <T,>(name: string) => request<{ items: T[] }>(`/collections/${name}`).then(r => r.items || []),
    save: <T,>(name: string, items: T[]) => request<{ success: boolean }>(`/collections/${name}`, put({ items })),
  },
  leads: {
    list: () => request<{ leads: any[]; total: number; totalPipelineValue: number; weightedPipelineValue: number }>('/leads'),
    create: (data: any) => request<{ lead: any }>('/leads', post(data)),
    update: (id: string, data: any) => request<{ lead: any }>(`/leads/${id}`, put(data)),
  },
  tickets: {
    list: () => request<{ tickets: any[]; total: number }>('/tickets'),
    create: (data: any) => request<{ ticket: any }>('/tickets', post(data)),
    update: (id: string, data: any) => request<{ ticket: any }>(`/tickets/${id}`, put(data)),
  },
  inventory: {
    summary: (warehouseId?: string) => request<{ rows: StockRow[]; totals: { units: number; value: number; nearExpiryLots: number; expiredLots: number; expiredUnits: number; heldLots?: number } }>(`/inventory/summary${qs({ warehouseId })}`),
    lots: (p?: { productId?: string; status?: string; includeEmpty?: boolean; warehouseId?: string; qc?: string }) => request<{ lots: LotView[]; total: number }>(`/inventory/lots${qs(p)}`),
    setLot: (id: string, data: { qcStatus?: QcStatus; location?: string; note?: string }) => request<{ lot: LotView }>(`/inventory/lots/${id}`, put(data)),
    report: (p: { from?: string; to?: string; warehouseId?: string }) => request<MovementReport>(`/inventory/report${qs(p)}`),
    warehouses: () => request<{ warehouses: Warehouse[] }>('/inventory/warehouses'),
    saveWarehouse: (data: Partial<WarehouseRecord>) => request<{ warehouse: WarehouseRecord }>('/inventory/warehouses', post(data)),
    transfer: (data: { toWarehouseId: string; note?: string; transport?: InventoryVoucher['transport']; lines: Array<{ lotId: string; qty: number }> }) =>
      request<{ voucher: InventoryVoucher }>('/inventory/transfers', post(data)),
    fgIssue: (data: FgIssueInput) => request<{ voucher: InventoryVoucher }>('/inventory/fg-issues', post(data)),
    fgOrders: (warehouseId: string) => request<{ orders: FgOrder[]; elsewhere?: { warehouseId: string; count: number }[] }>(`/inventory/fg-issues/orders${qs({ warehouseId })}`),
    voucherPrint: (id: string) => request<VoucherPrintData>(`/inventory/vouchers/${encodeURIComponent(id)}/print`),
    reorder: () => request<{ rows: ReorderRow[] }>('/inventory/reorder'),
    purchaseOrders: (status?: string) => request<{ purchaseOrders: PurchaseOrder[]; total: number }>(`/purchase-orders${qs({ status, limit: 300 })}`),
    createPo: (data: { supplier: string; warehouseId?: string; expectedDate?: string; note?: string; lines: Array<{ productId: string; qty: number; cost?: number }> }) =>
      request<{ purchaseOrder: PurchaseOrder }>('/purchase-orders', post(data)),
    receivePo: (id: string, data: VoucherHeader & { note?: string; lines: Array<{ productId: string; qty: number; lotNo: string; mfgDate?: string; expiryDate?: string; cost?: number; qcStatus?: QcStatus; location?: string }> }) =>
      request<{ purchaseOrder: PurchaseOrder; voucher: InventoryVoucher }>(`/purchase-orders/${id}/receive`, post(data)),
    cancelPo: (id: string, reason?: string) => request<{ purchaseOrder: PurchaseOrder }>(`/purchase-orders/${id}/cancel`, post({ reason })),
    trace: (lotId: string) => request<{ lot: LotView; moves: StockMove[]; orders: Array<{ id: string; code: string; customerName: string; customerPhone: string; status: string; createdAt: string; qty: number }> }>(`/inventory/lots/${lotId}/trace`),
    moves: (p?: { productId?: string; lotId?: string; type?: string; from?: string; to?: string; limit?: number; warehouseId?: string }) => request<{ moves: StockMove[]; total: number }>(`/inventory/moves${qs({ limit: 500, ...p })}`),
    vouchers: () => request<{ vouchers: InventoryVoucher[]; total: number }>('/inventory/vouchers?limit=300'),
    receipt: (data: VoucherHeader & { reason: string; partner?: string; note?: string; warehouseId?: string; lines: Array<{ productId: string; lotNo: string; mfgDate?: string; expiryDate?: string; qty: number; cost?: number; qcStatus?: QcStatus; location?: string; docQty?: number }> }) =>
      request<{ voucher: InventoryVoucher }>('/inventory/receipts', post(data)),
    issue: (data: VoucherHeader & { reason: string; partner?: string; note?: string; lines: Array<{ lotId: string; qty: number; reason?: string }> }) =>
      request<{ voucher: InventoryVoucher }>('/inventory/issues', post(data)),
    count: (data: VoucherHeader & { note?: string; lines: Array<{ lotId: string; actualQty: number; reason?: string }> }) =>
      request<{ voucher: InventoryVoucher }>('/inventory/counts', post(data)),
  },
  promotions: {
    list: () => request<{ promotions: Array<Promotion & { used: number }>; total: number }>('/promotions'),
    create: (data: Partial<Promotion>) => request<{ promotion: Promotion & { used: number } }>('/promotions', post(data)),
    update: (id: string, data: Partial<Promotion>) => request<{ promotion: Promotion & { used: number } }>(`/promotions/${id}`, put(data)),
    evaluate: (customerId: string, items: Array<{ productId: string; quantity: number; discountPercent?: number }>) =>
      request<{ applicable: PromotionOffer[]; notApplicable: Array<{ code: string; name: string; reason: string }> }>('/promotions/evaluate', post({ customerId, items })),
  },
  messaging: {
    bulk: (data: { channel: 'zns' | 'sms'; recipients: Array<{ phone: string; name?: string; data?: Record<string, string> }>; message?: string; templateType?: string }) =>
      request<{ jobId: string; total: number }>('/messaging/bulk', post(data)),
    job: (jobId: string) => request<any>(`/messaging/bulk/${jobId}`),
  },
};
