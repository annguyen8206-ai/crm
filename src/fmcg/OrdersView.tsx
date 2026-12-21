import React, { useMemo, useState } from 'react';
import { Plus, Search, Check, Truck, PackageCheck, XCircle, Undo2, Wallet, AlertTriangle, Pencil, Printer, FileText, Send, Paperclip } from 'lucide-react';
import { apiClient } from '../utils/apiClient';
import { ZaloSendModal } from './ZaloSend';
import { crm, type Order } from './api';
import {
  PageHeader, Card, Tabs, Input, Select, Button, Badge, TypeBadge, Loading, ErrorBox, Empty, Drawer, Modal, Field, Stat,
  MoneyInput, Table, MobileList, Th, Td, useLoad, useAction, vnd, shortVnd, fmtDate, fmtDateTime, ORDER_STATUS_TONE, PAYMENT_TONE,
  PAYMENT_METHODS, PRICE_TIER_LABELS, REFUND_METHOD_LABELS, type ViewProps,
} from './ui';
import { printOrder, type PrintKind } from './printOrder';
import { OrderFormModal } from './OrderForm';
import { ExportButton } from './ExportButton';

const STATUS_TABS = ['ALL', 'Chờ duyệt', 'Đã xác nhận', 'Đang giao', 'Đã giao', 'Đã huỷ', 'Trả hàng'] as const;
type StatusTab = typeof STATUS_TABS[number];

export function OrdersView({ notify, can, userName, refreshKey }: ViewProps) {
  const [picked, setSection] = useState<'orders' | 'receivables'>('orders');
  const seesDebt = can('canViewReceivables');
  const section = seesDebt ? picked : 'orders';
  return (
    <div className="space-y-4">
      <PageHeader
        title={seesDebt ? 'Đơn hàng & Công nợ' : 'Đơn hàng'}
        subtitle="Đơn bán sỉ B2B và bán lẻ B2C, duyệt đơn, giao hàng, thu tiền"
        actions={<>
          {seesDebt && <Tabs value={section} onChange={setSection} items={[{ id: 'orders', label: 'Đơn hàng' }, { id: 'receivables', label: 'Công nợ phải thu' }]} />}
          {can('canExportData') && <ExportButton can={can} defaultKind={section === 'orders' ? 'orders' : 'receivables'} notify={notify} />}
        </>}
      />
      {section === 'orders'
        ? <OrdersList notify={notify} can={can} userName={userName} refreshKey={refreshKey} />
        : <Receivables refreshKey={refreshKey} />}
    </div>
  );
}

