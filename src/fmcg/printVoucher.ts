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

const PRINT_CSS = `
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
  .sign { display: grid; text-align: center; margin-top: 18px }
  .sign div { min-height: 100px } .sign i { font-size: 11px }
  .note { margin-top: 8px }
  @media screen { body { padding: 24px; max-width: 980px; margin: auto } }`;

const n = (v?: number) => (v == null ? '' : v.toLocaleString('vi-VN'));

// ---------------------------------------------------------------- finished-goods issue (PXK, form QR04.003D)
const isCarton = (unit?: string) => /^th[uù]ng$/i.test((unit || '').trim());
/** Packing spec printed in "Quy cách": units per carton from the product (PURE GLOBAL QMS), e.g. "72/THÙNG"; none → "—". */
export const packSpec = (packSize?: number) => (packSize && packSize > 0 ? `${packSize}/THÙNG` : '—');
/**
 * Cartons for the "Ghi chú" column: 288 at 72/thùng → "4 THÙNG"; 290 → "4 THÙNG + 2 CHAI LẺ";
 * no spec → "HÀNG LẺ". A product counted in cartons is already that many cartons.
 */
export function cartonNote(qty: number, packSize?: number, unit?: string): string {
  if (isCarton(unit)) return `${n(qty)} THÙNG`;
  if (!packSize || packSize <= 0) return 'HÀNG LẺ';
  const full = Math.floor(qty / packSize);
  const rest = qty - full * packSize;
  const u = (unit || 'đơn vị').toUpperCase();
  return [full ? `${n(full)} THÙNG` : '', rest ? `${n(rest)} ${u} LẺ` : ''].filter(Boolean).join(' + ');
}
/** Whole cartons on a line (for the total row). */
export const cartonsOf = (qty: number, packSize?: number, unit?: string) => (isCarton(unit) ? qty : packSize && packSize > 0 ? Math.floor(qty / packSize) : 0);

const FG_CSS = `
  @page { size: A4 landscape; margin: 10mm }
  * { box-sizing: border-box }
  body { font-family: "Times New Roman", Arial, sans-serif; font-size: 13px; color: #000; margin: 0 }
  table { width: 100%; border-collapse: collapse }
  .hd td { border: 1px solid #000; padding: 2px 6px; vertical-align: middle; font-size: 12px }
  .hd .logo { width: 90px; text-align: center } .hd .logo img { max-width: 76px; max-height: 70px }
  .hd .meta { width: 110px } .hd .val { width: 120px; text-align: center }
  h1 { text-align: center; font-size: 20px; margin: 16px 0 12px }
  .info td { border: none; padding: 3px 0; font-size: 14px } .info .k { font-weight: bold; white-space: nowrap; width: 110px } .info i { font-size: 15px }
  .lines { margin-top: 6px } .lines th, .lines td { border: 1px solid #000; padding: 5px 6px; font-size: 14px }
  .lines th { font-weight: bold } .lines td { font-weight: bold; height: 28px }
  .c { text-align: center } .r { text-align: right }
  .date { text-align: right; margin-top: 14px; font-style: italic }
  .sign { display: grid; grid-template-columns: repeat(3, 1fr); text-align: center; margin-top: 10px }
  .sign div { min-height: 120px } .sign i { font-size: 12px } .sign .who { margin-top: 70px }
  .note { margin-top: 6px }
  @media screen { body { padding: 24px; max-width: 1100px; margin: auto } }`;

