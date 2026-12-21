// Warehouse screen extras: purchase orders + reorder suggestions, warehouse list, stock transfers.
import React, { useState } from 'react';
import { Plus, Trash2, ShoppingCart, PackageCheck, XCircle, ArrowLeftRight, Printer, CheckCircle2 } from 'lucide-react';
import { crm, type Warehouse, type PurchaseOrder, type ReorderRow, type LotView, type Product, type InventoryVoucher, type QcStatus } from './api';
import { ScanInput } from './ScanInput';
import { printTransfer } from './printVoucher';
import {
  Card, Stat, Table, MobileList, Th, Td, Badge, Button, Modal, Field, Input, Select, Textarea,
  Loading, ErrorBox, Empty, useLoad, useAction, vnd, shortVnd, fmtDate, fmtDateTime, today, type Tone,
} from './ui';

const PO_TONE: Record<PurchaseOrder['status'], Tone> = { 'Đã đặt': 'blue', 'Nhận một phần': 'amber', 'Đã nhận': 'green', 'Đã huỷ': 'slate' };
const whName = (ws: Warehouse[], id?: string) => ws.find(w => w.id === (id || 'MAIN'))?.name || 'Kho chính';

// ================================================================ purchase orders
export function PurchasePanel({ refreshKey, manage, warehouses, notify, onChanged }: {
  refreshKey: number; manage: boolean; warehouses: Warehouse[]; notify: (m: string) => void; onChanged: () => void;
}) {
  const reorder = useLoad(() => crm.inventory.reorder(), [refreshKey]);
  const pos = useLoad(() => crm.inventory.purchaseOrders(), [refreshKey]);
  const [create, setCreate] = useState<ReorderRow[] | null>(null);
  const [receiving, setReceiving] = useState<PurchaseOrder | null>(null);
  const [cancelling, setCancelling] = useState<PurchaseOrder | null>(null);
  const { busy, run } = useAction(notify);
  if (reorder.error) return <ErrorBox error={reorder.error} onRetry={reorder.reload} />;
  if (pos.error) return <ErrorBox error={pos.error} onRetry={pos.reload} />;
  const suggestions = reorder.data?.rows || [];
  const list = pos.data?.purchaseOrders || [];
  const open = list.filter(p => p.status === 'Đã đặt' || p.status === 'Nhận một phần');
  return (
    <>
      <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
        <Stat label="Cần đặt thêm" value={suggestions.length} tone={suggestions.length ? 'amber' : 'green'} hint="Tồn bán được ≤ mức tối thiểu" />
        <Stat label="Đơn đặt hàng đang chờ" value={open.length} hint={shortVnd(open.reduce((s, p) => s + p.total, 0))} />
        <Stat label="Tổng đơn đặt hàng" value={list.length} />
      </div>

      <Card title="Gợi ý đặt hàng" actions={manage && suggestions.length > 0 && <Button onClick={() => setCreate(suggestions)}><ShoppingCart className="w-4 h-4" /> Tạo đơn từ gợi ý</Button>}>
        {reorder.loading && !reorder.data ? <Loading /> : suggestions.length === 0 ? <Empty text="Không có sản phẩm nào dưới mức tồn tối thiểu" /> : (
          <Table>
            <thead className="border-b border-slate-100"><tr><Th>Sản phẩm</Th><Th className="text-right">Bán được</Th><Th className="text-right">Tối thiểu</Th><Th className="text-right">Đang về</Th><Th className="text-right">Gợi ý đặt</Th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {suggestions.map(r => (
                <tr key={r.productId}>
                  <Td><div className="font-semibold">{r.name}</div><div className="text-xs text-slate-400">{r.sku} · {r.unit}</div></Td>
                  <Td className="text-right tabular-nums text-rose-600 font-bold">{r.sellable}</Td>
                  <Td className="text-right tabular-nums">{r.minStock}</Td>
                  <Td className="text-right tabular-nums">{r.onOrder || '—'}</Td>
                  <Td className="text-right tabular-nums font-semibold">{r.suggestQty}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        <p className="text-xs text-slate-500 px-4 pb-3">Mức tồn tối thiểu và số lượng đặt mỗi lần chỉnh trong mục Sản phẩm (mặc định tối thiểu 10).</p>
      </Card>

      <Card title="Đơn đặt hàng nhà cung cấp" actions={manage && <Button variant="secondary" onClick={() => setCreate([])}><Plus className="w-4 h-4" /> Đơn mới</Button>}>
        {pos.loading && !pos.data ? <Loading /> : list.length === 0 ? <Empty text="Chưa có đơn đặt hàng" /> : (
          <MobileList rows={list} keyOf={p => p.id} render={p => (
            <div className="space-y-1.5 text-sm">
              <div className="flex justify-between gap-3">
                <div className="min-w-0"><div className="font-semibold">{p.code} <Badge tone={PO_TONE[p.status]}>{p.status}</Badge></div>
                  <div className="text-xs text-slate-500">{p.supplier} · {whName(warehouses, p.warehouseId)} · {fmtDateTime(p.createdAt)}{p.expectedDate ? ` · dự kiến ${fmtDate(p.expectedDate)}` : ''}</div></div>
                <div className="font-bold tabular-nums shrink-0">{vnd(p.total)}</div>
              </div>
              <ul className="text-xs text-slate-600">
                {p.lines.map(l => <li key={l.productId}>{l.sku} · {l.name}: <b>{l.receivedQty}/{l.qty}</b> {l.unit}</li>)}
              </ul>
              {p.receipts.length > 0 && <div className="text-xs text-slate-400">Phiếu nhập: {p.receipts.join(', ')}</div>}
              {manage && (p.status === 'Đã đặt' || p.status === 'Nhận một phần') && (
                <div className="flex gap-2 pt-1">
                  <Button onClick={() => setReceiving(p)}><PackageCheck className="w-4 h-4" /> Nhận hàng</Button>
                  <Button variant="ghost" disabled={busy} onClick={() => setCancelling(p)}><XCircle className="w-4 h-4" /> {p.receipts.length ? 'Đóng đơn' : 'Huỷ'}</Button>
                </div>
              )}
            </div>
          )} />
        )}
      </Card>

      {create && <PoModal preset={create} warehouses={warehouses} notify={notify} onClose={() => setCreate(null)} onDone={() => { setCreate(null); onChanged(); }} />}
      {receiving && <ReceivePoModal po={receiving} notify={notify} onClose={() => setReceiving(null)} onDone={() => { setReceiving(null); onChanged(); }} />}
      {cancelling && (
        <Modal open onClose={() => setCancelling(null)} title={`${cancelling.receipts.length ? 'Đóng' : 'Huỷ'} ${cancelling.code}`}
          footer={<><Button variant="secondary" onClick={() => setCancelling(null)}>Đóng</Button><Button variant="danger" disabled={busy} onClick={async () => {
            const r = await run(() => crm.inventory.cancelPo(cancelling.id), cancelling.receipts.length ? 'Đã đóng đơn đặt hàng' : 'Đã huỷ đơn đặt hàng');
            if (r) { setCancelling(null); onChanged(); }
          }}>Xác nhận</Button></>}>
          <p className="text-sm">{cancelling.receipts.length ? 'Không chờ phần hàng còn thiếu nữa — đơn sẽ chuyển sang "Đã nhận".' : 'Huỷ đơn đặt hàng này? Chưa có hàng nào được nhập.'}</p>
        </Modal>
      )}
    </>
  );
}

function PoModal({ preset, warehouses, notify, onClose, onDone }: { preset: ReorderRow[]; warehouses: Warehouse[]; notify: (m: string) => void; onClose: () => void; onDone: () => void }) {
  const products = useLoad(() => crm.products.list(), []);
  const list = (products.data?.products || []).filter(p => p.status !== 'Ngừng bán');
  const [supplier, setSupplier] = useState('');
  const [warehouseId, setWarehouseId] = useState('MAIN');
  const [expectedDate, setExpectedDate] = useState('');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<Array<{ productId: string; qty: number; cost: number }>>(
    preset.length ? preset.map(r => ({ productId: r.productId, qty: r.suggestQty, cost: r.cost || 0 })) : [{ productId: '', qty: 0, cost: 0 }]);
  const { busy, run } = useAction(notify);
  const set = (i: number, patch: Partial<{ productId: string; qty: number; cost: number }>) => setLines(ls => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const onScan = (p: Product) => setLines(ls => {
    const i = ls.findIndex(l => l.productId === p.id);
    if (i >= 0) return ls.map((l, j) => (j === i ? { ...l, qty: l.qty + 1 } : l));
    const empty = ls.findIndex(l => !l.productId);
    const line = { productId: p.id, qty: 1, cost: p.cost || 0 };
    return empty >= 0 ? ls.map((l, j) => (j === empty ? line : l)) : [...ls, line];
  });
  const save = async () => {
    const valid = lines.filter(l => l.productId && l.qty > 0);
    if (!supplier.trim()) return notify('Nhập tên nhà cung cấp');
    if (!valid.length) return notify('Thêm ít nhất 1 sản phẩm');
    const r = await run(() => crm.inventory.createPo({ supplier, warehouseId, expectedDate: expectedDate || undefined, note: note || undefined, lines: valid.map(l => ({ ...l, cost: l.cost || undefined })) }));
    if (r) { notify(`Đã tạo đơn đặt hàng ${r.purchaseOrder.code}`); onDone(); }
  };
  return (
    <Modal open onClose={onClose} wide title="Đơn đặt hàng nhà cung cấp"
      footer={<><div className="mr-auto self-center text-sm">Tổng: <b>{vnd(lines.reduce((s, l) => s + l.qty * l.cost, 0))}</b></div><Button variant="secondary" onClick={onClose}>Huỷ</Button><Button disabled={busy} onClick={save}>Tạo đơn đặt hàng</Button></>}>
      <div className="space-y-4">
        <div className="grid sm:grid-cols-3 gap-3">
          <Field label="Nhà cung cấp" required className="sm:col-span-2"><Input value={supplier} onChange={e => setSupplier(e.target.value)} placeholder="VD: Nhà máy Pure — Bình Dương" /></Field>
          <Field label="Ngày dự kiến về"><Input type="date" min={today()} value={expectedDate} onChange={e => setExpectedDate(e.target.value)} /></Field>
        </div>
        {warehouses.length > 1 && <Field label="Nhập về kho"><Select value={warehouseId} onChange={e => setWarehouseId(e.target.value)}>{warehouses.filter(w => w.active !== false).map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</Select></Field>}
        {products.loading && !products.data ? <Loading /> : (
          <div className="space-y-2">
            <ScanInput products={list} notify={notify} onProduct={onScan} id="po-scan" />
            {lines.map((l, i) => (
              <div key={i} className="grid grid-cols-[1fr_auto] sm:grid-cols-[1fr_110px_140px_auto] gap-2 items-end border border-slate-200 rounded-xl p-3">
                <Field label="Sản phẩm" className="col-span-2 sm:col-span-1">
                  <Select value={l.productId} onChange={e => set(i, { productId: e.target.value, cost: l.cost || list.find(p => p.id === e.target.value)?.cost || 0 })}>
                    <option value="">— Chọn —</option>{list.map(p => <option key={p.id} value={p.id}>{p.sku} · {p.name}</option>)}
                  </Select>
                </Field>
                <Field label="Số lượng"><Input type="number" inputMode="numeric" min={1} value={l.qty || ''} onChange={e => set(i, { qty: Math.max(0, Math.round(Number(e.target.value) || 0)) })} /></Field>
                <Field label="Giá nhập / đv"><Input type="number" inputMode="numeric" min={0} value={l.cost || ''} onChange={e => set(i, { cost: Math.max(0, Number(e.target.value) || 0) })} /></Field>
                <button onClick={() => setLines(ls => ls.filter((_, j) => j !== i))} className="p-2.5 text-slate-400 hover:text-rose-600 cursor-pointer" aria-label={`Xoá dòng ${i + 1}`}><Trash2 className="w-4 h-4" /></button>
              </div>
            ))}
            <Button variant="ghost" onClick={() => setLines(ls => [...ls, { productId: '', qty: 0, cost: 0 }])}><Plus className="w-4 h-4" /> Thêm dòng</Button>
          </div>
        )}
        <Field label="Ghi chú"><Textarea rows={2} value={note} onChange={e => setNote(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

function ReceivePoModal({ po, notify, onClose, onDone }: { po: PurchaseOrder; notify: (m: string) => void; onClose: () => void; onDone: () => void }) {
  const products = useLoad(() => crm.products.list(), []);
  const left = po.lines.filter(l => l.receivedQty < l.qty);
  const [rows, setRows] = useState(left.map(l => ({ productId: l.productId, qty: l.qty - l.receivedQty, lotNo: '', mfgDate: '', expiryDate: '', cost: l.cost || 0, qcStatus: 'Đạt' as QcStatus, location: '' })));
  const [head, setHead] = useState({ docRef: '', deliverer: '', qcBy: '', qcNote: '' });
  const [note, setNote] = useState('');
  const { busy, run } = useAction(notify);
  const set = (i: number, patch: Partial<(typeof rows)[number]>) => setRows(rs => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const trackExpiry = (id: string) => products.data?.products.find(p => p.id === id)?.trackExpiry !== false;
  const save = async () => {
    const valid = rows.filter(r => r.qty > 0);
    if (!valid.length) return notify('Nhập số lượng nhận');
    const r = await run(() => crm.inventory.receivePo(po.id, {
      note: note || undefined, docRef: head.docRef || undefined, deliverer: head.deliverer || undefined, qcBy: head.qcBy || undefined, qcNote: head.qcNote || undefined,
      lines: valid.map(r => ({ productId: r.productId, qty: r.qty, lotNo: r.lotNo, mfgDate: r.mfgDate || undefined, expiryDate: r.expiryDate || undefined, cost: r.cost || undefined, qcStatus: r.qcStatus, location: r.location || undefined })),
    }));
    if (r) { notify(`Đã nhập kho ${r.voucher.code} cho ${po.code}`); onDone(); }
  };
  return (
    <Modal open onClose={onClose} wide title={`Nhận hàng · ${po.code} · ${po.supplier}`}
      footer={<><Button variant="secondary" onClick={onClose}>Huỷ</Button><Button disabled={busy} onClick={save}><PackageCheck className="w-4 h-4" /> Lưu phiếu nhập</Button></>}>
      <div className="space-y-3">
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label="Theo hoá đơn / phiếu giao số"><Input value={head.docRef} onChange={e => setHead(h => ({ ...h, docRef: e.target.value }))} /></Field>
          <Field label="Người giao hàng"><Input value={head.deliverer} onChange={e => setHead(h => ({ ...h, deliverer: e.target.value }))} placeholder="Họ tên, biển số xe" /></Field>
          <Field label="Người kiểm tra đầu vào (QC)"><Input value={head.qcBy} onChange={e => setHead(h => ({ ...h, qcBy: e.target.value }))} /></Field>
          <Field label="Kết luận kiểm tra"><Input value={head.qcNote} onChange={e => setHead(h => ({ ...h, qcNote: e.target.value }))} placeholder="Bao bì, nhãn, COA…" /></Field>
        </div>
        <p className="text-xs text-slate-500">Nhận thiếu thì chỉ nhập số thực nhận — đơn chuyển sang "Nhận một phần" và có thể nhận tiếp lần sau.</p>
        {rows.map((r, i) => {
          const l = po.lines.find(x => x.productId === r.productId)!;
          const exp = trackExpiry(r.productId);
          return (
            <div key={r.productId} className="border border-slate-200 rounded-xl p-3 space-y-2">
              <div className="font-semibold text-sm">{l.name} <span className="text-xs font-normal text-slate-500">{l.sku} · đã nhận {l.receivedQty}/{l.qty}</span></div>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                <Field label="SL nhận"><Input type="number" inputMode="numeric" min={0} value={r.qty || ''} onChange={e => set(i, { qty: Math.max(0, Math.round(Number(e.target.value) || 0)) })} /></Field>
                <Field label="Số lô" required><Input value={r.lotNo} onChange={e => set(i, { lotNo: e.target.value.toUpperCase() })} /></Field>
                <Field label="Ngày SX"><Input type="date" max={today()} value={r.mfgDate} onChange={e => set(i, { mfgDate: e.target.value })} /></Field>
                {exp ? <Field label="Hạn sử dụng" required><Input type="date" value={r.expiryDate} onChange={e => set(i, { expiryDate: e.target.value })} /></Field> : <div className="text-xs text-slate-400 self-center">Không theo dõi HSD</div>}
                <Field label="Giá nhập / đv"><Input type="number" inputMode="numeric" min={0} value={r.cost || ''} onChange={e => set(i, { cost: Math.max(0, Number(e.target.value) || 0) })} /></Field>
                <Field label="Kiểm tra đầu vào"><Select value={r.qcStatus} onChange={e => set(i, { qcStatus: e.target.value as QcStatus })}><option value="Đạt">Đạt — cho bán</option><option value="Chờ kiểm">Chờ kiểm (biệt trữ)</option><option value="Không đạt">Không đạt</option></Select></Field>
                <Field label="Vị trí lưu"><Input value={r.location} onChange={e => set(i, { location: e.target.value.toUpperCase() })} placeholder="A-02-03" /></Field>
              </div>
            </div>
          );
        })}
        <Field label="Ghi chú"><Textarea rows={2} value={note} onChange={e => setNote(e.target.value)} placeholder="Số hoá đơn NCC, biển số xe…" /></Field>
      </div>
    </Modal>
  );
}

// ================================================================ warehouses
export function WarehousesPanel({ warehouses, admin, notify, onChanged }: { warehouses: Warehouse[]; admin: boolean; notify: (m: string) => void; onChanged: () => void }) {
  const branches = useLoad(() => crm.collection.get<{ id: string; name: string }>('branches').catch(() => []), []);
  const [edit, setEdit] = useState<Partial<Warehouse> | null>(null);
  const { busy, run } = useAction(notify);
  const save = async () => {
    if (!edit?.name?.trim()) return notify('Nhập tên kho');
    const r = await run(() => crm.inventory.saveWarehouse({ id: edit.id, code: edit.code, name: edit.name, branchId: edit.branchId || undefined, address: edit.address, active: edit.active !== false }), 'Đã lưu kho');
    if (r) { setEdit(null); onChanged(); }
  };
  return (
    <>
      <Card title="Danh sách kho" actions={admin && <Button onClick={() => setEdit({ active: true })}><Plus className="w-4 h-4" /> Thêm kho</Button>}>
        <MobileList rows={warehouses} keyOf={w => w.id} onSelect={admin ? w => setEdit(w) : undefined} render={w => (
          <div className="flex justify-between gap-3 text-sm">
            <div className="min-w-0"><div className="font-semibold">{w.name} {w.active === false && <Badge tone="slate">Ngừng dùng</Badge>}</div>
              <div className="text-xs text-slate-500">{w.code}{w.branchId ? ` · chi nhánh ${branches.data?.find(b => b.id === w.branchId)?.name || w.branchId}` : ''}{w.address ? ` · ${w.address}` : ''}</div></div>
            <div className="text-right shrink-0"><div className="font-bold tabular-nums">{w.units.toLocaleString('vi-VN')}</div><div className="text-xs text-slate-500">{shortVnd(w.value)}</div></div>
          </div>
        )} />
        <p className="text-xs text-slate-500 px-4 pb-3">Đơn hàng tự xuất từ kho gắn với chi nhánh của khách; không có thì xuất từ Kho chính. Có thể chọn kho khác khi lên đơn.</p>
      </Card>
      {edit && (
        <Modal open onClose={() => setEdit(null)} title={edit.id ? `Sửa ${edit.name}` : 'Thêm kho'}
          footer={<><Button variant="secondary" onClick={() => setEdit(null)}>Huỷ</Button><Button disabled={busy} onClick={save}>Lưu</Button></>}>
          <div className="space-y-3">
            <div className="grid sm:grid-cols-2 gap-3">
              <Field label="Tên kho" required><Input value={edit.name || ''} onChange={e => setEdit({ ...edit, name: e.target.value })} placeholder="Kho Hồ Chí Minh" /></Field>
              <Field label="Mã kho"><Input value={edit.code || ''} onChange={e => setEdit({ ...edit, code: e.target.value.toUpperCase() })} placeholder="KHO-HCM" /></Field>
            </div>
            <Field label="Phục vụ chi nhánh">
              <Select value={edit.branchId || ''} onChange={e => setEdit({ ...edit, branchId: e.target.value })}>
                <option value="">— Không gắn —</option>{(branches.data || []).map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
              </Select>
            </Field>
            <Field label="Địa chỉ"><Input value={edit.address || ''} onChange={e => setEdit({ ...edit, address: e.target.value })} /></Field>
            {edit.id && edit.id !== 'MAIN' && (
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={edit.active === false} onChange={e => setEdit({ ...edit, active: !e.target.checked })} /> Ngừng sử dụng kho này (kho phải hết hàng)</label>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}

// ================================================================ transfer
export function TransferModal({ warehouses, from: initialFrom, notify, onClose, onDone }: { warehouses: Warehouse[]; from: string; notify: (m: string) => void; onClose: () => void; onDone: () => void }) {
  const active = warehouses.filter(w => w.active !== false);
  const [from, setFrom] = useState(initialFrom || 'MAIN');
  const [to, setTo] = useState(active.find(w => w.id !== (initialFrom || 'MAIN'))?.id || '');
  const lotsQ = useLoad(() => crm.inventory.lots({ warehouseId: from }), [from]);
  const lots: LotView[] = (lotsQ.data?.lots || []).filter(l => l.status !== 'Hết hạn');
  const [lines, setLines] = useState<Array<{ lotId: string; qty: number }>>([{ lotId: '', qty: 0 }]);
  const [note, setNote] = useState('');
  const [transport, setTransport] = useState<NonNullable<InventoryVoucher['transport']>>({});
  const [saved, setSaved] = useState<InventoryVoucher | null>(null);
  const tp = (patch: Partial<NonNullable<InventoryVoucher['transport']>>) => setTransport(t => ({ ...t, ...patch }));
  const { busy, run } = useAction(notify);
  const set = (i: number, patch: Partial<{ lotId: string; qty: number }>) => setLines(ls => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const productsQ = useLoad(() => crm.products.list(), []);
  // Scan: +1 from the earliest-expiring lot of that product that still has room (FEFO).
  const onScan = (p: Product) => setLines(ls => {
    const lot = lots.filter(l => l.productId === p.id && l.qty > 0).find(l => (ls.find(x => x.lotId === l.id)?.qty || 0) < l.qty);
    if (!lot) { notify(`Kho nguồn không còn ${p.sku} để chuyển`); return ls; }
    const i = ls.findIndex(x => x.lotId === lot.id);
    if (i >= 0) return ls.map((x, j) => (j === i ? { ...x, qty: x.qty + 1 } : x));
    const empty = ls.findIndex(x => !x.lotId);
    return empty >= 0 ? ls.map((x, j) => (j === empty ? { lotId: lot.id, qty: 1 } : x)) : [...ls, { lotId: lot.id, qty: 1 }];
  });
  const save = async () => {
    const valid = lines.filter(l => l.lotId && l.qty > 0);
    if (!to || to === from) return notify('Chọn kho đích khác kho nguồn');
    if (!valid.length) return notify('Chọn lô và số lượng chuyển');
    const r = await run(() => crm.inventory.transfer({ toWarehouseId: to, note: note || undefined, transport, lines: valid }));
    if (r) { notify(`Đã lập phiếu chuyển kho ${r.voucher.code}`); setSaved(r.voucher); }
  };
  if (saved) return (
    <Modal open onClose={onDone} title={`Đã lập phiếu chuyển kho ${saved.code}`}
      footer={<><Button variant="secondary" onClick={onDone}>Đóng</Button><Button onClick={() => printTransfer(saved.id).catch(e => notify(e.message))}><Printer className="w-4 h-4" /> In phiếu cho tài xế</Button></>}>
      <div className="space-y-2 text-sm">
        <div className="flex items-center gap-2 font-semibold text-emerald-700"><CheckCircle2 className="w-5 h-5" /> {whName(warehouses, saved.warehouseId)} → {whName(warehouses, saved.toWarehouseId)}</div>
        <div>{saved.lines.length} lô · {saved.lines.reduce((s, l) => s + l.qty, 0).toLocaleString('vi-VN')} đơn vị{saved.transport?.driver ? ` · tài xế ${saved.transport.driver}` : ''}{saved.transport?.vehicle ? ` · xe ${saved.transport.vehicle}` : ''}</div>
        <p className="text-xs text-slate-500">In "Phiếu xuất kho kiêm vận chuyển nội bộ" đưa tài xế mang theo hàng; thủ kho bên nhận ghi số thực nhập và ký. Có thể in lại trong mục Phiếu nhập / xuất.</p>
      </div>
    </Modal>
  );
  return (
    <Modal open onClose={onClose} wide title="Chuyển kho"
      footer={<><Button variant="secondary" onClick={onClose}>Huỷ</Button><Button disabled={busy} onClick={save}><ArrowLeftRight className="w-4 h-4" /> Lưu phiếu chuyển</Button></>}>
      <div className="space-y-4">
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label="Từ kho"><Select value={from} onChange={e => { setFrom(e.target.value); setLines([{ lotId: '', qty: 0 }]); }}>{active.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</Select></Field>
          <Field label="Đến kho"><Select value={to} onChange={e => setTo(e.target.value)}><option value="">— Chọn —</option>{active.filter(w => w.id !== from).map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</Select></Field>
        </div>
        {lotsQ.loading && !lotsQ.data ? <Loading /> : lots.length === 0 ? <Empty text="Kho nguồn không còn lô nào bán được" /> : (
          <div className="space-y-2">
            <ScanInput products={productsQ.data?.products || []} notify={notify} onProduct={onScan} id="transfer-scan" />
            {lines.map((l, i) => {
              const lot = lots.find(x => x.id === l.lotId);
              return (
                <div key={i} className="grid grid-cols-[1fr_auto] sm:grid-cols-[1fr_140px_auto] gap-2 items-end border border-slate-200 rounded-xl p-3">
                  <Field label="Lô hàng" className="col-span-2 sm:col-span-1">
                    <Select value={l.lotId} onChange={e => set(i, { lotId: e.target.value, qty: lots.find(x => x.id === e.target.value)?.qty || 0 })}>
                      <option value="">— Chọn lô —</option>
                      {lots.map(x => <option key={x.id} value={x.id}>{x.sku} · lô {x.lotNo} · {x.expiryDate ? `HSD ${fmtDate(x.expiryDate)}` : 'không hạn'} · còn {x.qty}</option>)}
                    </Select>
                  </Field>
                  <Field label={lot ? `SL (tối đa ${lot.qty})` : 'Số lượng'}><Input type="number" inputMode="numeric" min={1} max={lot?.qty} value={l.qty || ''} onChange={e => set(i, { qty: Math.max(0, Math.min(lot?.qty ?? Infinity, Math.round(Number(e.target.value) || 0))) })} /></Field>
                  {lines.length > 1 ? <button onClick={() => setLines(ls => ls.filter((_, j) => j !== i))} className="p-2.5 text-slate-400 hover:text-rose-600 cursor-pointer" aria-label={`Xoá dòng ${i + 1}`}><Trash2 className="w-4 h-4" /></button> : <span />}
                </div>
              );
            })}
            <Button variant="ghost" onClick={() => setLines(ls => [...ls, { lotId: '', qty: 0 }])}><Plus className="w-4 h-4" /> Thêm lô</Button>
          </div>
        )}
        <div className="border border-slate-200 rounded-xl p-3 space-y-3">
          <div className="text-sm font-semibold text-slate-700">Thông tin giao nhận <span className="font-normal text-xs text-slate-500">(in lên phiếu cho tài xế — để trống thì phiếu chừa chỗ ghi tay)</span></div>
          <div className="grid sm:grid-cols-2 gap-3">
            <Field label="Người vận chuyển (tài xế)"><Input value={transport.driver || ''} onChange={e => tp({ driver: e.target.value })} /></Field>
            <Field label="SĐT tài xế"><Input inputMode="tel" value={transport.driverPhone || ''} onChange={e => tp({ driverPhone: e.target.value })} /></Field>
            <Field label="Phương tiện / biển số xe"><Input value={transport.vehicle || ''} onChange={e => tp({ vehicle: e.target.value })} placeholder="Xe tải 51C-123.45" /></Field>
            <Field label="Người nhận tại kho đến"><Input value={transport.receiver || ''} onChange={e => tp({ receiver: e.target.value })} /></Field>
            <Field label="Căn cứ lệnh điều động số" className="sm:col-span-2"><Input value={transport.order || ''} onChange={e => tp({ order: e.target.value })} placeholder="Không bắt buộc" /></Field>
          </div>
        </div>
        <Field label="Ghi chú"><Textarea rows={2} value={note} onChange={e => setNote(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}
