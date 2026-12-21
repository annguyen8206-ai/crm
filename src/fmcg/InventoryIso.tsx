// Warehouse records an ISO 9001 / ISO 22000 audit looks for, beyond receipts and issues:
// - Lot management: identification (lot, NSX, HSD, warehouse, storage location) and
//   status (chờ kiểm / đạt / tạm giữ / không đạt), with history; recall = put a lot on hold
//   and see every customer who received it.
// - Stock movement report (báo cáo nhập – xuất – tồn) for any period, printable.
import React, { useMemo, useState } from 'react';
import { Search, Route, MapPin, ShieldAlert, Printer, Settings2 } from 'lucide-react';
import { crm, QC_STATUSES, type LotView, type QcStatus, type Warehouse, type ExpiryStatus } from './api';
import { Card, Tabs, Stat, Table, MobileList, Th, Td, Badge, Button, Modal, Field, Input, Select, Textarea, Loading, ErrorBox, Empty, useLoad, useAction, fmtDate, fmtDateTime, today, shortVnd, type Tone } from './ui';
import { printHtml, escapeHtml as esc, fmtDmy } from './printVoucher';

export const QC_TONE: Record<QcStatus, Tone> = { 'Chờ kiểm': 'amber', 'Đạt': 'green', 'Tạm giữ': 'violet', 'Không đạt': 'red' };
const EXPIRY_TONE: Record<ExpiryStatus, Tone> = { 'Hết hạn': 'red', 'Cận date': 'amber', 'Còn hạn': 'green', 'Không hạn': 'slate' };
const expiryText = (l: LotView) => (l.status === 'Hết hạn' ? `Hết hạn ${Math.abs(l.daysLeft || 0)} ngày` : l.status === 'Không hạn' ? 'Không hạn' : `Còn ${l.daysLeft} ngày`);

export function QcBadge({ qc }: { qc?: QcStatus }) {
  return <Badge tone={QC_TONE[qc || 'Đạt']}>{qc || 'Đạt'}</Badge>;
}

function IconAction({ title, onClick, danger, children }: { title: string; onClick: () => void; danger?: boolean; children: React.ReactNode }) {
  return (
    <button type="button" title={title} aria-label={title} onClick={onClick}
      className={`p-2 rounded-lg cursor-pointer hover:bg-slate-100 ${danger ? 'text-rose-600' : 'text-slate-500 hover:text-blue-700'}`}>{children}</button>
  );
}

