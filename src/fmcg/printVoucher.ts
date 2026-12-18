// Printable internal transfer note (phiếu xuất kho kiêm vận chuyển nội bộ, layout of form 03XKNB)
// for a transfer voucher (CK-…): the driver carries it from one warehouse to the other.
// Opens a print window — the browser's "Save as PDF" makes the PDF.
import { crm, type VoucherPrintData } from './api';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const dmy = (iso?: string) => {
  if (!iso) return '';
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
};
const blank = (v: unknown, dots = '……………………………………') => (v ? esc(v) : dots);

export function renderTransferHtml(d: VoucherPrintData): string {
  const v = d.voucher;
  const t = v.transport || {};
  const at = new Date(v.createdAt);
  const whLine = (w?: { name: string; address?: string }) => (w ? `<b>${esc(w.name)}</b>${w.address ? ` — ${esc(w.address)}` : ''}` : '……………………………………');
  const total = v.lines.reduce((s, l) => s + l.qty, 0);
  const rows = v.lines.map((l, i) => `<tr><td class="c">${i + 1}</td><td>${esc(l.name)}</td><td class="c">${esc(l.sku)}</td><td class="c">${esc(l.lotNo)}</td><td class="c">${l.expiryDate ? dmy(l.expiryDate) : '—'}</td><td class="c">${esc(d.units[l.productId] || '')}</td><td class="r">${l.qty.toLocaleString('vi-VN')}</td><td></td></tr>`).join('');

  return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>Phiếu chuyển kho ${esc(v.code)}</title>
<style>
  @page { size: A4; margin: 12mm }
  * { box-sizing: border-box }
  body { font-family: "Times New Roman", Arial, sans-serif; font-size: 13px; color: #000; margin: 0 }
  .top { display: flex; justify-content: space-between; gap: 16px }
  h1 { text-align: center; font-size: 19px; margin: 14px 0 2px }
  .sub { text-align: center; margin-bottom: 10px }
  table { width: 100%; border-collapse: collapse; margin-top: 8px }
  th, td { border: 1px solid #333; padding: 4px 6px; vertical-align: top }
  th { background: #f1f1f1; font-size: 12px }
  .c { text-align: center } .r { text-align: right; white-space: nowrap } .b td { font-weight: bold }
  .info td { border: none; padding: 2px 0 }
  .sign { display: grid; grid-template-columns: repeat(4, 1fr); text-align: center; margin-top: 18px }
  .sign div { min-height: 100px } .sign i { font-size: 11px }
  .note { margin-top: 8px }
  @media screen { body { padding: 24px; max-width: 900px; margin: auto } }
</style></head><body>
<div class="top">
  <div><b>${esc(d.seller.name)}</b><br>${d.seller.address ? `${esc(d.seller.address)}<br>` : ''}${d.seller.taxCode ? `MST: ${esc(d.seller.taxCode)}` : ''}</div>
  <div style="text-align:right">Số: <b>${esc(v.code)}</b><br>Ngày ${dmy(v.createdAt)} lúc ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}</div>
</div>
<h1>PHIẾU XUẤT KHO KIÊM VẬN CHUYỂN NỘI BỘ</h1>
<div class="sub">Ngày ${at.getDate()} tháng ${at.getMonth() + 1} năm ${at.getFullYear()}</div>
<table class="info">
  <tr><td style="width:210px">Căn cứ lệnh điều động số:</td><td>${blank(t.order)}</td></tr>
  <tr><td>Họ tên người vận chuyển:</td><td>${blank(t.driver)}${t.driverPhone ? ` · ĐT: ${esc(t.driverPhone)}` : ''}</td></tr>
  <tr><td>Phương tiện vận chuyển:</td><td>${blank(t.vehicle)}</td></tr>
  <tr><td>Xuất tại kho:</td><td>${whLine(d.from)}</td></tr>
  <tr><td>Nhập tại kho:</td><td>${whLine(d.to)}${t.receiver ? ` · Người nhận: ${esc(t.receiver)}` : ''}</td></tr>
</table>
<table>
  <thead><tr><th rowspan="2">STT</th><th rowspan="2">Tên sản phẩm, hàng hoá</th><th rowspan="2">Mã số</th><th rowspan="2">Số lô</th><th rowspan="2">HSD</th><th rowspan="2">ĐVT</th><th colspan="2">Số lượng</th></tr>
  <tr><th>Thực xuất</th><th>Thực nhập</th></tr></thead>
  <tbody>${rows}<tr class="b"><td colspan="6" class="r">Cộng</td><td class="r">${total.toLocaleString('vi-VN')}</td><td></td></tr></tbody>
</table>
${v.note ? `<div class="note"><b>Ghi chú:</b> ${esc(v.note)}</div>` : ''}
<div class="note"><i>Thủ kho bên nhận kiểm đếm, ghi số "Thực nhập" và ký xác nhận; chênh lệch (nếu có) báo ngay cho kho xuất.</i></div>
<div class="sign">
  <div><b>Người lập phiếu</b><br><i>(Ký, ghi rõ họ tên)</i><br><br><br><br>${esc(v.createdBy || '')}</div>
  <div><b>Thủ kho xuất</b><br><i>(Ký, ghi rõ họ tên)</i></div>
  <div><b>Người vận chuyển</b><br><i>(Ký, ghi rõ họ tên)</i><br><br><br><br>${esc(t.driver || '')}</div>
  <div><b>Thủ kho nhập</b><br><i>(Ký, ghi rõ họ tên)</i><br><br><br><br>${esc(t.receiver || '')}</div>
</div>
</body></html>`;
}

/** Fetch the print data and open the browser print dialog. Call it inside the click handler (popup blockers). */
export async function printTransfer(voucherId: string): Promise<void> {
  const w = window.open('', '_blank', 'width=960,height=1100');
  if (!w) throw new Error('Trình duyệt đã chặn cửa sổ in — hãy cho phép popup cho trang này');
  w.document.write('<p style="font-family:sans-serif;padding:24px">Đang chuẩn bị bản in…</p>');
  try {
    const data = await crm.inventory.voucherPrint(voucherId);
    w.document.open();
    w.document.write(renderTransferHtml(data));
    w.document.close();
    w.focus();
    setTimeout(() => w.print(), 300);
  } catch (e) {
    w.close();
    throw e;
  }
}
