// Printable delivery note (phiếu giao hàng) and sales invoice (hoá đơn bán hàng)
// for an order. Opens a print window — the browser's "Save as PDF" makes the PDF.
import { crm, type PrintData } from './api';

export type PrintKind = 'delivery' | 'invoice';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const money = (n: number) => Math.round(n).toLocaleString('vi-VN');
const dmy = (iso?: string) => {
  if (!iso) return '';
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
};

/** Vietnamese amount in words, e.g. "Một triệu hai trăm nghìn đồng". */
export function amountInWords(n: number): string {
  n = Math.round(Math.abs(n));
  if (n === 0) return 'Không đồng';
  const digits = ['không', 'một', 'hai', 'ba', 'bốn', 'năm', 'sáu', 'bảy', 'tám', 'chín'];
  const units = ['', ' nghìn', ' triệu', ' tỷ', ' nghìn tỷ', ' triệu tỷ'];
  const three = (x: number, full: boolean) => {
    const h = Math.floor(x / 100), t = Math.floor((x % 100) / 10), u = x % 10;
    const out: string[] = [];
    if (h || full) out.push(`${digits[h]} trăm`);
    if (t > 1) out.push(`${digits[t]} mươi`);
    else if (t === 1) out.push('mười');
    else if ((h || full) && u) out.push('lẻ');
    if (u) out.push(t > 1 && u === 1 ? 'mốt' : t >= 1 && u === 5 ? 'lăm' : t > 1 && u === 4 ? 'tư' : digits[u]);
    return out.join(' ');
  };
  const groups: number[] = [];
  while (n > 0) { groups.push(n % 1000); n = Math.floor(n / 1000); }
  const parts: string[] = [];
  for (let i = groups.length - 1; i >= 0; i--) {
    if (!groups[i]) continue;
    parts.push(three(groups[i], i < groups.length - 1) + units[i]);
  }
  const s = parts.join(' ').replace(/\s+/g, ' ').trim();
  return `${s.charAt(0).toUpperCase()}${s.slice(1)} đồng`;
}