function OrdersList({ notify, can, userName, refreshKey }: ViewProps) {
  const [tab, setTab] = useState<StatusTab>('ALL');
  const [type, setType] = useState('');
  const [search, setSearch] = useState('');
  const [payment, setPayment] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [selected, setSelected] = useState<Order | null>(null);
  const [zaloFor, setZaloFor] = useState<Order | null>(null);
  const { data, error, loading, reload } = useLoad(() => crm.orders.list(), [refreshKey]);
  const all = data?.orders || [];

  const rows = useMemo(() => {
    const q = search.toLowerCase().trim();
    return all.filter(o =>
      (tab === 'ALL' || o.status === tab) && (!type || o.customerType === type) && (!payment || o.paymentStatus === payment) &&
      (!q || o.code.toLowerCase().includes(q) || o.customerName.toLowerCase().includes(q) || o.customerPhone.replace(/\D/g, '').includes(q.replace(/\D/g, '') || '§')));
  }, [all, tab, type, search, payment]);
  const countOf = (s: StatusTab) => (s === 'ALL' ? all.length : all.filter(o => o.status === s).length);

  return (
    <>
      <div className="flex flex-col lg:flex-row gap-2 lg:items-center">
        <Tabs<StatusTab> value={tab} onChange={setTab} items={STATUS_TABS.map(s => ({
          id: s, label: <>{s === 'ALL' ? 'Tất cả' : s} <span className={s === 'Chờ duyệt' && countOf(s) ? 'text-amber-600' : 'text-slate-400'}>{countOf(s)}</span></>,
        }))} />
        {can('canManageOrders') && <Button className="lg:ml-auto" onClick={() => setCreateOpen(true)}><Plus className="w-4 h-4" /> Tạo đơn</Button>}
      </div>
      <div className="flex flex-col sm:flex-row gap-2">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <Input value={search} onChange={e => setSearch(e.target.value)} placeholder="Mã đơn, tên khách, SĐT…" className="pl-9" />
        </div>
        <Select value={type} onChange={e => setType(e.target.value)} className="sm:w-36"><option value="">B2B + B2C</option><option>B2B</option><option>B2C</option></Select>
        <Select value={payment} onChange={e => setPayment(e.target.value)} className="sm:w-48"><option value="">Mọi trạng thái TT</option><option>Chưa thanh toán</option><option>Thanh toán một phần</option><option>Đã thanh toán</option></Select>
      </div>

      {error ? <ErrorBox error={error} onRetry={reload} /> : loading && !data ? <Loading /> : (
        <Card>
          {rows.length === 0 ? <Empty text="Không có đơn hàng" /> : (<>
            <MobileList rows={rows.slice(0, 500)} keyOf={o => o.id} onSelect={o => setSelected(o)} render={o => (
              <div className="space-y-1.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5"><TypeBadge type={o.customerType} /><span className="font-semibold text-slate-900 truncate">{o.customerName}</span></div>
                    <div className="text-xs text-slate-400 mt-0.5">{o.code} · {fmtDateTime(o.createdAt)}</div>
                  </div>
                  <div className="font-bold tabular-nums shrink-0">{vnd(o.total)}</div>
                </div>
                <div className="flex flex-wrap gap-1"><Badge tone={ORDER_STATUS_TONE[o.status]}>{o.status}</Badge><Badge tone={PAYMENT_TONE[o.paymentStatus]}>{o.paymentStatus}</Badge></div>
              </div>
            )} />
            <Table desktopOnly>
              <thead className="border-b border-slate-100"><tr><Th>Mã đơn</Th><Th>Khách hàng</Th><Th>Kênh / NV</Th><Th className="text-right">Tổng tiền</Th><Th>Trạng thái</Th><Th>Thanh toán</Th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {rows.slice(0, 500).map(o => (
                  <tr key={o.id} onClick={() => setSelected(o)} className="hover:bg-slate-50 cursor-pointer">
                    <Td><div className="font-semibold text-slate-900 whitespace-nowrap">{o.code}</div><div className="text-xs text-slate-400 whitespace-nowrap">{fmtDateTime(o.createdAt)}</div></Td>
                    <Td><div className="flex items-center gap-1.5"><TypeBadge type={o.customerType} /><span className="truncate max-w-48">{o.customerName}</span></div></Td>
                    <Td className="text-xs"><div>{o.channel}</div><div className="text-slate-400">{o.salesRep}</div></Td>
                    <Td className="text-right tabular-nums font-semibold">{vnd(o.total)}</Td>
                    <Td><Badge tone={ORDER_STATUS_TONE[o.status]}>{o.status}</Badge></Td>
                    <Td><Badge tone={PAYMENT_TONE[o.paymentStatus]}>{o.paymentStatus}</Badge></Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </>)}
        </Card>
      )}

      <OrderFormModal open={createOpen} onClose={() => setCreateOpen(false)} notify={notify} userName={userName} onCreated={o => { void reload(); setZaloFor(o); }} />
      {/* Right after an order is created: offer to send it to the Zalo group / customer. */}
      {zaloFor && <ZaloSendModal order={zaloFor} onClose={() => setZaloFor(null)} notify={notify} can={can} />}
      {selected && (
        <OrderDrawer
          order={selected}
          onClose={() => setSelected(null)}
          onChanged={o => { setSelected(o); void reload(); }}
          notify={notify}
          can={can}
        />
      )}
    </>
  );
}

export function OrderDrawer({ order: o, onClose, onChanged, notify, can }: {
  order: Order; onClose: () => void; onChanged: (o: Order) => void; notify: (m: string) => void; can: (p: string) => boolean;
}) {
  const { busy, run } = useAction(notify);
  const [payOpen, setPayOpen] = useState(false);
  const [reasonFor, setReasonFor] = useState<'Đã huỷ' | 'Trả hàng' | null>(null);
  const [reason, setReason] = useState('');
  const [refundMethod, setRefundMethod] = useState('Tiền mặt');
  const [editOpen, setEditOpen] = useState(false);
  const [returnOpen, setReturnOpen] = useState(false);
  const [invoiceOpen, setInvoiceOpen] = useState(false);
  const [zaloOpen, setZaloOpen] = useState(false);
  const balance = o.total - o.paidAmount;
  const shortItems = o.items.filter(i => i.requestedQty && i.requestedQty > i.quantity);
  const live = o.status !== 'Đã huỷ' && o.status !== 'Trả hàng';
  const confirmed = o.status === 'Đã xác nhận' || o.status === 'Đang giao' || o.status === 'Đã giao';
  const print = (kind: PrintKind) => { printOrder(o.id, kind).catch(e => notify(e.message)); };

  const setStatus = async (status: Order['status'], why?: string, refund?: string) => {
    const r = await run(() => crm.orders.setStatus(o.id, status, why, refund), `Đơn ${o.code}: ${status}`);
    if (r) onChanged(r.order);
  };

  return (
    <Drawer open onClose={onClose} title={<span className="flex items-center gap-2">{o.code}<Badge tone={ORDER_STATUS_TONE[o.status]}>{o.status}</Badge></span>}>
      {o.status === 'Chờ duyệt' && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 text-sm text-amber-900 space-y-2">
          <div className="flex items-center gap-2 font-bold"><AlertTriangle className="w-4 h-4" />Đơn chờ duyệt</div>
          <ul className="list-disc pl-5">{(o.approvalReasons || []).map(r => <li key={r}>{r}</li>)}</ul>
          <div className="flex gap-2 pt-1">
            {can('canApproveOrders') && <Button disabled={busy} onClick={async () => { const r = await run(() => crm.orders.approve(o.id), `Đã duyệt đơn ${o.code}`); if (r) onChanged(r.order); }}><Check className="w-4 h-4" /> Duyệt đơn</Button>}
            {can('canManageOrders') && <Button variant="secondary" disabled={busy} onClick={() => setEditOpen(true)}><Pencil className="w-4 h-4" /> Sửa đơn</Button>}
            {can('canManageOrders') && <Button variant="danger" disabled={busy} onClick={() => setReasonFor('Đã huỷ')}><XCircle className="w-4 h-4" /> Huỷ</Button>}
          </div>
          {!can('canApproveOrders') && <div className="text-xs">Cần Quản lý kinh doanh hoặc Kế toán duyệt.</div>}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {o.status === 'Đã xác nhận' && can('canManageOrders') && <Button disabled={busy} onClick={() => setStatus('Đang giao')}><Truck className="w-4 h-4" /> Bắt đầu giao</Button>}
        {(o.status === 'Đã xác nhận' || o.status === 'Đang giao') && can('canManageOrders') && <Button disabled={busy} onClick={() => setStatus('Đã giao')}><PackageCheck className="w-4 h-4" /> Đã giao</Button>}
        {live && balance > 0 && o.status !== 'Chờ duyệt' && can('canManageOrders') && <Button variant="secondary" onClick={() => setPayOpen(true)}><Wallet className="w-4 h-4" /> Ghi nhận thanh toán</Button>}
        {o.status === 'Đã xác nhận' && can('canApproveOrders') && <Button variant="danger" onClick={() => setReasonFor('Đã huỷ')}><XCircle className="w-4 h-4" /> Huỷ đơn</Button>}
        {(o.status === 'Đang giao' || o.status === 'Đã giao') && can('canApproveOrders') && <Button variant="secondary" onClick={() => setReturnOpen(true)}><Undo2 className="w-4 h-4" /> Trả một phần</Button>}
        {(o.status === 'Đang giao' || o.status === 'Đã giao') && can('canApproveOrders') && <Button variant="danger" onClick={() => setReasonFor('Trả hàng')}><Undo2 className="w-4 h-4" /> Trả cả đơn</Button>}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="ghost" onClick={() => print('delivery')}><Printer className="w-4 h-4" /> In phiếu giao hàng</Button>
        <Button variant="ghost" onClick={() => print('invoice')}><Printer className="w-4 h-4" /> In hoá đơn bán hàng</Button>
        <Button variant="ghost" onClick={() => setZaloOpen(true)}><Send className="w-4 h-4" /> Gửi Zalo{o.zaloSends?.some(s => s.ok) ? ` (${o.zaloSends.filter(s => s.ok).length})` : ''}</Button>
        {confirmed && can('canApproveOrders') && (!o.einvoice || o.einvoice.mode === 'mock') && (
          <Button variant="ghost" onClick={() => setInvoiceOpen(true)}><FileText className="w-4 h-4" /> {o.einvoice ? 'Xuất lại HĐĐT' : 'Xuất hoá đơn điện tử'}</Button>
        )}
      </div>
      {o.einvoice && (
        <div className={`text-sm rounded-xl p-3 border ${o.einvoice.mode === 'live' ? 'bg-emerald-50 border-emerald-200 text-emerald-900' : 'bg-slate-50 border-slate-200 text-slate-700'}`}>
          <b>Hoá đơn điện tử{o.einvoice.mode === 'mock' ? ' (mô phỏng — chưa gửi cơ quan thuế)' : ''}:</b> ký hiệu {o.einvoice.series || '—'} số {o.einvoice.number}
          {o.einvoice.lookupCode ? ` · mã tra cứu ${o.einvoice.lookupCode}` : ''} · {fmtDateTime(o.einvoice.issuedAt)}
          {o.einvoice.lookupUrl && <> · <a href={o.einvoice.lookupUrl} target="_blank" rel="noreferrer" className="underline">Tra cứu</a></>}
        </div>
      )}

      <div className="grid grid-cols-3 gap-2">
        <Stat label="Tổng tiền" value={shortVnd(o.total)} />
        <Stat label="Đã thu" value={shortVnd(o.paidAmount)} tone={o.paidAmount >= o.total ? 'green' : undefined} />
        <Stat label="Còn nợ" value={shortVnd(balance)} tone={balance > 0 ? 'amber' : undefined} hint={o.dueDate && balance > 0 ? `Hạn ${fmtDate(o.dueDate)}` : undefined} />
      </div>

      <Card className="p-4 text-sm space-y-1.5">
        <div className="flex items-center gap-2"><TypeBadge type={o.customerType} /><b>{o.customerName}</b><span className="text-slate-400">{o.customerPhone}</span></div>
        {o.poNumber && <div className="text-slate-700">PO của khách: <b>{o.poNumber}</b>{o.poDate ? ` · ngày đặt ${fmtDate(o.poDate)}` : ''}</div>}
        {shortItems.length > 0 && (
          <div className="bg-amber-50 border border-amber-200 rounded-lg p-2 text-amber-900 text-xs">
            <b>Giao thiếu so với PO:</b> {shortItems.map(i => `${i.sku} thiếu ${i.requestedQty! - i.quantity} ${i.unit} (đặt ${i.requestedQty}, giao ${i.quantity})`).join('; ')}
          </div>
        )}
        <div className="text-slate-600">Giao đến: {o.deliveryAddress || '—'}{o.expectedDeliveryDate ? ` · dự kiến ${fmtDate(o.expectedDeliveryDate)}` : ''}</div>
        <div className="text-slate-600">Kênh: {o.channel} · NV: {o.salesRep || '—'} · {PRICE_TIER_LABELS[o.priceTier]}</div>
        <div className="text-slate-400 text-xs">Tạo {fmtDateTime(o.createdAt)} bởi {o.createdBy}{o.approvedBy ? ` · Duyệt bởi ${o.approvedBy}` : ''}{o.deliveredAt ? ` · Giao ${fmtDateTime(o.deliveredAt)}` : ''}</div>
        {o.cancelledReason && <div className="text-rose-600">Lý do: {o.cancelledReason}</div>}
        {o.editedBy && <div className="text-slate-400 text-xs">Sửa lần cuối {o.editedAt ? fmtDateTime(o.editedAt) : ''} bởi {o.editedBy}</div>}
        {!!o.refundedAmount && <div className="text-rose-600">Đã hoàn / chuyển cho khách {vnd(o.refundedAmount)}</div>}
        {o.pointsRedeemed ? <div className="text-amber-700">Khách dùng {o.pointsRedeemed} điểm (-{vnd(o.pointsDiscount || 0)})</div> : null}
        {o.pointsEarned ? <div className="text-emerald-700">Đã cộng {o.pointsEarned} điểm thưởng</div> : null}
        {!!o.lotAllocations?.length && (
          <div className="pt-1">
            <div className="text-xs font-bold text-slate-500 uppercase">Xuất kho theo lô</div>
            <ul className="text-xs text-slate-600 mt-1 space-y-0.5">
              {o.lotAllocations.map((a, i) => {
                const item = o.items.find(it => it.productId === a.productId);
                return <li key={i}>{item?.sku || a.productId} · lô <b className="font-mono">{a.lotNo}</b>{a.expiryDate ? ` · HSD ${fmtDate(a.expiryDate)}` : ''} · {a.qty} {item?.unit || ''}</li>;
              })}
            </ul>
          </div>
        )}
        {o.notes && <div className="bg-slate-50 rounded-lg p-2 text-slate-600 whitespace-pre-line">{o.notes}</div>}
        <OrderFiles orderId={o.id} />
      </Card>

      <Card title="Sản phẩm">
        <MobileList rows={o.items} keyOf={i => `${i.productId}-${i.isGift ? 'g' : 'p'}`} render={i => (
          <div className="flex items-start justify-between gap-3 text-sm">
            <div className="min-w-0">
              <div className={`font-semibold ${i.isGift ? 'text-emerald-800' : ''}`}>{i.isGift ? '🎁 ' : ''}{i.name}</div>
              <div className="text-xs text-slate-500 tabular-nums">{i.quantity} {i.unit} × {vnd(i.unitPrice)}{i.discountPercent && !i.isGift ? ` · CK ${i.discountPercent}%` : ''}</div>
            </div>
            <div className="font-semibold tabular-nums shrink-0">{vnd(i.lineTotal)}</div>
          </div>
        )} />
        <Table desktopOnly>
          <thead className="border-b border-slate-100"><tr><Th>Sản phẩm</Th><Th className="text-right">SL</Th><Th className="text-right">Đơn giá</Th><Th className="text-right">CK</Th><Th className="text-right">Thành tiền</Th></tr></thead>
          <tbody className="divide-y divide-slate-100">
            {o.items.map(i => (
              <tr key={`${i.productId}-${i.isGift ? 'g' : 'p'}`}>
                <Td><div className="font-semibold">{i.name}</div><div className="text-xs text-slate-400">{i.sku}</div></Td>
                <Td className="text-right tabular-nums">{i.quantity} {i.unit}</Td>
                <Td className="text-right tabular-nums">{vnd(i.unitPrice)}</Td>
                <Td className="text-right tabular-nums">{i.discountPercent ? `${i.discountPercent}%` : '—'}</Td>
                <Td className="text-right tabular-nums font-semibold">{vnd(i.lineTotal)}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
        <div className="px-4 py-3 text-sm grid grid-cols-2 gap-y-1 max-w-xs ml-auto">
          <span className="text-slate-500">Tạm tính</span><span className="text-right tabular-nums">{vnd(o.subtotal)}</span>
          {!!o.promotionDiscount && <><span className="text-emerald-700">KM {o.promotionCode}</span><span className="text-right tabular-nums text-emerald-700">-{vnd(o.promotionDiscount)}</span></>}
          {o.discountAmount - (o.promotionDiscount || 0) > 0 && <><span className="text-slate-500">Chiết khấu</span><span className="text-right tabular-nums">-{vnd(o.discountAmount - (o.promotionDiscount || 0))}</span></>}
          {o.promotionCode && !o.promotionDiscount && <><span className="text-emerald-700">KM {o.promotionCode}</span><span className="text-right text-emerald-700">Tặng hàng</span></>}
          {o.shippingFee > 0 && <><span className="text-slate-500">Phí giao</span><span className="text-right tabular-nums">{vnd(o.shippingFee)}</span></>}
          <span className="font-bold">Tổng</span><span className="text-right tabular-nums font-bold">{vnd(o.total)}</span>
        </div>
      </Card>

      {!!o.returns?.length && (
        <Card title="Trả hàng một phần">
          <ul className="divide-y divide-slate-100 px-4 pb-2">
            {o.returns.map(r => (
              <li key={r.id} className="py-2 text-sm">
                <div className="flex justify-between gap-2"><span className="font-semibold">{r.code} · {fmtDateTime(r.at)}<span className="text-slate-400 font-normal"> · {r.by}</span></span><span className="tabular-nums font-semibold text-rose-600">−{vnd(r.amount)}</span></div>
                <div className="text-xs text-slate-500">{r.lines.map(l => `${l.sku} × ${l.quantity}`).join(', ')} · {r.reason}{r.refundMethod ? ` · ${REFUND_METHOD_LABELS[r.refundMethod] || r.refundMethod}` : ''}</div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {o.payments.length > 0 && (
        <Card title="Lịch sử thanh toán">
          <ul className="divide-y divide-slate-100 px-4 pb-2">
            {o.payments.map(p => (
              <li key={p.id} className="py-2 flex justify-between text-sm gap-2">
                <span>{fmtDateTime(p.at)} · {p.method}{p.reference ? ` · ${p.reference}` : ''}<span className="text-slate-400"> · {p.by}</span></span>
                <span className={`tabular-nums font-semibold ${p.amount < 0 ? 'text-rose-600' : 'text-emerald-700'}`}>{p.amount < 0 ? '−' : '+'}{vnd(Math.abs(p.amount))}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <PaymentModal open={payOpen} onClose={() => setPayOpen(false)} order={o} notify={notify} onDone={onChanged} />
      <Modal open={!!reasonFor} onClose={() => setReasonFor(null)} title={reasonFor === 'Trả hàng' ? 'Ghi nhận trả hàng' : 'Huỷ đơn hàng'}
        footer={<><Button variant="secondary" onClick={() => setReasonFor(null)}>Đóng</Button><Button variant="danger" disabled={busy || !reason.trim()} onClick={async () => { await setStatus(reasonFor!, reason, o.paidAmount > 0 ? refundMethod : undefined); setReasonFor(null); setReason(''); }}>Xác nhận</Button></>}>
        <Field label="Lý do" required><Input autoFocus value={reason} onChange={e => setReason(e.target.value)} placeholder={reasonFor === 'Trả hàng' ? 'VD: Hàng lỗi, hết hạn, giao sai…' : 'VD: Khách huỷ, hết hàng…'} /></Field>
        {o.paidAmount > 0 && (
          <div className="mt-3 space-y-2">
            <div className="text-sm bg-amber-50 border border-amber-200 rounded-xl p-3 text-amber-900">Khách đã trả <b>{vnd(o.paidAmount)}</b> cho đơn này. Chọn cách xử lý số tiền:</div>
            <Field label="Xử lý tiền đã thu">
              <Select value={refundMethod} onChange={e => setRefundMethod(e.target.value)}>
                {Object.entries(REFUND_METHOD_LABELS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
              </Select>
            </Field>
          </div>
        )}
        <p className="text-xs text-slate-500 mt-2">Tồn kho sẽ được hoàn lại; điểm thưởng của đơn (nếu có) sẽ bị thu hồi, điểm khách đã dùng được trả lại.</p>
      </Modal>
      {editOpen && <OrderFormModal open onClose={() => setEditOpen(false)} editOrder={o} notify={notify} userName={o.createdBy || ''} onCreated={onChanged} />}
      {returnOpen && <ReturnModal order={o} notify={notify} onClose={() => setReturnOpen(false)} onDone={r => { setReturnOpen(false); onChanged(r); }} />}
      {invoiceOpen && <EInvoiceModal order={o} notify={notify} onClose={() => setInvoiceOpen(false)} onDone={r => { setInvoiceOpen(false); onChanged(r); }} />}
      {zaloOpen && <ZaloSendModal order={o} onClose={() => setZaloOpen(false)} notify={notify} can={can} onChanged={onChanged} />}
    </Drawer>
  );
}

/** Files attached to the order (the customer's PO PDF, signed delivery notes…). */
function OrderFiles({ orderId }: { orderId: string }) {
  const [files, setFiles] = useState<Array<{ id: string; filename: string }>>([]);
  React.useEffect(() => {
    let alive = true;
    apiClient.files.list('order', orderId).then(r => { if (alive) setFiles(r.files); }).catch(() => undefined);
    return () => { alive = false; };
  }, [orderId]);
  if (!files.length) return null;
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1 pt-1 text-xs">
      {files.map(f => (
        <a key={f.id} href={apiClient.files.downloadUrl(f.id)} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-blue-700 hover:underline">
          <Paperclip className="w-3.5 h-3.5" />{f.filename}
        </a>
      ))}
    </div>
  );
}

function PaymentModal({ open, onClose, order, notify, onDone }: { open: boolean; onClose: () => void; order: Order; notify: (m: string) => void; onDone: (o: Order) => void }) {
  const balance = order.total - order.paidAmount;
  const [amount, setAmount] = useState(balance);
  const [method, setMethod] = useState('Chuyển khoản');
  const [reference, setReference] = useState('');
  const { busy, run } = useAction(notify);
  React.useEffect(() => { if (open) { setAmount(balance); setReference(''); } }, [open, balance]);
  return (
    <Modal open={open} onClose={onClose} title={`Thu tiền đơn ${order.code}`}
      footer={<><Button variant="secondary" onClick={onClose}>Huỷ</Button><Button disabled={busy || amount <= 0 || amount > balance}
        onClick={async () => { const r = await run(() => crm.orders.pay(order.id, amount, method, reference || undefined), `Đã ghi nhận ${vnd(amount)}`); if (r) { onDone(r.order); onClose(); } }}>Ghi nhận</Button></>}>
      <div className="space-y-3">
        <p className="text-sm text-slate-600">Còn nợ: <b>{vnd(balance)}</b></p>
        <Field label="Số tiền"><MoneyInput value={amount} onChange={setAmount} /></Field>
        <Field label="Hình thức"><Select value={method} onChange={e => setMethod(e.target.value)}>{PAYMENT_METHODS.map(m => <option key={m}>{m}</option>)}</Select></Field>
        <Field label="Mã giao dịch / chứng từ"><Input value={reference} onChange={e => setReference(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

function Receivables({ refreshKey }: { refreshKey: number }) {
  const [view, setView] = useState<'customer' | 'order'>('customer');
  const { data, error, loading, reload } = useLoad(() => crm.receivables(), [refreshKey]);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (loading && !data) return <Loading />;
  if (!data) return null;
  const buckets = ['Trong hạn', '1-30 ngày', '31-60 ngày', '61-90 ngày', '>90 ngày'];
  const byBucket = Object.fromEntries(buckets.map(b => [b, data.rows.filter(r => r.bucket === b).reduce((s, r) => s + r.balance, 0)]));
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Stat label="Tổng phải thu" value={shortVnd(data.total)} hint={`${data.rows.length} đơn chưa tất toán`} />
        <Stat label="Quá hạn" value={shortVnd(data.overdue)} tone={data.overdue ? 'red' : undefined} hint={data.total ? `${Math.round((data.overdue / data.total) * 100)}% tổng nợ` : undefined} />
        <Stat label="Quá hạn > 60 ngày" value={shortVnd(byBucket['61-90 ngày'] + byBucket['>90 ngày'])} tone={byBucket['>90 ngày'] ? 'red' : undefined} />
        <Stat label="Khách vượt hạn mức" value={data.byCustomer.filter(c => c.creditLimit > 0 && c.balance > c.creditLimit).length} tone="amber" />
      </div>
      <Card>
        <div className="flex h-3 rounded-full overflow-hidden m-4">
          {buckets.map((b, i) => (
            <div key={b} title={`${b}: ${vnd(byBucket[b])}`} style={{ width: `${data.total ? (byBucket[b] / data.total) * 100 : 0}%` }}
              className={['bg-emerald-500', 'bg-amber-400', 'bg-orange-500', 'bg-rose-500', 'bg-rose-700'][i]} />
          ))}
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 px-4 pb-3 text-xs text-slate-600">
          {buckets.map((b, i) => <span key={b} className="flex items-center gap-1.5"><span className={`w-2.5 h-2.5 rounded-sm ${['bg-emerald-500', 'bg-amber-400', 'bg-orange-500', 'bg-rose-500', 'bg-rose-700'][i]}`} />{b}: <b className="tabular-nums">{shortVnd(byBucket[b])}</b></span>)}
        </div>
      </Card>
      <Tabs value={view} onChange={setView} items={[{ id: 'customer', label: 'Theo khách hàng' }, { id: 'order', label: 'Theo đơn hàng' }]} />
      <Card>
        {data.rows.length === 0 ? <Empty text="Không có công nợ" /> : view === 'customer' ? (
          <Table>
            <thead className="border-b border-slate-100"><tr><Th>Khách hàng</Th><Th className="text-right">Dư nợ</Th><Th className="text-right">Quá hạn</Th><Th className="text-right">Hạn mức</Th><Th>Quá hạn lâu nhất</Th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {data.byCustomer.map(c => (
                <tr key={c.customerId}>
                  <Td className="font-semibold">{c.customerName}</Td>
                  <Td className="text-right tabular-nums">{vnd(c.balance)}</Td>
                  <Td className={`text-right tabular-nums ${c.overdue ? 'text-rose-600 font-semibold' : 'text-slate-400'}`}>{vnd(c.overdue)}</Td>
                  <Td className={`text-right tabular-nums ${c.creditLimit && c.balance > c.creditLimit ? 'text-rose-600 font-semibold' : ''}`}>{c.creditLimit ? vnd(c.creditLimit) : '—'}</Td>
                  <Td>{c.maxDaysOverdue > 0 ? <Badge tone={c.maxDaysOverdue > 60 ? 'red' : 'amber'}>{c.maxDaysOverdue} ngày</Badge> : <Badge tone="green">Trong hạn</Badge>}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        ) : (
          <Table>
            <thead className="border-b border-slate-100"><tr><Th>Đơn</Th><Th>Khách hàng</Th><Th>NV</Th><Th>Hạn TT</Th><Th className="text-right">Còn nợ</Th><Th>Tuổi nợ</Th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {data.rows.map(r => (
                <tr key={r.orderId}>
                  <Td className="font-semibold">{r.orderCode}</Td>
                  <Td>{r.customerName}</Td>
                  <Td className="text-xs">{r.salesRep || '—'}</Td>
                  <Td className="text-xs">{fmtDate(r.dueDate)}</Td>
                  <Td className="text-right tabular-nums font-semibold">{vnd(r.balance)}</Td>
                  <Td><Badge tone={r.daysOverdue > 60 ? 'red' : r.daysOverdue > 0 ? 'amber' : 'green'}>{r.bucket}</Badge></Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </div>
  );
}

/** Partial return: pick quantities per line, reason, and where any excess payment goes. */
function ReturnModal({ order: o, notify, onClose, onDone }: { order: Order; notify: (m: string) => void; onClose: () => void; onDone: (o: Order) => void }) {
  const { busy, run } = useAction(notify);
  const lines = o.items.filter(i => i.quantity > 0);
  const [qty, setQty] = useState<Record<string, number>>({});
  const [reason, setReason] = useState('');
  const [refundMethod, setRefundMethod] = useState('Tiền mặt');
  const keyOf = (i: Order['items'][number]) => `${i.productId}|${i.isGift ? 'g' : 'p'}`;
  const ratio = o.subtotal > 0 ? (o.subtotal - o.discountAmount) / o.subtotal : 0;
  const value = lines.reduce((s, i) => s + (i.quantity ? (i.lineTotal / i.quantity) * (qty[keyOf(i)] || 0) * ratio : 0), 0);
  const all = lines.every(i => (qty[keyOf(i)] || 0) >= i.quantity);
  const newTotal = all ? 0 : o.total - Math.round(value);
  const excess = Math.max(0, o.paidAmount - newTotal);
  const save = async () => {
    const picked = lines.filter(i => (qty[keyOf(i)] || 0) > 0).map(i => ({ productId: i.productId, quantity: qty[keyOf(i)], isGift: i.isGift }));
    if (!picked.length) return notify('Nhập số lượng trả cho ít nhất 1 sản phẩm');
    const r = await run(() => crm.orders.returnItems(o.id, { lines: picked, reason, refundMethod }), undefined);
    if (r) { notify(`Đã ghi nhận trả hàng ${r.code}: ${vnd(r.returned)}`); onDone(r.order); }
  };
  return (
    <Modal open onClose={onClose} wide title={`Trả hàng một phần · ${o.code}`}
      footer={<><Button variant="secondary" onClick={onClose}>Đóng</Button><Button variant="danger" disabled={busy || !reason.trim() || value <= 0 && !lines.some(i => i.isGift && qty[keyOf(i)])} onClick={save}>Ghi nhận trả hàng</Button></>}>
      <div className="space-y-3 text-sm">
        <ul className="divide-y divide-slate-100 border border-slate-200 rounded-xl">
          {lines.map(i => (
            <li key={keyOf(i)} className="p-3 grid grid-cols-[1fr_110px] gap-3 items-center">
              <div><div className="font-semibold">{i.isGift ? '🎁 ' : ''}{i.name}</div><div className="text-xs text-slate-500">{i.sku} · đã mua {i.quantity} {i.unit}{i.returnedQty ? ` · đã trả ${i.returnedQty}` : ''} · {vnd(i.quantity ? i.lineTotal / i.quantity : 0)}/{i.unit}</div></div>
              <label className="text-[11px] font-semibold text-slate-500">SL trả
                <Input type="number" inputMode="numeric" min={0} max={i.quantity} value={qty[keyOf(i)] || ''} onChange={e => setQty(s => ({ ...s, [keyOf(i)]: Math.max(0, Math.min(i.quantity, Math.round(Number(e.target.value) || 0))) }))} className="mt-1 text-center" />
              </label>
            </li>
          ))}
        </ul>
        <Field label="Lý do" required><Input value={reason} onChange={e => setReason(e.target.value)} placeholder="VD: Vỡ chai, hết hạn, giao nhầm…" /></Field>
        <div className="bg-slate-50 rounded-xl p-3 grid grid-cols-2 gap-y-1 max-w-sm ml-auto">
          <span className="text-slate-500">Giá trị trả (sau CK)</span><span className="text-right tabular-nums">{vnd(all ? o.total : value)}</span>
          <span className="text-slate-500">Tổng đơn sau trả</span><span className="text-right tabular-nums font-semibold">{vnd(newTotal)}</span>
          {excess > 0 && <><span className="text-rose-600">Tiền phải trả lại khách</span><span className="text-right tabular-nums text-rose-600 font-semibold">{vnd(excess)}</span></>}
        </div>
        {excess > 0 && (
          <Field label="Xử lý tiền thừa">
            <Select value={refundMethod} onChange={e => setRefundMethod(e.target.value)}>
              {Object.entries(REFUND_METHOD_LABELS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </Select>
          </Field>
        )}
        <p className="text-xs text-slate-500">Hàng trả được nhập lại vào đúng lô đã xuất. Phí giao hàng không hoàn (trừ khi trả cả đơn). Điểm thưởng được tính lại theo tổng mới.</p>
      </div>
    </Modal>
  );
}

/** Issue the e-invoice; buyer details can be corrected first (company name / tax code). */
function EInvoiceModal({ order: o, notify, onClose, onDone }: { order: Order; notify: (m: string) => void; onClose: () => void; onDone: (o: Order) => void }) {
  const { busy, run } = useAction(notify);
  const [buyerName, setBuyerName] = useState('');
  const [taxCode, setTaxCode] = useState('');
  const [address, setAddress] = useState('');
  const [email, setEmail] = useState('');
  const save = async () => {
    const r = await run(() => crm.orders.einvoice(o.id, { buyerName: buyerName || undefined, taxCode: taxCode || undefined, address: address || undefined, email: email || undefined }));
    if (r) { notify(r.order.einvoice?.mode === 'live' ? `Đã phát hành hoá đơn số ${r.order.einvoice.number}` : 'Đã tạo hoá đơn mô phỏng (chưa cấu hình nhà cung cấp HĐĐT)'); onDone(r.order); }
  };
  return (
    <Modal open onClose={onClose} title={`Xuất hoá đơn điện tử · ${o.code}`}
      footer={<><Button variant="secondary" onClick={onClose}>Đóng</Button><Button disabled={busy} onClick={save}><FileText className="w-4 h-4" /> Phát hành</Button></>}>
      <div className="space-y-3">
        <p className="text-xs text-slate-500">Để trống để dùng thông tin trong hồ sơ khách hàng. Tổng hoá đơn: <b>{vnd(o.total)}</b>. Hoá đơn đã phát hành thật không sửa được tại đây — cần lập hoá đơn điều chỉnh trên hệ thống HĐĐT.</p>
        <Field label="Tên đơn vị mua hàng"><Input value={buyerName} onChange={e => setBuyerName(e.target.value)} placeholder={o.customerName} /></Field>
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label="Mã số thuế"><Input value={taxCode} onChange={e => setTaxCode(e.target.value)} inputMode="numeric" /></Field>
          <Field label="Email nhận hoá đơn"><Input type="email" value={email} onChange={e => setEmail(e.target.value)} /></Field>
        </div>
        <Field label="Địa chỉ"><Input value={address} onChange={e => setAddress(e.target.value)} placeholder={o.deliveryAddress} /></Field>
      </div>
    </Modal>
  );
}
