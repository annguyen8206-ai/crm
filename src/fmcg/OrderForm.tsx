import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Trash2, AlertTriangle, Search, FileUp, CheckCircle2, PackageX } from 'lucide-react';
import { crm, type Customer, type Product, type Order, type PromotionOffer, type Warehouse, type PoDraft, type StockCheck } from './api';
import { apiClient } from '../utils/apiClient';
import { ScanInput } from './ScanInput';
import {
  Modal, Field, Input, Select, Textarea, MoneyInput, Button, Badge, TypeBadge,
  vnd, PRICE_TIER_LABELS, ORDER_CHANNELS, PAYMENT_METHODS, useAction,
} from './ui';

/** requestedQty = quantity on the customer's PO; poRaw = how the PO named the product (remembered for next time). */
interface Line { productId: string; quantity: number; discountPercent: number; requestedQty?: number; poRaw?: string }
interface UnmatchedLine { raw: string; quantity: number; code?: string }

const DISCOUNT_LIMIT = 10; // mirrors DISCOUNT_APPROVAL_PERCENT default on the server
const POINT_VALUE = 100;   // mirrors LOYALTY_POINT_VALUE default on the server (đ per point)

export function OrderFormModal({
  open, onClose, onCreated, notify, initialCustomerId, visitId, userName, editOrder,
}: {
  open: boolean; onClose: () => void; onCreated: (o: Order) => void; notify: (m: string) => void;
  initialCustomerId?: string; visitId?: string; userName: string;
  /** Edit this pending order instead of creating a new one. */
  editOrder?: Order;
}) {
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [warehouseId, setWarehouseId] = useState('');
  const [redeemPoints, setRedeemPoints] = useState(0);
  const [customerId, setCustomerId] = useState(initialCustomerId || '');
  const [customerQuery, setCustomerQuery] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [discountAmount, setDiscountAmount] = useState(0);
  const [shippingFee, setShippingFee] = useState(0);
  const [channel, setChannel] = useState('');
  const [notes, setNotes] = useState('');
  const [expectedDeliveryDate, setExpectedDeliveryDate] = useState('');
  const [payNow, setPayNow] = useState(0);
  const [payMethod, setPayMethod] = useState('Tiền mặt');
  const [offers, setOffers] = useState<PromotionOffer[]>([]);
  // '' = none chosen yet (auto-pick the best), 'NONE' = rep explicitly declined.
  const [promoChoice, setPromoChoice] = useState('');
  // Customer PO (đơn đặt hàng của khách)
  const [poNumber, setPoNumber] = useState('');
  const [poDate, setPoDate] = useState('');
  const [poFile, setPoFile] = useState<File | null>(null);
  const [poDraft, setPoDraft] = useState<PoDraft | null>(null);
  const [unmatched, setUnmatched] = useState<UnmatchedLine[]>([]);
  const [importing, setImporting] = useState(false);
  const [allowDupPo, setAllowDupPo] = useState(false);
  const [stock, setStock] = useState<StockCheck | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const { busy, run } = useAction(notify);

  useEffect(() => {
    if (!open) return;
    const e = editOrder;
    setPoNumber(e?.poNumber || ''); setPoDate(e?.poDate || ''); setPoFile(null); setPoDraft(null); setUnmatched([]); setAllowDupPo(false); setStock(null);
    setCustomerId(e?.customerId || initialCustomerId || '');
    setLines(e ? e.items.filter(i => !i.isGift).map(i => ({ productId: i.productId, quantity: i.quantity, discountPercent: i.discountPercent, requestedQty: i.requestedQty })) : []);
    setDiscountAmount(e ? Math.max(0, e.discountAmount - (e.promotionDiscount || 0) - (e.pointsDiscount || 0)) : 0);
    setShippingFee(e?.shippingFee || 0); setNotes(e?.notes || ''); setPayNow(0); setCustomerQuery('');
    setExpectedDeliveryDate(e?.expectedDeliveryDate || '');
    setOffers([]); setPromoChoice(e ? e.promotionCode || 'NONE' : '');
    setRedeemPoints(e?.pointsRedeemed || 0); setWarehouseId(e?.warehouseId || '');
    Promise.all([crm.customers.list({ status: 'Đang hoạt động' }), crm.products.list({ status: 'Đang bán' }), crm.inventory.warehouses().catch(() => ({ warehouses: [] as Warehouse[] }))])
      .then(([c, p, w]) => { setCustomers(c.customers); setProducts(p.products); setWarehouses(w.warehouses.filter(x => x.active !== false)); })
      .catch(err => notify(err.message));
  }, [open, initialCustomerId, notify, editOrder?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const customer = customers.find(c => c.id === customerId);
  useEffect(() => {
    if (!customer) return;
    if (editOrder) setChannel(String(editOrder.channel));
    else setChannel(customer.type === 'B2B' ? 'Sales thị trường' : 'Zalo');
  }, [customer?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // Points held by the order being edited are available again while editing it.
  const pointsAvailable = (customer?.loyaltyPoints || 0) + (editOrder?.pointsRedeemed || 0);
  const creditAvailable = customer?.creditBalance || 0;

  const priceOf = (p: Product) => (customer && p.prices[customer.priceTier]) || p.prices.LE || 0;
  const priced = lines.map(l => {
    const p = products.find(x => x.id === l.productId);
    const unitPrice = p ? priceOf(p) : 0;
    return { ...l, product: p, unitPrice, lineTotal: Math.round(l.quantity * unitPrice * (1 - l.discountPercent / 100)) };
  });
  const subtotal = priced.reduce((s, l) => s + l.lineTotal, 0);

  // Re-evaluate promotions whenever the customer or basket changes (debounced).
  const basketKey = JSON.stringify(lines);
  useEffect(() => {
    if (!customer || !lines.length) { setOffers([]); return; }
    const t = setTimeout(() => {
      crm.promotions.evaluate(customer.id, lines).then(r => setOffers(r.applicable)).catch(() => setOffers([]));
    }, 350);
    return () => clearTimeout(t);
  }, [customer?.id, basketKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const promo = promoChoice === 'NONE' ? undefined
    : offers.find(o => o.code === promoChoice) || (promoChoice === '' ? offers[0] : undefined);
  const promoDiscount = promo?.discount || 0;
  // Points as money off: capped by balance and by what is left after other discounts.
  const pointsUsable = Math.min(redeemPoints, pointsAvailable, Math.floor(Math.max(0, subtotal - discountAmount - promoDiscount) / POINT_VALUE));
  const pointsDiscount = pointsUsable * POINT_VALUE;

  const total = Math.max(0, subtotal - Math.min(discountAmount + promoDiscount + pointsDiscount, subtotal)) + shippingFee;
  const paidBefore = editOrder?.paidAmount || 0;
  const unpaid = Math.max(0, total - payNow - paidBefore);

  const warnings: string[] = [];
  if (customer?.type === 'B2B' && (customer.creditLimit || 0) > 0 && unpaid > 0 && customer.outstandingDebt + unpaid > (customer.creditLimit || 0)) {
    warnings.push(`Vượt hạn mức công nợ (${vnd(customer.outstandingDebt + unpaid)} / ${vnd(customer.creditLimit)})`);
  }
  if (priced.some(l => l.discountPercent > DISCOUNT_LIMIT) || (subtotal > 0 && (discountAmount / subtotal) * 100 > DISCOUNT_LIMIT)) {
    warnings.push(`Chiết khấu trên ${DISCOUNT_LIMIT}%`);
  }

  const filteredCustomers = useMemo(() => {
    const q = customerQuery.toLowerCase().trim();
    const list = q ? customers.filter(c => c.name.toLowerCase().includes(q) || c.phone.replace(/\D/g, '').includes(q.replace(/\D/g, '') || '§') || c.code.toLowerCase().includes(q)) : customers;
    return list.slice(0, 8);
  }, [customers, customerQuery]);

  const addProduct = (productId: string) => {
    if (!productId) return;
    setLines(prev => prev.some(l => l.productId === productId)
      ? prev.map(l => (l.productId === productId ? { ...l, quantity: l.quantity + 1 } : l))
      : [...prev, { productId, quantity: 1, discountPercent: 0 }]);
  };

  /** Add a PO line (merging with a line of the same product). */
  const addPoLine = (prev: Line[], productId: string, qty: number, raw?: string): Line[] => {
    const i = prev.findIndex(l => l.productId === productId);
    if (i < 0) return [...prev, { productId, quantity: qty, requestedQty: qty, discountPercent: 0, poRaw: raw }];
    return prev.map((l, j) => (j === i ? { ...l, quantity: l.quantity + qty, requestedQty: (l.requestedQty || l.quantity) + qty } : l));
  };

  const importPo = async (file: File) => {
    if (file.type && file.type !== 'application/pdf') return notify('Chọn tệp PDF đơn đặt hàng (PO)');
    setImporting(true);
    try {
      const { draft } = await crm.orders.parsePo(file);
      setPoFile(file);
      setPoDraft(draft);
      setPoNumber(draft.poNumber || '');
      setPoDate(draft.poDate || '');
      if (draft.expectedDeliveryDate) setExpectedDeliveryDate(draft.expectedDeliveryDate);
      // The PO's delivery address / receiving warehouse goes into the order note (editable).
      if (draft.deliveryAddress) setNotes(n => (n.includes(draft.deliveryAddress!) ? n : [n, `Giao tới (theo PO): ${draft.deliveryAddress}`].filter(Boolean).join('\n')));
      if (!initialCustomerId && draft.customer.matchedId) setCustomerId(draft.customer.matchedId);
      let next: Line[] = [];
      for (const l of draft.lines) if (l.productId) next = addPoLine(next, l.productId, l.quantity, l.name);
      setLines(next);
      setUnmatched(draft.lines.filter(l => !l.productId).map(l => ({ raw: l.name, quantity: l.quantity, code: l.code })));
      setAllowDupPo(false);
      const matched = draft.lines.filter(l => l.productId).length;
      notify(`Đã đọc PO${draft.poNumber ? ` ${draft.poNumber}` : ''}${draft.source === 'ai' ? ' (AI)' : ''}: ${matched}/${draft.lines.length} dòng khớp sản phẩm — kiểm tra lại trước khi tạo đơn`);
    } catch (e: any) {
      notify(e.message);
    } finally {
      setImporting(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  // Stock check against what the PO asked for (debounced) — shows whether the PO can ship in full.
  const stockKey = JSON.stringify(lines.map(l => [l.productId, Math.max(l.requestedQty || 0, l.quantity)]));
  useEffect(() => {
    if (!open || !customer || !lines.length) { setStock(null); return; }
    const t = setTimeout(() => {
      crm.orders.stockCheck({
        customerId: customer.id, warehouseId: warehouseId || undefined,
        items: lines.map(l => ({ productId: l.productId, quantity: Math.max(l.requestedQty || 0, l.quantity) })),
      }).then(setStock).catch(() => setStock(null));
    }, 400);
    return () => clearTimeout(t);
  }, [open, customer?.id, warehouseId, stockKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const stockOf = (productId: string) => stock?.lines.find(s => s.productId === productId);

  /** Short PO → deliver what is in stock now; the rest stays recorded as "thiếu so với PO". */
  const shipAvailable = () => {
    if (!stock) return;
    const gone: string[] = [];
    const next = lines.flatMap(l => {
      const s = stockOf(l.productId);
      const want = Math.max(l.requestedQty || 0, l.quantity);
      if (!s || s.available >= want) return [l];
      if (s.available <= 0) { gone.push(`${s.sku || ''} ${s.name || ''} (PO ${want})`.trim()); return []; }
      return [{ ...l, quantity: s.available, requestedQty: want }];
    });
    setLines(next);
    if (gone.length) setNotes(n => [n, `Hết hàng, chưa giao: ${gone.join('; ')}`].filter(Boolean).join('\n'));
    notify('Đã chỉnh số lượng giao theo tồn kho hiện có');
  };
  /** "tồn 12" (green) / "tồn 3 · thiếu 5" (red), plus the PO quantity when it differs. */
  const lineStock = (l: Line) => {
    const s = stockOf(l.productId);
    const p = products.find(x => x.id === l.productId);
    const po = l.requestedQty && l.requestedQty !== l.quantity ? <span className="text-blue-700 font-semibold"> · PO {l.requestedQty}</span> : null;
    if (!s) return <>{typeof p?.stock === 'number' ? `tồn ${p.stock}` : ''}{po}</>;
    const ok = s.available >= l.quantity;
    return <><span className={ok ? 'text-emerald-700' : 'text-rose-600 font-semibold'}>{ok ? `tồn ${s.available}` : `tồn ${s.available} · thiếu ${l.quantity - s.available}`}</span>{po}</>;
  };
  const restorePoQty = () => setLines(ls => ls.map(l => (l.requestedQty ? { ...l, quantity: l.requestedQty } : l)));

  const submit = async () => {
    if (!customer) return notify('Chọn khách hàng');
    if (!lines.length) return notify('Thêm ít nhất 1 sản phẩm');
    if (unmatched.length) return notify(`Còn ${unmatched.length} dòng PO chưa chọn sản phẩm — chọn hoặc bấm "Bỏ qua"`);
    const input = {
      items: lines.map(l => ({ productId: l.productId, quantity: l.quantity, discountPercent: l.discountPercent, requestedQty: l.requestedQty })),
      discountAmount, shippingFee, channel, notes: notes || undefined,
      expectedDeliveryDate: expectedDeliveryDate || undefined,
      promotionCode: promo?.code,
      redeemPoints: pointsUsable || undefined,
      warehouseId: warehouseId || undefined,
      poNumber: poNumber.trim() || undefined,
      poDate: poDate || undefined,
    };
    if (editOrder) {
      const r = await run(() => crm.orders.update(editOrder.id, input));
      if (r) {
        notify(r.needsApproval ? `Đã sửa đơn ${r.order.code} — vẫn chờ duyệt` : `Đã sửa đơn ${r.order.code} — đơn đã được xác nhận`);
        onCreated(r.order);
        onClose();
      }
      return;
    }
    // Re-clamp: the total may have dropped after "pay now" was typed.
    const payAmount = Math.min(payNow, total, payMethod === 'Số dư khách hàng' ? creditAvailable : Infinity);
    const r = await run(() => crm.orders.create({
      ...input, customerId: customer.id, visitId,
      payment: payAmount > 0 ? { amount: payAmount, method: payMethod } : undefined,
      allowDuplicatePo: allowDupPo || undefined,
      poAliases: lines.filter(l => l.poRaw).map(l => ({ raw: l.poRaw!, productId: l.productId })),
      // The PO's layout → the customer chosen here, so this format is recognised next time.
      poFingerprint: poDraft?.fingerprint,
    }));
    if (r) {
      // Keep the customer's PO file with the order.
      if (poFile) apiClient.files.upload('order', r.order.id, poFile).catch(e => notify(`Đơn đã tạo nhưng chưa lưu được file PO: ${e.message}`));
      notify(r.needsApproval ? `Đã tạo đơn ${r.order.code} — đang chờ quản lý duyệt` : `Đã tạo đơn ${r.order.code}`);
      onCreated(r.order);
      onClose();
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title={editOrder ? `Sửa đơn ${editOrder.code}` : 'Tạo đơn hàng'}
      footer={
        <>
          <div className="mr-auto text-sm self-center">Tổng: <b className="text-lg tabular-nums">{vnd(total)}</b></div>
          <Button variant="secondary" onClick={onClose}>Huỷ</Button>
          <Button onClick={submit} disabled={busy || !customer || !lines.length}>{editOrder ? 'Lưu thay đổi' : warnings.length ? 'Gửi duyệt' : 'Tạo đơn'}</Button>
        </>
      }
    >
      <div className="space-y-4">
        {!editOrder && (
          <div className="flex flex-wrap items-center gap-2 bg-blue-50 border border-blue-200 rounded-xl px-3 py-2.5">
            <FileUp className="w-4 h-4 text-blue-700 shrink-0" />
            <span className="text-sm text-blue-900"><b>Nhập từ PO (PDF)</b> <span className="text-blue-800/80">— tự lấy khách hàng, số PO, ngày đặt, sản phẩm & số lượng; sửa lại được trước khi tạo đơn</span></span>
            <input ref={fileRef} type="file" accept="application/pdf,.pdf" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) void importPo(f); }} />
            <Button variant="secondary" className="ml-auto" disabled={importing} onClick={() => fileRef.current?.click()}>{importing ? 'Đang đọc PO…' : poFile ? 'Chọn PO khác' : 'Chọn file PO'}</Button>
            {poFile && <div className="w-full text-xs text-slate-600">📎 {poFile.name}{poDraft ? ` · đọc bằng ${poDraft.source === 'ai' ? 'AI' : 'lớp chữ PDF'}` : ''} · file sẽ được lưu kèm đơn</div>}
            {!!poDraft?.warnings.length && <ul className="w-full text-xs text-amber-800 list-disc pl-5">{poDraft.warnings.map(w => <li key={w}>{w}</li>)}</ul>}
            {poDraft?.duplicateOf && (
              <label className="w-full text-xs text-slate-700 flex items-center gap-1.5">
                <input type="checkbox" checked={allowDupPo} onChange={e => setAllowDupPo(e.target.checked)} />
                Vẫn tạo đơn mới cho PO này (ví dụ giao bổ sung phần còn thiếu của đơn {poDraft.duplicateOf.code})
              </label>
            )}
          </div>
        )}
        {!customer ? (
          <Field label="Khách hàng" required>
            {poDraft && poDraft.customer.candidates.length > 0 && (
              <div className="mb-2 text-xs text-slate-600">
                Gợi ý theo PO{poDraft.customer.raw ? <> (“{poDraft.customer.raw}”)</> : ''}:
                <div className="flex flex-wrap gap-1.5 mt-1">
                  {poDraft.customer.candidates.map(c => <button key={c.id} onClick={() => setCustomerId(c.id)} className="px-2 py-1 rounded-lg border border-blue-200 bg-white text-blue-700 font-semibold hover:bg-blue-50 cursor-pointer">{c.name} · {c.code}</button>)}
                </div>
              </div>
            )}
            {poDraft && !poDraft.customer.candidates.length && poDraft.customer.raw && <div className="mb-2 text-xs text-amber-800">PO ghi khách “{poDraft.customer.raw}” — chưa có trong danh sách, tìm hoặc tạo khách mới.</div>}
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <Input autoFocus placeholder="Tìm theo tên, SĐT, mã khách hàng…" value={customerQuery} onChange={e => setCustomerQuery(e.target.value)} className="pl-9" />
            </div>
            <ul className="mt-2 border border-slate-200 rounded-xl divide-y divide-slate-100 max-h-64 overflow-y-auto">
              {filteredCustomers.map(c => (
                <li key={c.id}>
                  <button onClick={() => setCustomerId(c.id)} className="w-full text-left px-3 py-2 hover:bg-slate-50 flex items-center gap-2 cursor-pointer">
                    <TypeBadge type={c.type} />
                    <span className="text-sm font-semibold truncate">{c.name}</span>
                    <span className="text-xs text-slate-400 ml-auto shrink-0">{c.phone}</span>
                  </button>
                </li>
              ))}
              {filteredCustomers.length === 0 && <li className="px-3 py-3 text-sm text-slate-400">Không tìm thấy khách hàng</li>}
            </ul>
          </Field>
        ) : (
          <div className="flex flex-wrap items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5">
            <TypeBadge type={customer.type} />
            <span className="font-bold text-sm">{customer.name}</span>
            <span className="text-xs text-slate-500">{customer.phone}</span>
            <Badge tone="blue">{PRICE_TIER_LABELS[customer.priceTier]}</Badge>
            {customer.type === 'B2B' && (
              <span className="text-xs text-slate-500">Công nợ {vnd(customer.outstandingDebt)}{customer.creditLimit ? ` / hạn mức ${vnd(customer.creditLimit)}` : ''}</span>
            )}
            {creditAvailable > 0 && <Badge tone="green">Số dư trả trước {vnd(creditAvailable)}</Badge>}
            {customer.type === 'B2C' && pointsAvailable > 0 && <Badge tone="amber">{pointsAvailable.toLocaleString('vi-VN')} điểm</Badge>}
            {!initialCustomerId && !editOrder && <button onClick={() => setCustomerId('')} className="ml-auto text-xs font-bold text-blue-600 cursor-pointer">Đổi khách</button>}
          </div>
        )}

        {customer && (
          <>
            <div className="grid sm:grid-cols-2 gap-3">
              <Field label="Số PO của khách" hint="Để trống nếu không có PO"><Input value={poNumber} onChange={e => setPoNumber(e.target.value)} placeholder="VD: PO-2026-0153" /></Field>
              <Field label="Ngày đặt hàng (theo PO)"><Input type="date" value={poDate} onChange={e => setPoDate(e.target.value)} /></Field>
            </div>

            {unmatched.length > 0 && (
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 space-y-2">
                <div className="text-sm font-bold text-amber-900">{unmatched.length} dòng trên PO chưa khớp sản phẩm — chọn sản phẩm tương ứng (CRM sẽ nhớ cho lần sau)</div>
                {unmatched.map((u, i) => (
                  <div key={i} className="grid sm:grid-cols-[1fr_260px_auto] gap-2 items-center text-sm">
                    <div className="min-w-0"><div className="truncate font-medium" title={u.raw}>{u.raw}</div><div className="text-xs text-amber-800">SL theo PO: {u.quantity}{u.code ? ` · mã ${u.code}` : ''}</div></div>
                    <Select value="" onChange={e => {
                      const pid = e.target.value;
                      if (!pid) return;
                      setLines(ls => addPoLine(ls, pid, u.quantity, u.raw));
                      setUnmatched(us => us.filter((_, j) => j !== i));
                    }}>
                      <option value="">— Chọn sản phẩm —</option>
                      {products.map(p => <option key={p.id} value={p.id}>{p.sku} · {p.name}</option>)}
                    </Select>
                    <button onClick={() => setUnmatched(us => us.filter((_, j) => j !== i))} className="text-xs font-bold text-slate-500 hover:text-rose-600 cursor-pointer">Bỏ qua</button>
                  </div>
                ))}
              </div>
            )}

            <div>
              <div className="mb-2"><ScanInput products={products} notify={notify} onProduct={p => addProduct(p.id)} id="order-scan" /></div>
              <div className="flex items-end gap-2 mb-2">
                <Field label="Thêm sản phẩm" className="flex-1">
                  <Select value="" onChange={e => addProduct(e.target.value)}>
                    <option value="">— Chọn sản phẩm —</option>
                    {products.map(p => <option key={p.id} value={p.id}>{p.sku} · {p.name} · {vnd(priceOf(p))}/{p.unit}</option>)}
                  </Select>
                </Field>
              </div>
              {priced.length > 0 && (
                <ul className="sm:hidden border border-slate-200 rounded-xl divide-y divide-slate-100">
                  {priced.map((l, i) => (
                    <li key={l.productId} className="p-3 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0"><div className="font-semibold text-sm">{l.product?.name}</div><div className="text-[11px] text-slate-400">{l.product?.sku} · {vnd(l.unitPrice)}/{l.product?.unit} · {lineStock(l)}</div></div>
                        <button onClick={() => setLines(ls => ls.filter((_, j) => j !== i))} className="p-2 -m-1 text-slate-400 hover:text-rose-600 cursor-pointer" aria-label={`Xoá ${l.product?.name}`}><Trash2 className="w-4 h-4" /></button>
                      </div>
                      <div className="grid grid-cols-[1fr_1fr_auto] gap-2 items-end">
                        <label className="text-[11px] font-semibold text-slate-500">Số lượng
                          <Input type="number" inputMode="numeric" min={1} value={l.quantity} onChange={e => setLines(ls => ls.map((x, j) => (j === i ? { ...x, quantity: Math.max(1, Number(e.target.value) || 1) } : x)))} className="text-center mt-1" />
                        </label>
                        <label className="text-[11px] font-semibold text-slate-500">CK %
                          <Input type="number" inputMode="decimal" min={0} max={100} value={l.discountPercent} onChange={e => setLines(ls => ls.map((x, j) => (j === i ? { ...x, discountPercent: Math.min(100, Math.max(0, Number(e.target.value) || 0)) } : x)))} className="text-center mt-1" />
                        </label>
                        <div className="text-right pb-2 font-semibold tabular-nums text-sm">{vnd(l.lineTotal)}</div>
                      </div>
                    </li>
                  ))}
                  {promo?.giftItems.map(g => (
                    <li key={`gift-${g.productId}`} className="p-3 bg-emerald-50/60 flex justify-between gap-2 text-sm">
                      <div><div className="font-semibold text-emerald-800">🎁 {g.name}</div><div className="text-[11px] text-emerald-700">{g.quantity} {g.unit} · tặng</div></div>
                      <div className="font-semibold tabular-nums">0đ</div>
                    </li>
                  ))}
                </ul>
              )}
              {priced.length > 0 && (
                <div className="hidden sm:block border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full min-w-[560px] text-sm">
                    <thead className="bg-slate-50 text-[11px] uppercase text-slate-500">
                      <tr><th className="text-left px-3 py-2">Sản phẩm</th><th className="px-2 py-2 w-24">SL</th><th className="px-2 py-2 w-24">CK %</th><th className="text-right px-3 py-2">Đơn giá</th><th className="text-right px-3 py-2">Thành tiền</th><th className="w-8" /></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {priced.map((l, i) => (
                        <tr key={l.productId}>
                          <td className="px-3 py-2"><div className="font-semibold">{l.product?.name}</div><div className="text-[11px] text-slate-400">{l.product?.sku} · {l.product?.unit} · {lineStock(l)}</div></td>
                          <td className="px-2 py-2"><Input type="number" min={1} value={l.quantity} onChange={e => setLines(ls => ls.map((x, j) => (j === i ? { ...x, quantity: Math.max(1, Number(e.target.value) || 1) } : x)))} className="text-center" /></td>
                          <td className="px-2 py-2"><Input type="number" min={0} max={100} value={l.discountPercent} onChange={e => setLines(ls => ls.map((x, j) => (j === i ? { ...x, discountPercent: Math.min(100, Math.max(0, Number(e.target.value) || 0)) } : x)))} className="text-center" /></td>
                          <td className="px-3 py-2 text-right tabular-nums">{vnd(l.unitPrice)}</td>
                          <td className="px-3 py-2 text-right tabular-nums font-semibold">{vnd(l.lineTotal)}</td>
                          <td className="pr-2"><button onClick={() => setLines(ls => ls.filter((_, j) => j !== i))} className="p-1.5 text-slate-400 hover:text-rose-600 cursor-pointer" aria-label="Xoá dòng"><Trash2 className="w-4 h-4" /></button></td>
                        </tr>
                      ))}
                      {promo?.giftItems.map(g => (
                        <tr key={`gift-${g.productId}`} className="bg-emerald-50/60">
                          <td className="px-3 py-2"><div className="font-semibold text-emerald-800">🎁 {g.name}</div><div className="text-[11px] text-emerald-700">{g.sku} · {g.unit}</div></td>
                          <td className="px-2 py-2 text-center tabular-nums">{g.quantity}</td>
                          <td className="px-2 py-2 text-center text-xs text-emerald-700">Tặng</td>
                          <td className="px-3 py-2 text-right tabular-nums text-slate-400 line-through">{vnd(g.unitPrice)}</td>
                          <td className="px-3 py-2 text-right tabular-nums font-semibold">0đ</td>
                          <td />
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {priced.length === 0 && (
                <div className="border border-dashed border-slate-300 rounded-xl py-6 text-center text-sm text-slate-400 flex items-center justify-center gap-2"><Plus className="w-4 h-4" />Chọn sản phẩm để thêm vào đơn</div>
              )}
            </div>

            {stock && lines.length > 0 && (() => {
              const shippable = lines.every(l => (stockOf(l.productId)?.available ?? 0) >= l.quantity);
              const shortLines = stock.lines.filter(s => s.short > 0);
              const underPo = lines.filter(l => l.requestedQty && l.quantity < l.requestedQty);
              const tone = stock.full ? 'bg-emerald-50 border-emerald-200 text-emerald-900' : shippable ? 'bg-amber-50 border-amber-200 text-amber-900' : 'bg-rose-50 border-rose-200 text-rose-900';
              return (
                <div className={`rounded-xl p-3 text-sm border ${tone}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    {stock.full ? <CheckCircle2 className="w-4 h-4" /> : <PackageX className="w-4 h-4" />}
                    <b>{stock.full ? (poNumber || underPo.length === 0 ? 'Đủ hàng — giao đủ số lượng đặt' : 'Đủ hàng') : shippable ? 'Giao thiếu so với PO' : 'Không đủ tồn kho để giao số lượng này'}</b>
                    <span className="text-xs opacity-80">· {stock.warehouseName}</span>
                    {!shippable && <Button variant="secondary" className="ml-auto" onClick={shipAvailable}>Giao theo tồn hiện có</Button>}
                    {underPo.length > 0 && <Button variant="ghost" className={shippable ? 'ml-auto' : ''} onClick={restorePoQty}>Khôi phục SL theo PO</Button>}
                  </div>
                  {shortLines.length > 0 && (
                    <ul className="mt-1.5 text-xs list-disc pl-5 space-y-0.5">
                      {shortLines.map(s => <li key={s.productId}>{s.sku} {s.name}: đặt {s.requested}, tồn {s.available} → <b>thiếu {s.short} {s.unit || ''}</b>{s.otherWarehouses ? ` (kho khác còn ${s.otherWarehouses} — có thể chuyển kho)` : ''}</li>)}
                    </ul>
                  )}
                  {!shippable && <div className="text-xs mt-1">Chưa tạo được đơn với số lượng này. Bấm “Giao theo tồn hiện có” để giao trước phần có sẵn, phần thiếu được ghi lại trên đơn.</div>}
                </div>
              );
            })()}

            {(offers.length > 0 || promoChoice === 'NONE') && (
              <div className="flex flex-wrap items-end gap-3 bg-emerald-50 border border-emerald-200 rounded-xl p-3">
                <Field label={`Khuyến mãi (${offers.length} chương trình áp dụng được)`} className="flex-1 min-w-60">
                  <Select value={promo?.code || 'NONE'} onChange={e => setPromoChoice(e.target.value)}>
                    <option value="NONE">— Không áp dụng —</option>
                    {offers.map(o => <option key={o.code} value={o.code}>{o.code} · {o.name} — {o.summary}</option>)}
                  </Select>
                </Field>
                {promo && <div className="text-sm text-emerald-800 pb-2"><b>{promo.summary}</b> · không cần duyệt</div>}
              </div>
            )}
            <div className="grid sm:grid-cols-3 gap-3">
              <Field label="Chiết khấu đơn (đ)"><MoneyInput value={discountAmount} onChange={setDiscountAmount} /></Field>
              <Field label="Phí giao hàng (đ)"><MoneyInput value={shippingFee} onChange={setShippingFee} /></Field>
              <Field label="Kênh bán"><Select value={channel} onChange={e => setChannel(e.target.value)}>{ORDER_CHANNELS.map(c => <option key={c}>{c}</option>)}</Select></Field>
              {!editOrder && <>
                <Field label="Thanh toán ngay (đ)" hint={payMethod === 'Số dư khách hàng' ? `Số dư hiện có ${vnd(creditAvailable)}` : customer.type === 'B2B' ? `Còn lại ghi công nợ ${customer.paymentTermDays || 0} ngày` : 'COD / chuyển khoản trước'}>
                  <MoneyInput value={payNow} onChange={v => setPayNow(Math.min(v, total, payMethod === 'Số dư khách hàng' ? creditAvailable : Infinity))} />
                </Field>
                <Field label="Hình thức">
                  <Select value={payMethod} onChange={e => { setPayMethod(e.target.value); if (e.target.value === 'Số dư khách hàng') setPayNow(Math.min(total, creditAvailable)); }}>
                    {PAYMENT_METHODS.filter(m => m !== 'Số dư khách hàng' || creditAvailable > 0).map(m => <option key={m}>{m}</option>)}
                  </Select>
                </Field>
              </>}
              {customer.type === 'B2C' && pointsAvailable > 0 && (
                <Field label={`Dùng điểm (còn ${pointsAvailable.toLocaleString('vi-VN')})`} hint={pointsUsable ? `Giảm ${vnd(pointsDiscount)} · 1 điểm = ${vnd(POINT_VALUE)}` : `1 điểm = ${vnd(POINT_VALUE)}`}>
                  <Input type="number" inputMode="numeric" min={0} max={pointsAvailable} value={redeemPoints || ''} onChange={e => setRedeemPoints(Math.max(0, Math.min(pointsAvailable, Math.round(Number(e.target.value) || 0))))} />
                </Field>
              )}
              {warehouses.length > 1 && (
                <Field label="Xuất từ kho" hint="Để trống = kho của chi nhánh khách hàng">
                  <Select value={warehouseId} onChange={e => setWarehouseId(e.target.value)}>
                    <option value="">Tự động</option>
                    {warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
                  </Select>
                </Field>
              )}
              <Field label="Ngày giao dự kiến"><Input type="date" value={expectedDeliveryDate} onChange={e => setExpectedDeliveryDate(e.target.value)} /></Field>
            </div>
            <Field label="Ghi chú"><Textarea rows={2} value={notes} onChange={e => setNotes(e.target.value)} placeholder={`Người lập: ${userName}`} /></Field>

            <div className="bg-slate-50 rounded-xl p-3 text-sm grid grid-cols-2 gap-y-1 max-w-sm ml-auto">
              <span className="text-slate-500">Tạm tính</span><span className="text-right tabular-nums">{vnd(subtotal)}</span>
              {promoDiscount > 0 && <><span className="text-emerald-700">KM {promo?.code}</span><span className="text-right tabular-nums text-emerald-700">-{vnd(Math.min(promoDiscount, subtotal))}</span></>}
              <span className="text-slate-500">Chiết khấu</span><span className="text-right tabular-nums">-{vnd(Math.min(discountAmount, Math.max(0, subtotal - promoDiscount)))}</span>
              {pointsDiscount > 0 && <><span className="text-amber-700">Dùng {pointsUsable} điểm</span><span className="text-right tabular-nums text-amber-700">-{vnd(pointsDiscount)}</span></>}
              <span className="text-slate-500">Phí giao</span><span className="text-right tabular-nums">{vnd(shippingFee)}</span>
              <span className="font-bold">Tổng cộng</span><span className="text-right tabular-nums font-bold">{vnd(total)}</span>
              {paidBefore > 0 && <><span className="text-slate-500">Đã thu</span><span className="text-right tabular-nums">{vnd(paidBefore)}</span></>}
              <span className="text-slate-500">Ghi công nợ</span><span className="text-right tabular-nums">{vnd(unpaid)}</span>
            </div>

            {warnings.length > 0 && (
              <div className="flex gap-2 items-start bg-amber-50 border border-amber-200 text-amber-900 rounded-xl p-3 text-sm">
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                <div><b>Đơn sẽ cần quản lý duyệt:</b> {warnings.join('; ')}</div>
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
