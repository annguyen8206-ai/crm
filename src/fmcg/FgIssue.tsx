// Finished-goods issue (phiếu xuất kho kiêm lệnh xuất kho, ISO form QR04.003D): finished goods leave the
// factory warehouse — delivered to a customer and / or sent up to the office warehouse — on one note.
// Packing spec (quy cách đóng thùng) comes from the product's units per carton, synced from PURE GLOBAL QMS.
import React, { useMemo, useState } from 'react';
import { Plus, Trash2, Printer, CheckCircle2, Factory } from 'lucide-react';
import { crm, type Warehouse, type LotView, type Product, type InventoryVoucher, type FgOrder } from './api';
import { ScanInput } from './ScanInput';
import { printVoucher, packSpec, cartonNote } from './printVoucher';
import { Button, Modal, Field, Input, Select, Textarea, Loading, Empty, useLoad, useAction, fmtDate } from './ui';

type Line = { lotId: string; qty: number; dest: string; note: string };
const OUT = '';   // destination "" = issued out without a sales order (samples, gifts…)
const isFactory = (w: Pick<Warehouse, 'name' | 'code'>) => /nh[aà] ?m[aá]y|factory|\bNM\b/i.test(`${w.name} ${w.code}`);
const isOffice = (w: Pick<Warehouse, 'name' | 'code'>) => /v[aă]n ?ph[oò]ng|office|\bVP\b/i.test(`${w.name} ${w.code}`);
/** Where new lot lines go by default: the office warehouse, else any non-factory one, else "xuất khác". */
const pickDest = (others: Warehouse[]) => (others.find(isOffice) || others.find(w => !isFactory(w)))?.id ?? OUT;
const Step = ({ n, title, sub, children }: { n: number; title: string; sub?: React.ReactNode; children: React.ReactNode }) => (
  <section className="border border-slate-200 rounded-xl p-3 space-y-2">
    <div className="flex items-start gap-2">
      <span className="shrink-0 w-6 h-6 rounded-full bg-teal-600 text-white text-xs font-bold flex items-center justify-center">{n}</span>
      <div className="min-w-0"><div className="text-sm font-semibold text-slate-800">{title}</div>{sub && <div className="text-xs text-slate-500">{sub}</div>}</div>
    </div>
    <div className="sm:pl-8">{children}</div>
  </section>
);
const localNow = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };

export function FgIssueModal({ warehouses, from: initialFrom, notify, onClose, onDone }: { warehouses: Warehouse[]; from: string; notify: (m: string) => void; onClose: () => void; onDone: () => void }) {
  const active = warehouses.filter(w => w.active !== false);
  const [from, setFrom] = useState(active.find(isFactory)?.id || initialFrom || 'MAIN');
  const others = active.filter(w => w.id !== from);
  const [defaultDest, setDefaultDest] = useState<string>(pickDest(others));
  const [lines, setLines] = useState<Line[]>([]);
  const [head, setHead] = useState({ receiver: '', issueReason: '', vehicle: '', issuedAt: localNow(), note: '' });
  const [saved, setSaved] = useState<InventoryVoucher | null>(null);
  const [orderIds, setOrderIds] = useState<string[]>([]);
  const ordersQ = useLoad(() => crm.inventory.fgOrders(from), [from]);
  const fgOrders: FgOrder[] = ordersQ.data?.orders || [];
  const elsewhere = (ordersQ.data?.elsewhere || []).filter(e => active.some(w => w.id === e.warehouseId));
  const changeFrom = (id: string) => {
    setFrom(id); setOrderIds([]); setLines([]);
    setDefaultDest(pickDest(active.filter(w => w.id !== id)));
  };
  const toggleOrder = (id: string) => setOrderIds(ids => (ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id]));
  const { busy, run } = useAction(notify);
  const lotsQ = useLoad(() => crm.inventory.lots({ warehouseId: from, qc: 'Đạt' }), [from]);
  const lots: LotView[] = (lotsQ.data?.lots || []).filter(l => l.status !== 'Hết hạn' && l.qc === 'Đạt');
  const productsQ = useLoad(() => crm.products.list(), []);
  const products = productsQ.data?.products || [];
  const productOf = useMemo(() => new Map(products.map(p => [p.id, p])), [products]);
  const set = (i: number, patch: Partial<Line>) => setLines(ls => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const h = (patch: Partial<typeof head>) => setHead(x => ({ ...x, ...patch }));
  const blankLine = (): Line => ({ lotId: '', qty: 0, dest: defaultDest, note: '' });

  // Scan: +1 from the earliest-expiring lot of that product that still has room (FEFO).
  const onScan = (p: Product) => setLines(ls => {
    const lot = lots.filter(l => l.productId === p.id && l.qty > 0).find(l => ls.filter(x => x.lotId === l.id).reduce((s, x) => s + x.qty, 0) < l.qty);
    if (!lot) { notify(`Kho xuất không còn ${p.sku} đạt QC để xuất`); return ls; }
    const i = ls.findIndex(x => x.lotId === lot.id && x.dest === defaultDest);
    if (i >= 0) return ls.map((x, j) => (j === i ? { ...x, qty: x.qty + 1 } : x));
    const empty = ls.findIndex(x => !x.lotId);
    const line = { ...blankLine(), lotId: lot.id, qty: 1 };
    return empty >= 0 ? ls.map((x, j) => (j === empty ? line : x)) : [...ls, line];
  });

  const whName = (id?: string) => warehouses.find(w => w.id === (id || 'MAIN'))?.name || 'Kho chính';
  const valid = lines.filter(l => l.lotId && l.qty > 0);
  const pickedOrders = fgOrders.filter(o => orderIds.includes(o.id));
  // Plain-language summary of what this note will do; also the default "lý do xuất".
  const destNames = [...new Set(valid.filter(l => l.dest).map(l => whName(l.dest)))];
  const outCount = valid.filter(l => !l.dest).length;
  const autoReason = [
    pickedOrders.length ? `Giao hàng ${[...new Set(pickedOrders.map(o => o.customerName))].join(', ')}` : '',
    destNames.length ? `Xuất hàng lên ${destNames.join(', ')}` : '',
    outCount ? 'Xuất khác' : '',
  ].filter(Boolean).join(' + ');

  const save = async () => {
    if (!valid.length && !orderIds.length) return notify('Chưa có gì để xuất: tích đơn bán ở bước 1 hoặc thêm lô ở bước 2');
    const issueReason = head.issueReason.trim() || autoReason;
    // The same lot on several lines must not exceed what is in stock.
    for (const lot of lots) {
      const want = valid.filter(l => l.lotId === lot.id).reduce((s, l) => s + l.qty, 0);
      if (want > lot.qty) return notify(`Lô ${lot.lotNo} (${lot.sku}) chỉ còn ${lot.qty}, đang xuất ${want}`);
    }
    const r = await run(() => crm.inventory.fgIssue({
      warehouseId: from,
      receiver: head.receiver.trim() || undefined, issueReason, vehicle: head.vehicle.trim() || undefined,
      issuedAt: head.issuedAt ? new Date(head.issuedAt).toISOString() : undefined, note: head.note.trim() || undefined,
      lines: [...orderIds.map(orderId => ({ orderId })), ...valid.map(l => ({ lotId: l.lotId, qty: l.qty, toWarehouseId: l.dest || undefined, note: l.note.trim() || undefined }))],
    }));
    if (r) { notify(`Đã lập phiếu xuất kho ${r.voucher.code}`); setSaved(r.voucher); }
  };

  if (saved) return (
    <Modal open onClose={onDone} title={`Đã lập phiếu ${saved.code}`}
      footer={<><Button variant="secondary" onClick={onDone}>Đóng</Button><Button onClick={() => printVoucher(saved.id).catch(e => notify(e.message))}><Printer className="w-4 h-4" /> In phiếu xuất kho</Button></>}>
      <div className="space-y-2 text-sm">
        <div className="flex items-center gap-2 font-semibold text-emerald-700"><CheckCircle2 className="w-5 h-5" /> Xuất tại {whName(saved.warehouseId)} · {saved.issueReason}</div>
        <ul className="text-xs text-slate-600 space-y-0.5">
          {saved.lines.map((l, i) => <li key={i}>{l.name} · lô {l.lotNo} · <b>{l.qty.toLocaleString('vi-VN')}</b> {l.unit} · {packSpec(l.packSize)} · {cartonNote(l.qty, l.packSize, l.unit)} · {l.orderId ? `đơn ${l.orderCode} – ${l.customerName}` : l.toWarehouseId ? `về ${whName(l.toWarehouseId)}` : 'xuất khác'}</li>)}
        </ul>
        <p className="text-xs text-slate-500">In phiếu (mẫu QR04.003D) để người nhận, thủ kho ký. Hàng gửi về kho khác đã nằm ở kho đó (giữ số lô, HSD, trạng thái QC). Hàng theo đơn bán đã trừ kho khi xác nhận đơn — phiếu chỉ in lại đúng lô đơn đã lấy. Có thể in lại ở tab Xuất thành phẩm.</p>
      </div>
    </Modal>
  );

  return (
    <Modal open onClose={onClose} wide title="Xuất kho thành phẩm (phiếu xuất kho kiêm lệnh xuất kho)"
      footer={<><Button variant="secondary" onClick={onClose}>Huỷ</Button><Button disabled={busy} onClick={save}><Factory className="w-4 h-4" /> Lưu phiếu xuất</Button></>}>
      <div className="space-y-3">
        <div className="grid sm:grid-cols-[1fr_2fr] gap-3 items-end">
          <Field label="Xuất từ kho"><Select value={from} onChange={e => changeFrom(e.target.value)}>{active.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</Select></Field>
          <p className="text-xs text-slate-600 bg-slate-50 rounded-lg px-3 py-2">Một phiếu dùng cho <b>một hoặc cả hai</b> việc: <b>① giao hàng cho khách</b> theo đơn bán, <b>② gửi hàng sang kho khác</b> (VD lên kho văn phòng). Làm bước nào thì điền bước đó.</p>
        </div>

        <Step n={1} title="Giao hàng cho khách" sub={<>Tích các đơn bán sẽ giao từ <b>{whName(from)}</b>. Kho đã trừ khi xác nhận đơn — phiếu chỉ in ra để ký giao, không trừ thêm.</>}>
          {ordersQ.loading && !ordersQ.data ? <Loading /> : fgOrders.length === 0 ? (
            <div className="text-xs text-slate-600 space-y-1.5">
              <p>Chưa có đơn nào xuất từ <b>{whName(from)}</b>.</p>
              {elsewhere.map(e => (
                <p key={e.warehouseId} className="flex flex-wrap items-center gap-2">
                  <span>Có <b>{e.count} đơn</b> đang chờ giao từ <b>{whName(e.warehouseId)}</b>.</span>
                  <Button variant="secondary" onClick={() => changeFrom(e.warehouseId)}>Xem đơn ở {whName(e.warehouseId)}</Button>
                </p>
              ))}
              <p className="text-slate-500">Muốn giao thẳng cho khách từ {whName(from)}: khi tạo đơn bán, ở ô <b>Xuất từ kho</b> chọn <b>{whName(from)}</b>, xác nhận đơn rồi quay lại đây. Không có đơn thì bỏ qua bước này.</p>
            </div>
          ) : (
            <ul className="divide-y divide-slate-100">{fgOrders.map(o => (
              <li key={o.id}><label className="flex items-start gap-2 py-1.5 text-sm cursor-pointer">
                <input type="checkbox" className="mt-1" checked={orderIds.includes(o.id)} onChange={() => toggleOrder(o.id)} />
                <span className="min-w-0"><b>{o.code}</b> · {o.customerName} <span className="text-xs text-slate-400">{o.status}</span>
                  <span className="block text-xs text-slate-500">{o.lots.map(l => `${l.name} · lô ${l.lotNo} · ${l.qty.toLocaleString('vi-VN')} ${l.unit} (${cartonNote(l.qty, l.packSize, l.unit)})`).join('; ')}</span></span>
              </label></li>))}</ul>
          )}
        </Step>

        <Step n={2} title="Gửi hàng sang kho khác (không theo đơn)" sub="Chọn lô và số lượng. Hàng được chuyển sang kho nhận, giữ nguyên số lô, HSD. Không gửi thì bỏ qua bước này.">
          {lotsQ.loading && !lotsQ.data ? <Loading /> : lots.length === 0 ? <Empty text={`${whName(from)} không còn lô thành phẩm đạt QC, còn hạn`} /> : (
            <div className="space-y-2">
              <div className="grid sm:grid-cols-2 gap-2 items-end">
                <Field label="Gửi đến" hint="Áp dụng cho các lô thêm mới; đổi riêng từng dòng được">
                  <Select value={defaultDest} onChange={e => { const d = e.target.value; setDefaultDest(d); setLines(ls => ls.map(l => (l.lotId ? l : { ...l, dest: d }))); }}>
                    {others.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
                    <option value={OUT}>Xuất khác — hàng mẫu, tặng… (trừ kho, không gắn khách)</option>
                  </Select>
                </Field>
                <ScanInput products={products} notify={notify} onProduct={onScan} id="fg-scan" />
              </div>
              {lines.map((l, i) => {
                const lot = lots.find(x => x.id === l.lotId);
                const p = lot ? productOf.get(lot.productId) : undefined;
                return (
                  <div key={i} className="border border-slate-200 rounded-xl p-3 space-y-2">
                    <div className="grid grid-cols-[1fr_auto] sm:grid-cols-[1fr_120px_200px_auto] gap-2 items-end">
                      <Field label="Lô thành phẩm" className="col-span-2 sm:col-span-1">
                        <Select value={l.lotId} onChange={e => set(i, { lotId: e.target.value, qty: lots.find(x => x.id === e.target.value)?.qty || 0 })}>
                          <option value="">— Chọn lô —</option>
                          {lots.map(x => <option key={x.id} value={x.id}>{x.name} · lô {x.lotNo} · {x.expiryDate ? `HSD ${fmtDate(x.expiryDate)}` : 'không hạn'} · còn {x.qty}</option>)}
                        </Select>
                      </Field>
                      <Field label={lot ? `SL (tối đa ${lot.qty})` : 'Số lượng'}><Input type="number" inputMode="numeric" min={1} max={lot?.qty} value={l.qty || ''} onChange={e => set(i, { qty: Math.max(0, Math.min(lot?.qty ?? Infinity, Math.round(Number(e.target.value) || 0))) })} /></Field>
                      <Field label="Gửi đến">
                        <Select value={l.dest} onChange={e => set(i, { dest: e.target.value })}>
                          {others.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
                          <option value={OUT}>Xuất khác</option>
                        </Select>
                      </Field>
                      <button onClick={() => setLines(ls => ls.filter((_, j) => j !== i))} className="p-2.5 text-slate-400 hover:text-rose-600 cursor-pointer" aria-label={`Xoá dòng ${i + 1}`}><Trash2 className="w-4 h-4" /></button>
                    </div>
                    {lot && (
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
                        <span className="text-slate-500">Quy cách (ISO): <b className={p?.packSize ? 'text-slate-800' : 'text-amber-700'}>{packSpec(p?.packSize)}</b>{!p?.packSize && ' — sản phẩm chưa có quy cách đóng thùng'}</span>
                        {l.qty > 0 && <span className="text-slate-500">In trên phiếu: <b className="text-slate-800">{cartonNote(l.qty, p?.packSize, lot.unit)}</b></span>}
                        <Input value={l.note} onChange={e => set(i, { note: e.target.value })} placeholder="Ghi chú thêm cho dòng (không bắt buộc)" className="!py-1 text-xs flex-1 min-w-48" />
                      </div>
                    )}
                  </div>
                );
              })}
              <Button variant="ghost" onClick={() => setLines(ls => [...ls, blankLine()])}><Plus className="w-4 h-4" /> Thêm lô</Button>
            </div>
          )}
        </Step>

        <Step n={3} title="Thông tin phiếu">
          <div className="grid sm:grid-cols-2 gap-3">
            <Field label="Người nhận"><Input value={head.receiver} onChange={e => h({ receiver: e.target.value })} placeholder="VD: Tính tài xế" /></Field>
            <Field label="Lý do xuất" hint="Để trống = tự ghi theo nội dung phiếu"><Input value={head.issueReason} onChange={e => h({ issueReason: e.target.value })} placeholder={autoReason || 'Tự ghi theo đơn / lô đã chọn'} /></Field>
            <Field label="Biển số xe"><Input value={head.vehicle} onChange={e => h({ vehicle: e.target.value })} placeholder="Không bắt buộc" /></Field>
            <Field label="Thời gian xuất"><Input type="datetime-local" value={head.issuedAt} onChange={e => h({ issuedAt: e.target.value })} /></Field>
          </div>
          <Field label="Ghi chú phiếu" className="mt-3"><Textarea rows={2} value={head.note} onChange={e => h({ note: e.target.value })} /></Field>
        </Step>

        <div className={`rounded-lg px-3 py-2 text-sm ${pickedOrders.length || valid.length ? 'bg-teal-50 text-teal-900' : 'bg-amber-50 text-amber-800'}`}>
          {pickedOrders.length || valid.length ? (
            <>Phiếu sẽ gồm: {[
              pickedOrders.length ? `${pickedOrders.length} đơn giao khách` : '',
              ...destNames.map(n => `${valid.filter(l => l.dest && whName(l.dest) === n).length} lô gửi về ${n}`),
              outCount ? `${outCount} lô xuất khác` : '',
            ].filter(Boolean).join(' · ')}.</>
          ) : 'Chưa chọn gì: tích đơn ở bước 1 và / hoặc thêm lô ở bước 2.'}
        </div>
        <p className="text-xs text-slate-500">Chỉ lô <b>Đạt</b> QC, còn hạn mới xuất được. Quy cách đóng thùng lấy từ PURE GLOBAL QMS. Hàng bán cho khách luôn đi theo đơn bán (công nợ, hoá đơn, thu hồi theo tên khách) — không dùng "Xuất khác" cho hàng bán.</p>
      </div>
    </Modal>
  );
}