export function renderFgIssueHtml(d: VoucherPrintData, logoUrl = ''): string {
  const v = d.voucher;
  const f = d.form || { code: '', revision: '', effective: '', company: d.seller.name, lines: d.seller.address ? [d.seller.address] : [], email: '', website: '', hotline: d.seller.phone, taxCode: d.seller.taxCode, place: '' };
  const at = new Date(v.issuedAt || v.createdAt);
  const hhmm = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  const wh = d.from ? d.from.name : 'Kho chính';
  const unitOf = (l: typeof v.lines[number]) => l.unit || d.units[l.productId] || '';
  const units = [...new Set(v.lines.map(unitOf).map(u => u.toUpperCase()))];
  const destOf = (l: typeof v.lines[number]) => (l.orderId ? `o:${l.orderId}` : l.toWarehouseId ? `w:${l.toWarehouseId}` : '');
  const mixed = new Set(v.lines.map(destOf)).size > 1;
  const noteOf = (l: typeof v.lines[number]) => [
    cartonNote(l.qty, l.packSize, unitOf(l)),
    l.orderId ? `ĐƠN ${l.orderCode || ''}${l.customerName ? ` – ${l.customerName}` : ''}${l.orderStatus === 'Đã huỷ' ? ' (ĐƠN ĐÃ HUỶ – hàng hoàn kho)' : l.orderStatus === 'Trả hàng' ? ' (KHÁCH ĐÃ TRẢ HÀNG)' : ''}`
      : mixed ? (l.toWarehouseId ? `GỬI VỀ ${(d.warehouses?.[l.toWarehouseId] || l.toWarehouseId).toUpperCase()}` : 'GIAO ĐI') : '',
    l.reason || '',
  ].filter(Boolean).map(esc).join('<br>');
  const rows = v.lines.map((l, i) => `<tr><td class="c">${i + 1}</td><td>${esc(l.name)}</td><td class="c">${esc(l.lotNo)}</td><td class="c">${n(l.qty)}</td><td class="c">${esc(unitOf(l).toUpperCase())}</td><td class="c">${packSpec(l.packSize)}</td><td class="c">${noteOf(l)}</td></tr>`);
  for (let i = v.lines.length; i < 6; i++) rows.push(`<tr><td class="c">${i + 1}</td><td></td><td></td><td></td><td></td><td></td><td></td></tr>`);
  const totalQty = v.lines.reduce((s, l) => s + l.qty, 0);
  const totalCartons = v.lines.reduce((s, l) => s + cartonsOf(l.qty, l.packSize, unitOf(l)), 0);
  const meta = [['Mã số', f.code], ['Lần sửa đổi', f.revision], ['Ngày hiệu lực', f.effective], ['Số trang', '1/1']];
  const company = `<b>${esc(f.company)}</b><br>${f.lines.map(esc).join('<br>')}`
    + `<div style="display:flex;justify-content:space-between;gap:12px"><span>${f.email ? `Email: ${esc(f.email)}` : ''}${f.hotline ? `<br>Hotline: ${esc(f.hotline)}` : ''}</span><span>${f.website ? `Website: ${esc(f.website)}` : ''}${f.taxCode ? `<br>MST: ${esc(f.taxCode)}` : ''}</span></div>`;
  return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>Phiếu xuất kho ${esc(v.code)}</title><style>${FG_CSS}</style></head><body>
<table class="hd">
  ${meta.map(([k, val], i) => `<tr>${i === 0 ? `<td class="logo" rowspan="4">${logoUrl ? `<img src="${esc(logoUrl)}" alt="">` : ''}</td><td rowspan="4">${company}</td>` : ''}<td class="meta">${k}</td><td class="val">${esc(val)}</td></tr>`).join('')}
</table>
<h1>PHIẾU XUẤT KHO KIÊM LỆNH XUẤT KHO</h1>
<table class="info">
  <tr><td class="k">Người nhận:</td><td><i>${esc(v.receiver || '')}</i></td><td class="k">Số phiếu:</td><td><b>${esc(v.code)}</b></td></tr>
  <tr><td class="k">Lý do xuất:</td><td><i>${esc(v.issueReason || v.reason)}</i></td><td class="k">Biển số xe:</td><td><i>${esc(v.transport?.vehicle || '')}</i></td></tr>
  <tr><td class="k">Xuất tại kho:</td><td><i>${esc(wh)}</i></td><td class="k">Thời gian:</td><td><i>${hhmm} ${dmy(at.toISOString())}</i></td></tr>
</table>
<table class="lines">
  <thead><tr><th style="width:50px">STT</th><th>Tên sản phẩm</th><th style="width:180px">Số lô/NSX</th><th style="width:80px">Số lượng</th><th style="width:70px">ĐVT</th><th style="width:100px">Quy cách</th><th style="width:190px">Ghi chú</th></tr></thead>
  <tbody>${rows.join('')}
  <tr><td colspan="3" class="c">TỔNG</td><td class="c">${n(totalQty)}</td><td class="c">${units.length === 1 ? esc(units[0]) : ''}</td><td></td><td class="c">${totalCartons ? `${n(totalCartons)} THÙNG` : ''}</td></tr></tbody>
</table>
${v.note ? `<div class="note"><b>Ghi chú:</b> ${esc(v.note)}</div>` : ''}
<div class="date">${f.place ? `${esc(f.place)}, ` : ''}ngày ${String(at.getDate()).padStart(2, '0')} tháng ${String(at.getMonth() + 1).padStart(2, '0')} năm ${at.getFullYear()}</div>
<div class="sign">
  <div><b>Người lập phiếu</b><br><b>(Ký, họ tên)</b><div class="who">${esc(v.createdBy || '')}</div></div>
  <div><b>Người nhận</b><br><b>(Ký, họ tên)</b><div class="who">${esc(v.receiver || '')}</div></div>
  <div><b>Thủ Kho</b><br><b>(Ký, họ tên)</b></div>
</div>
</body></html>`;
}

/**
 * Goods receipt (01-VT), goods issue (02-VT) and stock-count minutes (05-VT)
 * — the warehouse records an ISO 9001 / 22000 audit asks to see, signed on paper.
 */
export function renderVoucherHtml(d: VoucherPrintData): string {
  const v = d.voucher;
  if (v.kind === 'transfer') return renderTransferHtml(d);
  if (v.kind === 'fg') return renderFgIssueHtml(d, typeof window !== 'undefined' ? `${window.location.origin}/brand/logo.png` : '');
  const at = new Date(v.createdAt);
  const wh = d.from || d.to;
  const whLine = wh ? `<b>${esc(wh.name)}</b>${wh.address ? ` — ${esc(wh.address)}` : ''}` : 'Kho chính';
  const unit = (id: string) => esc(d.units[id] || '');
  const form = v.kind === 'in' ? { no: '01-VT', title: 'PHIẾU NHẬP KHO' } : v.kind === 'out' ? { no: '02-VT', title: 'PHIẾU XUẤT KHO' } : { no: '05-VT', title: 'BIÊN BẢN KIỂM KÊ VẬT TƯ, HÀNG HOÁ' };
  let info = '';
  let table = '';
  let signs: string[] = [];
  if (v.kind === 'in') {
    info = `
  <tr><td style="width:210px">Họ tên người giao hàng:</td><td>${blank(v.deliverer)}</td></tr>
  <tr><td>Nhà cung cấp / nguồn:</td><td>${blank(v.partner)} · Loại nhập: ${esc(v.reason)}</td></tr>
  <tr><td>Theo chứng từ số:</td><td>${blank(v.docRef)}${v.docDate ? ` ngày ${dmy(v.docDate)}` : ''}</td></tr>
  <tr><td>Nhập tại kho:</td><td>${whLine}</td></tr>`;
    const total = v.lines.reduce((s, l) => s + l.qty * (l.cost || 0), 0);
    table = `<table><thead><tr><th rowspan="2">STT</th><th rowspan="2">Tên sản phẩm, hàng hoá</th><th rowspan="2">Mã số</th><th rowspan="2">Số lô</th><th rowspan="2">HSD</th><th rowspan="2">ĐVT</th><th colspan="2">Số lượng</th><th rowspan="2">Đơn giá</th><th rowspan="2">Thành tiền</th><th rowspan="2">KT đầu vào / vị trí</th></tr>
  <tr><th>Theo chứng từ</th><th>Thực nhập</th></tr></thead><tbody>
  ${v.lines.map((l, i) => `<tr><td class="c">${i + 1}</td><td>${esc(l.name)}</td><td class="c">${esc(l.sku)}</td><td class="c">${esc(l.lotNo)}</td><td class="c">${l.expiryDate ? dmy(l.expiryDate) : '—'}</td><td class="c">${unit(l.productId)}</td><td class="r">${n(l.docQty ?? l.qty)}</td><td class="r">${n(l.qty)}</td><td class="r">${n(l.cost)}</td><td class="r">${l.cost != null ? n(l.cost * l.qty) : ''}</td><td class="c">${esc(l.qcStatus || 'Đạt')}${l.location ? ` · ${esc(l.location)}` : ''}</td></tr>`).join('')}
  <tr class="b"><td colspan="7" class="r">Cộng</td><td class="r">${n(v.lines.reduce((s, l) => s + l.qty, 0))}</td><td></td><td class="r">${n(total)}</td><td></td></tr></tbody></table>
  ${v.qcBy || v.qcNote ? `<div class="note"><b>Kiểm tra chất lượng đầu vào:</b> ${esc(v.qcBy || '')}${v.qcNote ? ` — ${esc(v.qcNote)}` : ''}</div>` : ''}`;
    signs = ['Người lập phiếu', 'Người giao hàng', 'Thủ kho', 'Kế toán trưởng'];
  } else if (v.kind === 'out') {
    info = `
  <tr><td style="width:210px">Họ tên người nhận hàng:</td><td>${blank(v.receiver || v.partner)}${v.department ? ` · Bộ phận: ${esc(v.department)}` : ''}</td></tr>
  <tr><td>Lý do xuất kho:</td><td>${esc(v.reason)}${v.note ? ` — ${esc(v.note)}` : ''}</td></tr>
  <tr><td>Theo chứng từ / quyết định số:</td><td>${blank(v.docRef)}${v.docDate ? ` ngày ${dmy(v.docDate)}` : ''}</td></tr>
  <tr><td>Xuất tại kho:</td><td>${whLine}</td></tr>`;
    table = `<table><thead><tr><th rowspan="2">STT</th><th rowspan="2">Tên sản phẩm, hàng hoá</th><th rowspan="2">Mã số</th><th rowspan="2">Số lô</th><th rowspan="2">HSD</th><th rowspan="2">ĐVT</th><th colspan="2">Số lượng</th><th rowspan="2">Đơn giá</th><th rowspan="2">Thành tiền</th></tr>
  <tr><th>Yêu cầu</th><th>Thực xuất</th></tr></thead><tbody>
  ${v.lines.map((l, i) => `<tr><td class="c">${i + 1}</td><td>${esc(l.name)}${l.reason ? `<br><i>${esc(l.reason)}</i>` : ''}</td><td class="c">${esc(l.sku)}</td><td class="c">${esc(l.lotNo)}</td><td class="c">${l.expiryDate ? dmy(l.expiryDate) : '—'}</td><td class="c">${unit(l.productId)}</td><td class="r">${n(l.qty)}</td><td class="r">${n(l.qty)}</td><td class="r">${n(l.cost)}</td><td class="r">${l.cost != null ? n(l.cost * l.qty) : ''}</td></tr>`).join('')}
  <tr class="b"><td colspan="7" class="r">Cộng</td><td class="r">${n(v.lines.reduce((s, l) => s + l.qty, 0))}</td><td></td><td class="r">${n(v.lines.reduce((s, l) => s + l.qty * (l.cost || 0), 0))}</td></tr></tbody></table>`;
    signs = v.reason === 'Xuất huỷ' ? ['Người lập phiếu', 'Hội đồng huỷ', 'Thủ kho', 'Giám đốc'] : ['Người lập phiếu', 'Người nhận hàng', 'Thủ kho', 'Kế toán trưởng'];
  } else {
    info = `
  <tr><td style="width:210px">Thời điểm kiểm kê:</td><td>${String(at.getHours()).padStart(2, '0')} giờ ${String(at.getMinutes()).padStart(2, '0')} ngày ${dmy(v.createdAt)}</td></tr>
  <tr><td>Căn cứ quyết định số:</td><td>${blank(v.docRef)}${v.docDate ? ` ngày ${dmy(v.docDate)}` : ''}</td></tr>
  <tr><td>Ban kiểm kê gồm:</td><td>${blank(v.counters)}</td></tr>
  <tr><td>Kho kiểm kê:</td><td>${whLine}</td></tr>`;
    const diffV = (l: typeof v.lines[number]) => l.qty * (l.cost || 0);
    table = `<table><thead><tr><th rowspan="2">STT</th><th rowspan="2">Tên sản phẩm, hàng hoá</th><th rowspan="2">Mã số</th><th rowspan="2">Số lô</th><th rowspan="2">HSD</th><th rowspan="2">ĐVT</th><th rowspan="2">Theo sổ sách</th><th rowspan="2">Theo kiểm kê</th><th colspan="2">Chênh lệch</th><th rowspan="2">Giá trị chênh lệch</th><th rowspan="2">Nguyên nhân / xử lý</th></tr>
  <tr><th>Thừa</th><th>Thiếu</th></tr></thead><tbody>
  ${v.lines.map((l, i) => `<tr><td class="c">${i + 1}</td><td>${esc(l.name)}</td><td class="c">${esc(l.sku)}</td><td class="c">${esc(l.lotNo)}</td><td class="c">${l.expiryDate ? dmy(l.expiryDate) : '—'}</td><td class="c">${unit(l.productId)}</td><td class="r">${n(l.systemQty)}</td><td class="r">${n(l.actualQty ?? (l.systemQty ?? 0) + l.qty)}</td><td class="r">${l.qty > 0 ? n(l.qty) : ''}</td><td class="r">${l.qty < 0 ? n(-l.qty) : ''}</td><td class="r">${l.qty && l.cost != null ? n(diffV(l)) : ''}</td><td>${esc(l.reason || '')}</td></tr>`).join('')}
  <tr class="b"><td colspan="8" class="r">Cộng</td><td class="r">${n(v.lines.filter(l => l.qty > 0).reduce((s, l) => s + l.qty, 0))}</td><td class="r">${n(-v.lines.filter(l => l.qty < 0).reduce((s, l) => s + l.qty, 0))}</td><td class="r">${n(v.lines.reduce((s, l) => s + diffV(l), 0))}</td><td></td></tr></tbody></table>
  <div class="note"><b>Ý kiến giải quyết số chênh lệch:</b> ${esc(v.note || '……………………………………………………………………………………')}</div>`;
    signs = ['Thủ kho', 'Thành viên ban kiểm kê', 'Kế toán trưởng', 'Trưởng ban kiểm kê'];
  }
  return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>${form.title} ${esc(v.code)}</title><style>${PRINT_CSS}</style></head><body>
<div class="top">
  <div><b>${esc(d.seller.name)}</b><br>${d.seller.address ? `${esc(d.seller.address)}<br>` : ''}${d.seller.taxCode ? `MST: ${esc(d.seller.taxCode)}` : ''}</div>
  <div style="text-align:right">Mẫu số <b>${form.no}</b><br>Số: <b>${esc(v.code)}</b></div>
</div>
<h1>${form.title}</h1>
<div class="sub">Ngày ${at.getDate()} tháng ${at.getMonth() + 1} năm ${at.getFullYear()}</div>
<table class="info">${info}</table>
${table}
${v.kind !== 'count' && v.note ? `<div class="note"><b>Ghi chú:</b> ${esc(v.note)}</div>` : ''}
<div class="sign" style="grid-template-columns: repeat(${signs.length}, 1fr)">
  ${signs.map((s, i) => `<div><b>${s}</b><br><i>(Ký, ghi rõ họ tên)</i>${i === 0 ? `<br><br><br><br>${esc(v.createdBy || '')}` : ''}</div>`).join('')}
</div>
</body></html>`;
}