export function renderOrderHtml(d: PrintData, kind: PrintKind): string {
  const o = d.order;
  const items = o.items.filter(i => i.quantity > 0);
  const ratio = o.subtotal > 0 ? (o.subtotal - o.discountAmount) / o.subtotal : 0;
  const lotsOf = (productId: string) => (o.lotAllocations || []).filter(a => a.productId === productId)
    .map(a => `${esc(a.lotNo)}${a.expiryDate ? ` (HSD ${dmy(a.expiryDate)})` : ''}: ${a.qty}`).join('<br>');
  const buyerName = d.buyer?.companyName || d.buyer?.name || o.customerName;
  const title = kind === 'invoice' ? 'HOÁ ĐƠN BÁN HÀNG' : 'PHIẾU GIAO HÀNG';

  let rows = '';
  let sumNet = 0, sumVat = 0;
  items.forEach((i, idx) => {
    const gross = i.lineTotal * ratio;
    const vat = d.vatRates[i.productId] ?? 0;
    const net = gross / (1 + vat / 100);
    sumNet += net; sumVat += gross - net;
    rows += kind === 'invoice'
      ? `<tr><td class="c">${idx + 1}</td><td>${esc(i.name)}${i.isGift ? ' <i>(hàng tặng)</i>' : ''}<div class="m">${esc(i.sku)}</div></td><td class="c">${esc(i.unit)}</td><td class="r">${i.quantity}</td><td class="r">${money(i.quantity ? net / i.quantity : 0)}</td><td class="c">${vat}%</td><td class="r">${money(net)}</td><td class="r">${money(gross - net)}</td><td class="r">${money(gross)}</td></tr>`
      : `<tr><td class="c">${idx + 1}</td><td>${esc(i.name)}${i.isGift ? ' <i>(hàng tặng)</i>' : ''}<div class="m">${esc(i.sku)}</div></td><td class="c">${esc(i.unit)}</td><td class="r">${i.quantity}</td><td class="m2">${lotsOf(i.productId) || '—'}</td><td class="r">${money(i.unitPrice)}</td><td class="r">${i.discountPercent && !i.isGift ? `${i.discountPercent}%` : ''}</td><td class="r">${money(i.lineTotal)}</td></tr>`;
  });
  const head = kind === 'invoice'
    ? '<tr><th>STT</th><th>Tên hàng hoá</th><th>ĐVT</th><th>SL</th><th>Đơn giá (chưa VAT)</th><th>VAT</th><th>Thành tiền</th><th>Tiền VAT</th><th>Cộng</th></tr>'
    : '<tr><th>STT</th><th>Tên hàng hoá</th><th>ĐVT</th><th>SL</th><th>Lô / HSD</th><th>Đơn giá</th><th>CK</th><th>Thành tiền</th></tr>';
  const cols = kind === 'invoice' ? 9 : 8;
  const line = (label: string, value: string, bold = false) => `<tr class="${bold ? 'b' : ''}"><td colspan="${cols - 1}" class="r">${label}</td><td class="r">${value}</td></tr>`;
  const totals = kind === 'invoice'
    ? line('Cộng tiền hàng (chưa VAT)', money(sumNet)) + line('Tiền thuế GTGT', money(sumVat)) + (o.shippingFee ? line('Phí vận chuyển', money(o.shippingFee)) : '') + line('TỔNG CỘNG THANH TOÁN', money(o.total), true)
    : line('Tạm tính', money(o.subtotal)) + (o.discountAmount ? line(`Chiết khấu / khuyến mãi${o.promotionCode ? ` (${esc(o.promotionCode)})` : ''}${o.pointsDiscount ? ' + điểm' : ''}`, `-${money(o.discountAmount)}`) : '') +
      (o.shippingFee ? line('Phí giao hàng', money(o.shippingFee)) : '') + line('TỔNG CỘNG', money(o.total), true) +
      line('Đã thanh toán', money(o.paidAmount)) + line('Còn phải thu', money(Math.max(0, o.total - o.paidAmount)), true);

  return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>${title} ${esc(o.code)}</title>
<style>
  @page { size: A4; margin: 12mm }
  * { box-sizing: border-box }
  body { font-family: "Times New Roman", Arial, sans-serif; font-size: 13px; color: #000; margin: 0 }
  .top { display: flex; justify-content: space-between; gap: 16px }
  h1 { text-align: center; font-size: 20px; margin: 14px 0 2px }
  .sub { text-align: center; margin-bottom: 12px }
  table { width: 100%; border-collapse: collapse; margin-top: 8px }
  th, td { border: 1px solid #333; padding: 4px 6px; vertical-align: top }
  th { background: #f1f1f1; font-size: 12px }
  .c { text-align: center } .r { text-align: right; white-space: nowrap } .b td { font-weight: bold }
  .m { font-size: 11px; color: #444 } .m2 { font-size: 11px }
  .info td { border: none; padding: 2px 0 }
  .sign { display: grid; grid-template-columns: repeat(${kind === 'invoice' ? 2 : 3}, 1fr); text-align: center; margin-top: 24px }
  .sign div { min-height: 90px } .sign i { font-size: 11px }
  .note { margin-top: 8px }
  @media screen { body { padding: 24px; max-width: 900px; margin: auto } }
</style></head><body>
<div class="top">
  <div><b>${esc(d.seller.name)}</b><br>${d.seller.address ? `${esc(d.seller.address)}<br>` : ''}${d.seller.taxCode ? `MST: ${esc(d.seller.taxCode)}<br>` : ''}${d.seller.phone ? `ĐT: ${esc(d.seller.phone)}` : ''}</div>
  <div style="text-align:right">Số: <b>${esc(o.code)}</b><br>Ngày ${dmy(o.createdAt)}${d.warehouse ? `<br>Kho xuất: ${esc(d.warehouse.name)}` : ''}</div>
</div>
<h1>${title}</h1>
<div class="sub">${kind === 'invoice' ? '<i>(Không thay thế hoá đơn điện tử)</i>' : `Ngày giao: ${dmy(o.expectedDeliveryDate) || '……/……/………'}`}</div>
<table class="info">
  <tr><td style="width:150px">Khách hàng:</td><td><b>${esc(buyerName)}</b>${d.buyer?.code ? ` (${esc(d.buyer.code)})` : ''}</td></tr>
  ${d.buyer?.taxCode ? `<tr><td>Mã số thuế:</td><td>${esc(d.buyer.taxCode)}</td></tr>` : ''}
  ${d.buyer?.contactPerson ? `<tr><td>Người nhận:</td><td>${esc(d.buyer.contactPerson)}</td></tr>` : ''}
  <tr><td>Điện thoại:</td><td>${esc(o.customerPhone)}</td></tr>
  <tr><td>Địa chỉ giao:</td><td>${esc(o.deliveryAddress || d.buyer?.address || '')}</td></tr>
  <tr><td>NV bán hàng:</td><td>${esc(o.salesRep || '')}${o.dueDate && o.total > o.paidAmount ? ` · Hạn thanh toán: ${dmy(o.dueDate)}` : ''}</td></tr>
</table>
<table><thead>${head}</thead><tbody>${rows}${totals}</tbody></table>
<div class="note"><b>Tổng cộng bằng chữ:</b> ${amountInWords(o.total)}</div>
${o.notes ? `<div class="note"><b>Ghi chú:</b> ${esc(o.notes)}</div>` : ''}
${kind === 'delivery' && d.seller.bankAccount ? `<div class="note"><b>Chuyển khoản:</b> ${esc(d.seller.bankAccount)} — nội dung: <b>${esc(o.code)}</b></div>` : ''}
${o.einvoice ? `<div class="note">Hoá đơn điện tử: ký hiệu ${esc(o.einvoice.series || '')} số ${esc(o.einvoice.number || '')}${o.einvoice.lookupCode ? ` · mã tra cứu ${esc(o.einvoice.lookupCode)}` : ''}</div>` : ''}
<div class="sign">
  ${kind === 'invoice'
    ? '<div><b>Người mua hàng</b><br><i>(Ký, ghi rõ họ tên)</i></div><div><b>Người bán hàng</b><br><i>(Ký, ghi rõ họ tên)</i></div>'
    : '<div><b>Người nhận hàng</b><br><i>(Ký, ghi rõ họ tên)</i></div><div><b>Người giao hàng</b><br><i>(Ký, ghi rõ họ tên)</i></div><div><b>Thủ kho</b><br><i>(Ký, ghi rõ họ tên)</i></div>'}
</div>
</body></html>`;
}

/** Fetch the print data and open the browser print dialog. */
export async function printOrder(orderId: string, kind: PrintKind): Promise<void> {
  // Open the window synchronously (inside the click) so popup blockers allow it.
  const w = window.open('', '_blank', 'width=960,height=1100');
  if (!w) throw new Error('Trình duyệt đã chặn cửa sổ in — hãy cho phép popup cho trang này');
  w.document.write('<p style="font-family:sans-serif;padding:24px">Đang chuẩn bị bản in…</p>');
  try {
    const data = await crm.orders.printData(orderId);
    w.document.open();
    w.document.write(renderOrderHtml(data, kind));
    w.document.close();
    w.focus();
    setTimeout(() => w.print(), 300);
  } catch (e) {
    w.close();
    throw e;
  }
}