// ================================================================ lot management
export function LotsPanel({ refreshKey, wh, warehouses, manage, onTrace, onChanged, notify }: {
  refreshKey: number; wh: string; warehouses: Warehouse[]; manage: boolean; onTrace: (id: string) => void; onChanged: () => void; notify: (m: string) => void;
}) {
  const [qc, setQc] = useState<'' | QcStatus>('');
  const [q, setQ] = useState('');
  const [empty, setEmpty] = useState(false);
  const [edit, setEdit] = useState<{ lot: LotView; recall?: boolean } | null>(null);
  const { data, error, loading, reload } = useLoad(() => crm.inventory.lots({ warehouseId: wh || undefined, includeEmpty: empty || undefined }), [refreshKey, wh, empty]);
  const whName = (id?: string) => warehouses.find(w => w.id === (id || 'MAIN'))?.name || 'Kho chính';
  const lots = data?.lots || [];
  const count = (s: QcStatus) => lots.filter(l => l.qc === s && l.qty > 0).length;
  const shown = useMemo(() => lots
    .filter(l => !qc || l.qc === qc)
    .filter(l => !q || `${l.sku} ${l.name} ${l.lotNo} ${l.location || ''}`.toLowerCase().includes(q.toLowerCase())), [lots, qc, q]);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (loading && !data) return <Loading />;
  return (
    <>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Stat label="Lô đang lưu kho" value={lots.filter(l => l.qty > 0).length} hint={`${lots.reduce((s, l) => s + l.qty, 0).toLocaleString('vi-VN')} đơn vị`} />
        <Stat label="Chờ kiểm (biệt trữ)" value={count('Chờ kiểm')} tone={count('Chờ kiểm') ? 'amber' : undefined} hint="Chưa được bán cho đến khi QC duyệt Đạt" />
        <Stat label="Tạm giữ / thu hồi" value={count('Tạm giữ')} tone={count('Tạm giữ') ? 'amber' : undefined} />
        <Stat label="Không đạt" value={count('Không đạt')} tone={count('Không đạt') ? 'red' : 'green'} hint="Chỉ được xuất huỷ hoặc trả NCC" />
      </div>
      <div className="flex flex-col sm:flex-row gap-2 sm:items-center">
        <Tabs<'' | QcStatus> value={qc} onChange={setQc} items={[{ id: '', label: 'Tất cả' }, ...QC_STATUSES.map(s => ({ id: s, label: s }))]} />
        <div className="relative flex-1"><Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" /><Input value={q} onChange={e => setQ(e.target.value)} placeholder="Tìm số lô, SKU, tên, vị trí…" className="pl-9" /></div>
        <label className="text-xs text-slate-600 flex items-center gap-2 whitespace-nowrap"><input type="checkbox" checked={empty} onChange={e => setEmpty(e.target.checked)} /> Gồm lô đã hết hàng</label>
      </div>
      <p className="text-xs text-slate-500">Mỗi lô được nhận diện bằng số lô, NSX, HSD, kho và vị trí lưu. Chỉ lô <b>Đạt</b> và còn hạn mới được xuất bán (FEFO). Thu hồi lô: chuyển lô sang <b>Tạm giữ</b> rồi dùng <b>Truy xuất</b> để có danh sách khách đã nhận.</p>
      <Card>
        {shown.length === 0 ? <Empty text="Không có lô phù hợp" /> : (<>
          <MobileList rows={shown} keyOf={l => l.id} render={l => (
            <div className="space-y-1.5">
              <div className="flex justify-between gap-3"><div className="min-w-0"><div className="font-semibold">{l.name}</div>
                <div className="text-xs text-slate-500">Lô <b>{l.lotNo}</b> · {whName(l.warehouseId)}{l.location ? ` · ${l.location}` : ''}</div>
                <div className="text-xs text-slate-500">NSX {l.mfgDate ? fmtDate(l.mfgDate) : '—'} · HSD {l.expiryDate ? fmtDate(l.expiryDate) : '—'}</div></div>
                <div className="font-bold tabular-nums shrink-0">{l.qty.toLocaleString('vi-VN')} <span className="text-xs font-normal text-slate-500">{l.unit}</span></div></div>
              <div className="flex flex-wrap items-center gap-2"><QcBadge qc={l.qc} /><Badge tone={EXPIRY_TONE[l.status]}>{expiryText(l)}</Badge>
                <button onClick={() => onTrace(l.id)} className="text-xs font-bold text-blue-700 cursor-pointer py-1">Truy xuất</button>
                {manage && <button onClick={() => setEdit({ lot: l })} className="text-xs font-bold text-blue-700 cursor-pointer py-1">Trạng thái / vị trí</button>}
              </div>
            </div>
          )} />
          <Table desktopOnly>
            <thead className="border-b border-slate-100"><tr><Th>Sản phẩm · số lô</Th><Th>Kho · vị trí</Th><Th>NSX · HSD</Th><Th>Chất lượng</Th><Th className="text-right">Tồn</Th><Th>Ngày nhập</Th><Th /></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {shown.map(l => (
                <tr key={l.id} className={l.qty <= 0 ? 'opacity-60' : ''}>
                  <Td><div className="font-semibold">{l.name}</div><div className="text-xs text-slate-400">{l.sku} · lô <span className="font-mono text-slate-700">{l.lotNo}</span></div></Td>
                  <Td className="text-xs">{whName(l.warehouseId)}{l.location && <div className="text-slate-500 flex items-center gap-1"><MapPin className="w-3 h-3" />{l.location}</div>}</Td>
                  <Td className="text-xs whitespace-nowrap">{(l.mfgDate || l.expiryDate) && <div>{l.mfgDate ? fmtDate(l.mfgDate) : '—'} · <b>{l.expiryDate ? fmtDate(l.expiryDate) : '—'}</b></div>}<Badge tone={EXPIRY_TONE[l.status]}>{expiryText(l)}</Badge></Td>
                  <Td><QcBadge qc={l.qc} /></Td>
                  <Td className="text-right tabular-nums font-semibold">{l.qty.toLocaleString('vi-VN')}</Td>
                  <Td className="text-xs whitespace-nowrap">{fmtDate(l.receivedAt)}</Td>
                  <Td className="text-right whitespace-nowrap">
                    <IconAction title="Truy xuất lô" onClick={() => onTrace(l.id)}><Route className="w-4 h-4" /></IconAction>
                    {manage && <IconAction title="Đổi trạng thái / vị trí" onClick={() => setEdit({ lot: l })}><Settings2 className="w-4 h-4" /></IconAction>}
                    {manage && l.qc !== 'Tạm giữ' && l.qty > 0 && <IconAction title="Thu hồi lô (tạm giữ)" danger onClick={() => setEdit({ lot: l, recall: true })}><ShieldAlert className="w-4 h-4" /></IconAction>}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </>)}
      </Card>
      {edit && <LotStatusModal lot={edit.lot} recall={edit.recall} notify={notify} onClose={() => setEdit(null)}
        onDone={() => { setEdit(null); onChanged(); }} onTrace={() => { onTrace(edit.lot.id); setEdit(null); }} />}
    </>
  );
}

function LotStatusModal({ lot, recall, notify, onClose, onDone, onTrace }: { lot: LotView; recall?: boolean; notify: (m: string) => void; onClose: () => void; onDone: () => void; onTrace: () => void }) {
  const [qc, setQc] = useState<QcStatus>(recall ? 'Tạm giữ' : lot.qc);
  const [location, setLocation] = useState(lot.location || '');
  const [note, setNote] = useState(recall ? 'Thu hồi lô: ' : '');
  const { busy, run } = useAction(notify);
  const changed = qc !== lot.qc;
  const save = async () => {
    if (changed && qc !== 'Đạt' && !note.trim()) return notify('Ghi rõ lý do');
    const r = await run(() => crm.inventory.setLot(lot.id, { qcStatus: qc, location, note: note.trim() || undefined }));
    if (r) { notify(`Đã cập nhật lô ${lot.lotNo}`); onDone(); }
  };
  return (
    <Modal open onClose={onClose} title={`${recall ? 'Thu hồi' : 'Trạng thái'} lô ${lot.lotNo} · ${lot.name}`}
      footer={<><Button variant="secondary" onClick={onClose}>Huỷ</Button><Button variant={qc === 'Không đạt' || recall ? 'danger' : 'primary'} disabled={busy} onClick={save}>Lưu</Button></>}>
      <div className="space-y-4 text-sm">
        <div className="text-slate-600">Tồn {lot.qty.toLocaleString('vi-VN')} {lot.unit} · HSD {lot.expiryDate ? fmtDate(lot.expiryDate) : '—'} · hiện tại <QcBadge qc={lot.qc} /></div>
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label="Trạng thái chất lượng"><Select value={qc} onChange={e => setQc(e.target.value as QcStatus)}>{QC_STATUSES.map(s => <option key={s}>{s}</option>)}</Select></Field>
          <Field label="Vị trí lưu kho" hint="Khu – kệ – tầng – ô, VD A-02-03"><Input value={location} onChange={e => setLocation(e.target.value.toUpperCase())} placeholder="A-02-03" /></Field>
        </div>
        {qc !== 'Đạt' && <div className="text-xs bg-amber-50 border border-amber-200 rounded-xl p-3 text-amber-900">Lô ở trạng thái <b>{qc}</b> sẽ <b>không được xuất bán</b>.{qc === 'Không đạt' ? ' Chỉ được lập phiếu Xuất huỷ hoặc Xuất trả NCC.' : ''}</div>}
        {recall && <div className="text-xs bg-rose-50 border border-rose-200 rounded-xl p-3 text-rose-900">Sau khi lưu, mở <button onClick={onTrace} className="font-bold underline cursor-pointer">Truy xuất lô</button> để có danh sách đơn hàng / khách hàng đã nhận lô này và liên hệ thu hồi.</div>}
        <Field label={changed && qc !== 'Đạt' ? 'Lý do (bắt buộc)' : 'Ghi chú'}><Textarea rows={2} value={note} onChange={e => setNote(e.target.value)} placeholder="Số phiếu kiểm nghiệm, biên bản QC, lý do tạm giữ…" /></Field>
        {!!lot.statusLog?.length && (
          <div>
            <div className="font-bold mb-1">Lịch sử trạng thái</div>
            <ul className="divide-y divide-slate-100 border border-slate-200 rounded-xl text-xs">
              {[...lot.statusLog].reverse().map((s, i) => (
                <li key={i} className="px-3 py-2"><span className="text-slate-500">{fmtDateTime(s.at)} · {s.by}</span>
                  {s.to && <> · {s.from} → <b>{s.to}</b></>}{s.location !== undefined && <> · vị trí <b>{s.location || '—'}</b></>}{s.note && <div className="text-slate-600">{s.note}</div>}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Modal>
  );
}

// ================================================================ stock movement report
const monthStart = () => `${today().slice(0, 7)}-01`;

export function ReportPanel({ refreshKey, wh, warehouses, notify }: { refreshKey: number; wh: string; warehouses: Warehouse[]; notify: (m: string) => void }) {
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const [q, setQ] = useState('');
  const { data, error, loading, reload } = useLoad(() => crm.inventory.report({ from, to, warehouseId: wh || undefined }), [refreshKey, from, to, wh]);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  const rows = (data?.rows || []).filter(r => !q || `${r.sku} ${r.name}`.toLowerCase().includes(q.toLowerCase()));
  const t = data?.totals;
  const whLabel = wh ? warehouses.find(w => w.id === wh)?.name || wh : 'Tất cả kho';
  const print = () => {
    if (!data) return;
    const body = `<h1>BÁO CÁO NHẬP – XUẤT – TỒN KHO</h1><div class="sub">Từ ngày ${fmtDmy(data.from)} đến ngày ${fmtDmy(data.to)} · ${esc(whLabel)}</div>
<table><thead><tr><th>STT</th><th>Mã</th><th>Tên hàng</th><th>ĐVT</th><th>Tồn đầu kỳ</th><th>Nhập trong kỳ</th><th>Xuất trong kỳ</th><th>Tồn cuối kỳ</th><th>Giá trị tồn cuối</th></tr></thead><tbody>
${rows.map((r, i) => `<tr><td class="c">${i + 1}</td><td>${esc(r.sku)}</td><td>${esc(r.name)}</td><td class="c">${esc(r.unit)}</td><td class="r">${r.opening.toLocaleString('vi-VN')}</td><td class="r">${r.inQty.toLocaleString('vi-VN')}</td><td class="r">${r.outQty.toLocaleString('vi-VN')}</td><td class="r">${r.closing.toLocaleString('vi-VN')}</td><td class="r">${(r.closing * r.cost).toLocaleString('vi-VN')}</td></tr>`).join('')}
<tr class="b"><td colspan="4" class="r">Cộng</td><td class="r">${rows.reduce((s, r) => s + r.opening, 0).toLocaleString('vi-VN')}</td><td class="r">${rows.reduce((s, r) => s + r.inQty, 0).toLocaleString('vi-VN')}</td><td class="r">${rows.reduce((s, r) => s + r.outQty, 0).toLocaleString('vi-VN')}</td><td class="r">${rows.reduce((s, r) => s + r.closing, 0).toLocaleString('vi-VN')}</td><td class="r">${rows.reduce((s, r) => s + r.closing * r.cost, 0).toLocaleString('vi-VN')}</td></tr></tbody></table>
<div class="sign" style="grid-template-columns:repeat(3,1fr)"><div><b>Người lập</b><br><i>(Ký, ghi rõ họ tên)</i></div><div><b>Thủ kho</b><br><i>(Ký, ghi rõ họ tên)</i></div><div><b>Kế toán trưởng</b><br><i>(Ký, ghi rõ họ tên)</i></div></div>`;
    try { printHtml(`Nhập xuất tồn ${data.from} – ${data.to}`, body); } catch (e: any) { notify(e.message); }
  };
  return (
    <>
      <div className="flex flex-col sm:flex-row gap-2 sm:items-end">
        <Field label="Từ ngày"><Input type="date" value={from} max={to} onChange={e => setFrom(e.target.value)} /></Field>
        <Field label="Đến ngày"><Input type="date" value={to} min={from} onChange={e => setTo(e.target.value)} /></Field>
        <div className="relative flex-1"><Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" /><Input value={q} onChange={e => setQ(e.target.value)} placeholder="Tìm SKU, tên…" className="pl-9" /></div>
        <Button variant="secondary" onClick={print} disabled={!data}><Printer className="w-4 h-4" /> In báo cáo</Button>
      </div>
      {t && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <Stat label="Tồn đầu kỳ" value={t.opening.toLocaleString('vi-VN')} hint={shortVnd(t.openingValue)} />
          <Stat label="Nhập trong kỳ" value={t.inQty.toLocaleString('vi-VN')} tone="green" />
          <Stat label="Xuất trong kỳ" value={t.outQty.toLocaleString('vi-VN')} tone="red" />
          <Stat label="Tồn cuối kỳ" value={t.closing.toLocaleString('vi-VN')} hint={shortVnd(t.closingValue)} />
        </div>
      )}
      <p className="text-xs text-slate-500">{whLabel}. Nhập gồm nhập mua, trả hàng, hoàn kho, kiểm kê thừa{wh ? ', nhận chuyển kho' : ''}; xuất gồm bán, huỷ, mẫu/tặng, trả NCC, kiểm kê thiếu{wh ? ', chuyển kho đi' : ''}. Tồn cuối kỳ = tồn đầu + nhập − xuất. Giá trị theo giá vốn sản phẩm.</p>
      <Card>
        {loading && !data ? <Loading /> : rows.length === 0 ? <Empty text="Không có biến động trong kỳ" /> : (<>
          <MobileList rows={rows} keyOf={r => r.productId} render={r => (
            <div className="space-y-1 text-sm">
              <div className="font-semibold">{r.name} <span className="text-xs font-normal text-slate-400">{r.sku}</span></div>
              <div className="grid grid-cols-4 gap-2 text-xs tabular-nums">
                <div><div className="text-slate-400">Đầu kỳ</div>{r.opening.toLocaleString('vi-VN')}</div>
                <div><div className="text-slate-400">Nhập</div><span className="text-emerald-700">{r.inQty.toLocaleString('vi-VN')}</span></div>
                <div><div className="text-slate-400">Xuất</div><span className="text-rose-600">{r.outQty.toLocaleString('vi-VN')}</span></div>
                <div><div className="text-slate-400">Cuối kỳ</div><b>{r.closing.toLocaleString('vi-VN')}</b></div>
              </div>
            </div>
          )} />
          <Table desktopOnly>
            <thead className="border-b border-slate-100"><tr><Th>Sản phẩm</Th><Th>ĐVT</Th><Th className="text-right">Tồn đầu kỳ</Th><Th className="text-right">Nhập</Th><Th className="text-right">Xuất</Th><Th className="text-right">Tồn cuối kỳ</Th><Th className="text-right">Giá trị tồn cuối</Th><Th>Chi tiết</Th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map(r => (
                <tr key={r.productId}>
                  <Td><div className="font-semibold">{r.name}</div><div className="text-xs text-slate-400">{r.sku}</div></Td>
                  <Td className="text-xs">{r.unit}</Td>
                  <Td className="text-right tabular-nums">{r.opening.toLocaleString('vi-VN')}</Td>
                  <Td className="text-right tabular-nums text-emerald-700">{r.inQty.toLocaleString('vi-VN')}</Td>
                  <Td className="text-right tabular-nums text-rose-600">{r.outQty.toLocaleString('vi-VN')}</Td>
                  <Td className="text-right tabular-nums font-semibold">{r.closing.toLocaleString('vi-VN')}</Td>
                  <Td className="text-right tabular-nums">{shortVnd(r.closing * r.cost)}</Td>
                  <Td className="text-[11px] text-slate-500 max-w-72">{Object.entries(r.byType).map(([k, v]) => `${k} ${v > 0 ? '+' : ''}${v}`).join(' · ') || '—'}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </>)}
      </Card>
    </>
  );
}