/** Print any voucher (PN / PX / KK / CK) in its own form. Call inside the click handler (popup blockers). */
export async function printVoucher(voucherId: string): Promise<void> {
  const w = window.open('', '_blank', 'width=1000,height=1100');
  if (!w) throw new Error('Trình duyệt đã chặn cửa sổ in — hãy cho phép popup cho trang này');
  w.document.write('<p style="font-family:sans-serif;padding:24px">Đang chuẩn bị bản in…</p>');
  try {
    const data = await crm.inventory.voucherPrint(voucherId);
    w.document.open();
    w.document.write(renderVoucherHtml(data));
    w.document.close();
    w.focus();
    setTimeout(() => w.print(), 300);
  } catch (e) {
    w.close();
    throw e;
  }
}

/** Print arbitrary report HTML (already escaped) in a new window. */
export function printHtml(title: string, body: string): void {
  const w = window.open('', '_blank', 'width=1100,height=1000');
  if (!w) throw new Error('Trình duyệt đã chặn cửa sổ in — hãy cho phép popup cho trang này');
  w.document.write(`<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${PRINT_CSS}</style></head><body>${body}</body></html>`);
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 300);
}
export { esc as escapeHtml, dmy as fmtDmy };

/** Transfer vouchers print as the internal transfer note (same flow as printVoucher). */
export const printTransfer = printVoucher;
