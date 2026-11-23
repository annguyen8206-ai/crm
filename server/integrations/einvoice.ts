import type { IntegrationStatus } from './types';
import type { OrderRecord, CustomerRecord, ProductRecord, OrderEInvoice } from '../commerce-types';
import { companyInfo } from '../brand';

/**
 * E-invoice (hoá đơn điện tử, Nghị định 123/2020). Pick a provider with EINVOICE_PROVIDER:
 *
 *   generic → EINVOICE_WEBHOOK_URL (+ optional EINVOICE_WEBHOOK_TOKEN, Bearer).
 *             The CRM POSTs the invoice JSON below; the endpoint (your MISA meInvoice /
 *             VNPT / Viettel S-Invoice connector) answers
 *             { series, number, lookupCode?, lookupUrl? } once the invoice is issued.
 *
 * Unset → simulated: a numbered draft is recorded on the order so the whole flow
 * can be tried without touching the tax authority.
 */
export const einvoiceProvider = () => (process.env.EINVOICE_PROVIDER || '').toLowerCase();
export const einvoiceConfigured = () => einvoiceProvider() === 'generic' && Boolean(process.env.EINVOICE_WEBHOOK_URL);

export function einvoiceStatus(): IntegrationStatus {
  return {
    name: 'einvoice',
    configured: einvoiceConfigured(),
    mode: einvoiceConfigured() ? 'live' : 'simulated',
    provider: einvoiceProvider() || '(chưa chọn)',
    detail: einvoiceConfigured() ? 'Gửi qua EINVOICE_WEBHOOK_URL' : 'Đặt EINVOICE_PROVIDER=generic + EINVOICE_WEBHOOK_URL (đang mô phỏng)',
  };
}

/** Invoice payload: VAT split per line (prices in the CRM are VAT-inclusive). */
export function buildInvoicePayload(o: OrderRecord, c: CustomerRecord | undefined, products: ProductRecord[], buyer?: { name?: string; taxCode?: string; address?: string; email?: string }) {
  const ratio = o.subtotal > 0 ? (o.subtotal - o.discountAmount) / o.subtotal : 0;
  const lines = o.items.filter(i => i.quantity > 0).map(i => {
    const vatRate = products.find(p => p.id === i.productId)?.vatRate ?? 0;
    const gross = Math.round(i.lineTotal * ratio);
    const net = Math.round(gross / (1 + vatRate / 100));
    return {
      sku: i.sku, name: i.isGift ? `${i.name} (hàng khuyến mại không thu tiền)` : i.name, unit: i.unit, quantity: i.quantity,
      unitPriceExVat: i.quantity ? Math.round(net / i.quantity) : 0, amountExVat: net, vatRate, vatAmount: gross - net, amount: gross,
    };
  });
  if (o.shippingFee > 0) lines.push({ sku: 'SHIP', name: 'Phí vận chuyển', unit: 'Lần', quantity: 1, unitPriceExVat: o.shippingFee, amountExVat: o.shippingFee, vatRate: 0, vatAmount: 0, amount: o.shippingFee });
  return {
    orderCode: o.code,
    issueDate: new Date().toISOString(),
    seller: companyInfo(),
    buyer: {
      name: buyer?.name || c?.companyName || o.customerName,
      taxCode: buyer?.taxCode || c?.taxCode || '',
      address: buyer?.address || c?.address || o.deliveryAddress || '',
      email: buyer?.email || c?.email || '',
      phone: o.customerPhone,
    },
    currency: 'VND',
    paymentMethod: o.paidAmount >= o.total ? 'TM/CK' : 'Công nợ',
    lines,
    totals: {
      amountExVat: lines.reduce((s, l) => s + l.amountExVat, 0),
      vatAmount: lines.reduce((s, l) => s + l.vatAmount, 0),
      total: lines.reduce((s, l) => s + l.amount, 0),
    },
  };
}

let simSeq = 0;

export async function issueEInvoice(payload: ReturnType<typeof buildInvoicePayload>, by: string): Promise<{ ok: true; invoice: OrderEInvoice } | { ok: false; error: string }> {
  const issuedAt = new Date().toISOString();
  if (!einvoiceConfigured()) {
    simSeq = (simSeq + 1) % 10_000_000;
    const number = String(Date.now() % 10_000_000 + simSeq).padStart(7, '0').slice(-7);
    return { ok: true, invoice: { provider: 'simulated', mode: 'mock', series: '1C26TMO', number, lookupCode: `SIM-${payload.orderCode}`, issuedAt, by } };
  }
  try {
    const res = await fetch(process.env.EINVOICE_WEBHOOK_URL!, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(process.env.EINVOICE_WEBHOOK_TOKEN ? { Authorization: `Bearer ${process.env.EINVOICE_WEBHOOK_TOKEN}` } : {}),
      },
      body: JSON.stringify(payload),
    });
    const json: any = await res.json().catch(() => ({}));
    if (!res.ok || !json.number) return { ok: false, error: json.error || json.message || `Nhà cung cấp HĐĐT trả HTTP ${res.status}` };
    return { ok: true, invoice: { provider: 'generic', mode: 'live', series: json.series, number: String(json.number), lookupCode: json.lookupCode, lookupUrl: json.lookupUrl, issuedAt, by } };
  } catch (e: any) {
    return { ok: false, error: `Không gọi được dịch vụ HĐĐT: ${e?.message || e}` };
  }
}
