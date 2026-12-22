import React, { useEffect, useMemo, useState } from 'react';
import { PackagePlus, PackageMinus, ClipboardCheck, Plus, Trash2, Search, Route, ArrowLeftRight, Printer, Factory } from 'lucide-react';
import { crm, type LotView, type StockRow, type InventoryVoucher, type Product, type ExpiryStatus, type Warehouse } from './api';
import {
  PageHeader, Card, Tabs, Stat, Table, MobileList, Th, Td, Badge, Button, Modal, Drawer, Field, Input, Select, Textarea,
  Loading, ErrorBox, Empty, useLoad, useAction, vnd, shortVnd, fmtDate, fmtDateTime, today, type ViewProps, type Tone,
} from './ui';
import { ExportButton } from './ExportButton';
import { PurchasePanel, WarehousesPanel, TransferModal } from './InventoryExtra';
import { FgIssueModal } from './FgIssue';
import { packSpec, cartonNote } from './printVoucher';
import { ScanInput } from './ScanInput';
import { printVoucher } from './printVoucher';
import { LotsPanel, ReportPanel, QcBadge } from './InventoryIso';
import type { QcStatus } from './api';

const EXPIRY_TONE: Record<ExpiryStatus, Tone> = { 'Hết hạn': 'red', 'Cận date': 'amber', 'Còn hạn': 'green', 'Không hạn': 'slate' };
const MOVE_IN = (q: number) => q > 0;

function ExpiryBadge({ lot }: { lot: Pick<LotView, 'status' | 'daysLeft'> }) {
  const text = lot.status === 'Hết hạn' ? `Hết hạn ${Math.abs(lot.daysLeft || 0)} ngày`
    : lot.status === 'Không hạn' ? 'Không hạn' : `Còn ${lot.daysLeft} ngày`;
  return <Badge tone={EXPIRY_TONE[lot.status]}>{text}</Badge>;
}

type Section = 'stock' | 'receipts' | 'issues' | 'fg' | 'counts' | 'transfers' | 'lots' | 'expiry' | 'report' | 'card' | 'purchase' | 'warehouses';
type Dialog = { kind: 'transfer' } | { kind: 'fg' } | { kind: 'receipt' } | { kind: 'issue'; preset?: { reason: string; lot: LotView } } | { kind: 'count'; productId?: string } | null;

export function InventoryView(props: ViewProps) {
  const { notify, can, refreshKey } = props;
  const [section, setSection] = useState<Section>('stock');
  const [dialog, setDialog] = useState<Dialog>(null);
  const [traceLot, setTraceLot] = useState<string | null>(null);
  const [productId, setProductId] = useState<string | null>(null);
  const [bump, setBump] = useState(0);
  const key = refreshKey + bump;
  const manage = can('canManageInventory');
  const done = () => { setDialog(null); setBump(b => b + 1); };
  const whQ = useLoad(() => crm.inventory.warehouses(), [key]);
  const warehouses: Warehouse[] = whQ.data?.warehouses || [];
  const multi = warehouses.length > 1;
  const whNameOf = (id?: string) => warehouses.find(w => w.id === (id || 'MAIN'))?.name || (!id || id === 'MAIN' ? 'Kho chính' : id);
  const [wh, setWh] = useState('');

  return (
    <div className="space-y-4">
      <PageHeader title="Kho hàng" subtitle="Nhập kho, xuất kho, kiểm kê, quản lý lô (trạng thái QC, vị trí, HSD), truy xuất – thu hồi, báo cáo nhập – xuất – tồn"
        actions={<>
          {can('canExportData') && <ExportButton can={can} defaultKind="stock-lots" notify={notify} />}
          {manage && <>
            <Button onClick={() => setDialog({ kind: 'receipt' })}><PackagePlus className="w-4 h-4" /> Nhập kho</Button>
            <Button variant="secondary" onClick={() => setDialog({ kind: 'issue' })}><PackageMinus className="w-4 h-4" /> Xuất kho</Button>
            <Button variant="secondary" onClick={() => setDialog({ kind: 'fg' })}><Factory className="w-4 h-4" /> Xuất thành phẩm</Button>
            <Button variant="secondary" onClick={() => setDialog({ kind: 'count' })}><ClipboardCheck className="w-4 h-4" /> Kiểm kê</Button>
            {multi && <Button variant="secondary" onClick={() => setDialog({ kind: 'transfer' })}><ArrowLeftRight className="w-4 h-4" /> Chuyển kho</Button>}
          </>}
        </>} />
      <Tabs<Section> value={section} onChange={setSection} items={[
        { id: 'stock', label: 'Tồn kho' }, { id: 'receipts', label: 'Nhập kho' }, { id: 'issues', label: 'Xuất kho' }, { id: 'fg', label: 'Xuất thành phẩm' }, { id: 'counts', label: 'Kiểm kê' },
        ...(multi ? [{ id: 'transfers' as const, label: 'Chuyển kho' }] : []),
        { id: 'lots', label: 'Quản lý lô' }, { id: 'expiry', label: 'Hạn sử dụng' }, { id: 'report', label: 'Nhập – xuất – tồn' }, { id: 'card', label: 'Thẻ kho' },
        { id: 'purchase', label: 'Đặt hàng NCC' }, { id: 'warehouses', label: `Kho (${warehouses.length || 1})` },
      ]} />
      {!manage && <p className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">Tài khoản của bạn chỉ có quyền <b>xem</b> kho. Lập phiếu nhập / xuất / kiểm kê, đổi trạng thái lô cần vai trò Thủ kho, Kế toán hoặc Quản trị viên.</p>}
      {multi && ['stock', 'lots', 'expiry', 'report', 'card'].includes(section) && (
        <Select value={wh} onChange={e => setWh(e.target.value)} className="sm:w-72" aria-label="Lọc theo kho">
          <option value="">Tất cả kho</option>{warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
        </Select>
      )}
      {section === 'stock' && <StockPanel refreshKey={key} wh={wh} onOpen={setProductId} whName={whNameOf} />}
      {section === 'expiry' && <ExpiryPanel refreshKey={key} wh={wh} whName={multi ? (id => warehouses.find(w => w.id === (id || 'MAIN'))?.name) : undefined} manage={manage} onTrace={setTraceLot} onWriteOff={lot => setDialog({ kind: 'issue', preset: { reason: 'Xuất huỷ', lot } })} />}
      {section === 'receipts' && <VouchersPanel kind="in" refreshKey={key} notify={notify} whName={whNameOf} onNew={manage ? () => setDialog({ kind: 'receipt' }) : undefined} />}
      {section === 'issues' && <VouchersPanel kind="out" refreshKey={key} notify={notify} whName={whNameOf} onNew={manage ? () => setDialog({ kind: 'issue' }) : undefined} />}
      {section === 'fg' && <VouchersPanel kind="fg" refreshKey={key} notify={notify} whName={whNameOf} onNew={manage ? () => setDialog({ kind: 'fg' }) : undefined} />}
      {section === 'counts' && <VouchersPanel kind="count" refreshKey={key} notify={notify} whName={whNameOf} onNew={manage ? () => setDialog({ kind: 'count' }) : undefined} />}
      {section === 'transfers' && <VouchersPanel kind="transfer" refreshKey={key} notify={notify} whName={whNameOf} onNew={manage ? () => setDialog({ kind: 'transfer' }) : undefined} />}
      {section === 'lots' && <LotsPanel refreshKey={key} wh={wh} warehouses={warehouses} manage={manage} notify={notify} onTrace={setTraceLot} onChanged={() => setBump(b => b + 1)} />}
      {section === 'report' && <ReportPanel refreshKey={key} wh={wh} warehouses={warehouses} notify={notify} />}
      {section === 'card' && <CardPanel refreshKey={key} wh={wh} />}
      {section === 'purchase' && <PurchasePanel refreshKey={key} manage={manage} warehouses={warehouses} notify={notify} onChanged={() => setBump(b => b + 1)} />}
      {section === 'warehouses' && <WarehousesPanel warehouses={warehouses} admin={can('canAdminister')} notify={notify} onChanged={() => setBump(b => b + 1)} />}

      {productId && <ProductStockDrawer productId={productId} refreshKey={key} whName={whNameOf} onClose={() => setProductId(null)} onTrace={setTraceLot}
        onCount={manage ? () => { setDialog({ kind: 'count', productId }); setProductId(null); } : undefined} />}
      {traceLot && <TraceModal lotId={traceLot} onClose={() => setTraceLot(null)} />}
      {dialog?.kind === 'transfer' && <TransferModal warehouses={warehouses} from={wh} notify={notify} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.kind === 'fg' && <FgIssueModal warehouses={warehouses} from={wh} notify={notify} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.kind === 'receipt' && <ReceiptModal warehouses={warehouses} defaultWh={wh} notify={notify} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.kind === 'issue' && <IssueModal wh={wh} notify={notify} preset={dialog.preset} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.kind === 'count' && <CountModal notify={notify} productId={dialog.productId} warehouses={warehouses} defaultWh={wh} onClose={() => setDialog(null)} onDone={done} />}
    </div>
  );
}

// ================================================================ stock
function StockPanel({ refreshKey, wh, onOpen, whName }: { refreshKey: number; wh: string; onOpen: (id: string) => void; whName: (id?: string) => string }) {
  /** Warehouses holding the product, e.g. "Kho chính: 9.992" "Kho HN: 20". */
  const where = (r: StockRow) => r.byWarehouse?.length
    ? <div className="flex flex-wrap gap-1">{r.byWarehouse.map(b => <Badge key={b.warehouseId} tone="sky">{whName(b.warehouseId)}: {b.qty.toLocaleString('vi-VN')}</Badge>)}</div>
    : <span className="text-slate-400">Chưa có hàng</span>;
  const { data, error, loading, reload } = useLoad(() => crm.inventory.summary(wh || undefined), [refreshKey, wh]);
  const [q, setQ] = useState('');
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (loading && !data) return <Loading />;
  const t = data!.totals;
  const low = (r: StockRow) => r.status === 'Đang bán' && r.sellable <= (r.minStock ?? 10);
  const rows = data!.rows.filter(r => r.status !== 'Ngừng bán' || r.total > 0)
    .filter(r => !q || `${r.sku} ${r.name}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <>
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <Stat label="Tổng tồn kho" value={t.units.toLocaleString('vi-VN')} hint={`Giá trị vốn ${shortVnd(t.value)}`} />
        <Stat label="Sản phẩm sắp hết" value={data!.rows.filter(low).length} tone={data!.rows.some(low) ? 'amber' : undefined} hint="Còn bán được ≤ mức tồn tối thiểu" />
        <Stat label="Lô cận date" value={t.nearExpiryLots} tone={t.nearExpiryLots ? 'amber' : undefined} />
        <Stat label="Lô hết hạn còn trong kho" value={t.expiredLots} tone={t.expiredLots ? 'red' : 'green'} hint={t.expiredUnits ? `${t.expiredUnits} đơn vị — cần xuất huỷ` : 'Không có'} />
        <Stat label="Lô chờ kiểm / tạm giữ" value={t.heldLots || 0} tone={t.heldLots ? 'amber' : undefined} hint="Chưa được xuất bán (xem Quản lý lô)" />
      </div>
      <div className="relative"><Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" /><Input value={q} onChange={e => setQ(e.target.value)} placeholder="Tìm SKU, tên sản phẩm…" className="pl-9" /></div>
      <Card>
        {rows.length === 0 ? <Empty text="Chưa có sản phẩm" /> : (<>
          <MobileList rows={rows} keyOf={r => r.productId} onSelect={r => onOpen(r.productId)} render={(r: StockRow) => (
            <div className="space-y-1">
              <div className="flex justify-between gap-3"><div className="min-w-0"><div className="font-semibold">{r.name}</div><div className="text-xs text-slate-400">{r.sku} · {r.lotCount} lô</div></div>
                <div className="text-right shrink-0"><div className="font-bold tabular-nums">{r.total.toLocaleString('vi-VN')}</div><div className="text-xs text-slate-500">{r.unit}</div></div></div>
              <div className="flex flex-wrap gap-1 text-xs">
                {r.expired > 0 && <Badge tone="red">Hết hạn {r.expired}</Badge>}
                {r.nearExpiry > 0 && <Badge tone="amber">Cận date {r.nearExpiry}</Badge>}
                {r.nextExpiry && <span className="text-slate-500">HSD gần nhất {fmtDate(r.nextExpiry)}</span>}
              </div>
              <div className="text-xs">{where(r)}</div>
            </div>
          )} />
          <Table desktopOnly>
            <thead className="border-b border-slate-100"><tr><Th>Sản phẩm</Th><Th>Đang lưu tại kho</Th><Th className="text-right">Tồn kho</Th><Th className="text-right">Bán được</Th><Th className="text-right">Cận date</Th><Th className="text-right">Hết hạn</Th><Th>HSD gần nhất</Th><Th className="text-right">Số lô</Th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map(r => (
                <tr key={r.productId} onClick={() => onOpen(r.productId)} className="hover:bg-slate-50 cursor-pointer">
                  <Td><div className="font-semibold text-slate-900">{r.name}</div><div className="text-xs text-slate-400">{r.sku} · {r.unit}</div></Td>
                  <Td className="text-xs">{where(r)}</Td>
                  <Td className="text-right tabular-nums font-semibold">{r.total.toLocaleString('vi-VN')}</Td>
                  <Td className={`text-right tabular-nums ${low(r) ? 'text-rose-600 font-bold' : ''}`}>{r.sellable.toLocaleString('vi-VN')}</Td>
                  <Td className="text-right tabular-nums">{r.nearExpiry ? <span className="text-amber-700 font-semibold">{r.nearExpiry}</span> : '—'}</Td>
                  <Td className="text-right tabular-nums">{r.expired ? <span className="text-rose-600 font-bold">{r.expired}</span> : '—'}</Td>
                  <Td className="text-xs">{r.trackExpiry ? (r.nextExpiry ? fmtDate(r.nextExpiry) : '—') : 'Không theo dõi HSD'}</Td>
                  <Td className="text-right tabular-nums">{r.lotCount}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </>)}
      </Card>
    </>
  );
}

function LotsList({ lots, onTrace, action, whName }: { lots: LotView[]; onTrace: (id: string) => void; action?: (l: LotView) => React.ReactNode; whName?: (id?: string) => string | undefined }) {
  if (!lots.length) return <Empty text="Không có lô hàng" />;
  return (<>
    <MobileList rows={lots} keyOf={l => l.id} render={l => (
      <div className="space-y-1.5">
        <div className="flex justify-between gap-3"><div className="min-w-0"><div className="font-semibold">{l.name}</div><div className="text-xs text-slate-500">Lô <b>{l.lotNo}</b> · HSD {l.expiryDate ? fmtDate(l.expiryDate) : '—'}{whName ? ` · ${whName(l.warehouseId) || ''}` : ''}</div></div>
          <div className="font-bold tabular-nums shrink-0">{l.qty.toLocaleString('vi-VN')} <span className="text-xs font-normal text-slate-500">{l.unit}</span></div></div>
        <div className="flex flex-wrap items-center gap-2"><ExpiryBadge lot={l} />{l.qc && l.qc !== 'Đạt' && <QcBadge qc={l.qc} />}{l.location && <span className="text-xs text-slate-500">{l.location}</span>}
          <button onClick={() => onTrace(l.id)} className="text-xs font-bold text-blue-700 cursor-pointer py-1">Truy xuất lô</button>
          {action?.(l)}</div>
      </div>
    )} />
    <Table desktopOnly>
      <thead className="border-b border-slate-100"><tr><Th>Sản phẩm</Th><Th>Số lô</Th><Th>NSX</Th><Th>HSD</Th><Th>Tình trạng</Th><Th className="text-right">Tồn</Th><Th /></tr></thead>
      <tbody className="divide-y divide-slate-100">
        {lots.map(l => (
          <tr key={l.id}>
            <Td><div className="font-semibold">{l.name}</div><div className="text-xs text-slate-400">{l.sku}</div></Td>
            <Td className="font-mono text-xs">{l.lotNo}{(whName || l.location) && <div className="font-sans text-slate-400">{[whName?.(l.warehouseId), l.location].filter(Boolean).join(' · ')}</div>}</Td>
            <Td className="text-xs">{l.mfgDate ? fmtDate(l.mfgDate) : '—'}</Td>
            <Td className="text-xs font-semibold">{l.expiryDate ? fmtDate(l.expiryDate) : '—'}</Td>
            <Td><div className="flex flex-wrap gap-1"><ExpiryBadge lot={l} />{l.qc && l.qc !== 'Đạt' && <QcBadge qc={l.qc} />}</div></Td>
            <Td className="text-right tabular-nums font-semibold">{l.qty.toLocaleString('vi-VN')}</Td>
            <Td className="text-right whitespace-nowrap">
              <Button variant="ghost" onClick={() => onTrace(l.id)}><Route className="w-3.5 h-3.5" /> Truy xuất</Button>
              {action?.(l)}
            </Td>
          </tr>
        ))}
      </tbody>
    </Table>
  </>);
}

// ================================================================ expiry
function ExpiryPanel({ refreshKey, wh, whName, manage, onTrace, onWriteOff }: { refreshKey: number; wh: string; whName?: (id?: string) => string | undefined; manage: boolean; onTrace: (id: string) => void; onWriteOff: (l: LotView) => void }) {
  const [filter, setFilter] = useState<'risk' | 'Hết hạn' | 'Cận date' | 'all'>('risk');
  const { data, error, loading, reload } = useLoad(() => crm.inventory.lots({ warehouseId: wh || undefined }), [refreshKey, wh]);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (loading && !data) return <Loading />;
  const lots = data!.lots;
  const shown = lots.filter(l => filter === 'all' ? true : filter === 'risk' ? l.status === 'Hết hạn' || l.status === 'Cận date' : l.status === filter);
  const count = (s: ExpiryStatus) => lots.filter(l => l.status === s).length;
  return (
    <>
      <Tabs value={filter} onChange={setFilter} items={[
        { id: 'risk', label: `Cần xử lý (${count('Hết hạn') + count('Cận date')})` },
        { id: 'Hết hạn', label: `Hết hạn (${count('Hết hạn')})` },
        { id: 'Cận date', label: `Cận date (${count('Cận date')})` },
        { id: 'all', label: `Tất cả lô (${lots.length})` },
      ]} />
      <p className="text-xs text-slate-500">Hàng hết hạn <b>không được xuất bán</b> — hệ thống tự xuất lô có hạn gần nhất trước (FEFO). Cận date: còn ≤ 90 ngày (chỉnh riêng từng sản phẩm trong mục Sản phẩm). Gợi ý: tạo chương trình khuyến mãi để đẩy hàng cận date.</p>
      <Card>
        <LotsList lots={shown} whName={whName} onTrace={onTrace} action={manage ? l => l.status === 'Hết hạn' && (
          <Button variant="danger" className="!py-1" onClick={() => onWriteOff(l)}><Trash2 className="w-3.5 h-3.5" /> Xuất huỷ</Button>
        ) : undefined} />
      </Card>
    </>
  );
}

// ================================================================ vouchers
const KIND_LABEL: Record<InventoryVoucher['kind'], { label: string; tone: Tone }> = { in: { label: 'Nhập', tone: 'green' }, out: { label: 'Xuất', tone: 'red' }, count: { label: 'Kiểm kê', tone: 'blue' }, transfer: { label: 'Chuyển kho', tone: 'amber' }, fg: { label: 'Xuất TP', tone: 'violet' } };

const KIND_PANEL: Record<InventoryVoucher['kind'], { title: string; hint: string; button: string; empty: string }> = {
  in: { title: 'Phiếu nhập kho (PN)', button: 'Lập phiếu nhập', empty: 'Chưa có phiếu nhập', hint: 'Nhập mua, nhập trả hàng, nhập khác — ghi số chứng từ, người giao, kết quả kiểm tra đầu vào và vị trí lưu. Lô "Chờ kiểm" chưa được bán cho đến khi QC duyệt.' },
  out: { title: 'Phiếu xuất kho (PX)', button: 'Lập phiếu xuất', empty: 'Chưa có phiếu xuất', hint: 'Xuất huỷ, mẫu / tặng, trả nhà cung cấp, xuất khác. Xuất bán theo đơn hàng được ghi tự động vào Thẻ kho (FEFO), không cần lập phiếu.' },
  count: { title: 'Biên bản kiểm kê (KK)', button: 'Kiểm kê', empty: 'Chưa có đợt kiểm kê', hint: 'Kiểm kê theo sản phẩm hoặc toàn kho: ghi số thực tế từng lô, nguyên nhân chênh lệch, ban kiểm kê. Chênh lệch được điều chỉnh vào thẻ kho.' },
  transfer: { title: 'Phiếu chuyển kho (CK)', button: 'Chuyển kho', empty: 'Chưa có phiếu chuyển kho', hint: 'Chuyển hàng giữa các kho, giữ nguyên số lô, HSD, giá vốn và trạng thái chất lượng.' },
  fg: { title: 'Phiếu xuất kho thành phẩm (PXK)', button: 'Xuất thành phẩm', empty: 'Chưa có phiếu xuất thành phẩm', hint: 'Phiếu xuất kho kiêm lệnh xuất kho (mẫu QR04.003D): xuất thành phẩm từ kho nhà máy — giao khách và / hoặc gửi về kho văn phòng trên cùng một phiếu. In kèm quy cách đóng thùng (từ PURE GLOBAL QMS) và số thùng.' },
};

function VouchersPanel({ kind, refreshKey, whName, notify, onNew }: { kind: InventoryVoucher['kind']; refreshKey: number; whName?: (id?: string) => string | undefined; notify?: (m: string) => void; onNew?: () => void }) {
  const { data, error, loading, reload } = useLoad(() => crm.inventory.vouchers(), [refreshKey]);
  const [open, setOpen] = useState<InventoryVoucher | null>(null);
  const [q, setQ] = useState('');
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (loading && !data) return <Loading />;
  const meta = KIND_PANEL[kind];
  const all = data!.vouchers.filter(v => v.kind === kind);
  const rows = all.filter(v => !q || [v.code, v.reason, v.partner, v.note, v.docRef, v.deliverer, v.receiver, ...v.lines.flatMap(l => [l.sku, l.name, l.lotNo])].join(' ').toLowerCase().includes(q.toLowerCase()));
  const thisMonth = all.filter(v => v.createdAt.slice(0, 7) === today().slice(0, 7));
  return (
    <>
    <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
      <Stat label={`${meta.title.split(' (')[0]} trong tháng`} value={thisMonth.length} />
      <Stat label={kind === 'count' ? 'Lô có chênh lệch (tháng)' : 'Số lượng trong tháng'} value={(kind === 'count' ? thisMonth.reduce((s, v) => s + v.lines.filter(l => l.qty).length, 0) : thisMonth.reduce((s, v) => s + v.lines.reduce((a, l) => a + Math.abs(l.qty), 0), 0)).toLocaleString('vi-VN')} />
      <Stat label="Tổng số phiếu" value={all.length} />
    </div>
    <div className="flex flex-col sm:flex-row gap-2 sm:items-center">
      <div className="relative flex-1"><Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" /><Input value={q} onChange={e => setQ(e.target.value)} placeholder="Tìm số phiếu, chứng từ, sản phẩm, số lô…" className="pl-9" /></div>
      {onNew && <Button onClick={onNew}><Plus className="w-4 h-4" /> {meta.button}</Button>}
    </div>
    <Card>
      <p className="text-xs text-slate-500 px-4 pt-3">{meta.hint}</p>
      {rows.length === 0 ? <Empty text={meta.empty} /> : (<>
        <MobileList rows={rows} keyOf={v => v.id} onSelect={v => setOpen(v)} render={v => (
          <div className="flex justify-between gap-3">
            <div className="min-w-0"><div className="font-semibold">{v.code} <Badge tone={KIND_LABEL[v.kind].tone}>{KIND_LABEL[v.kind].label}</Badge></div><div className="text-xs text-slate-500">{v.issueReason || v.reason}{v.partner ? ` · ${v.partner}` : ''}</div><div className="text-xs text-slate-400">{fmtDateTime(v.createdAt)} · {v.createdBy}</div></div>
            <div className="text-right text-sm tabular-nums shrink-0">{v.lines.length} dòng</div>
          </div>
        )} />
        <Table desktopOnly>
          <thead className="border-b border-slate-100"><tr><Th>Số phiếu</Th><Th>Lý do</Th><Th>{kind === 'in' ? 'Nhà cung cấp · người giao' : kind === 'out' || kind === 'fg' ? 'Người nhận' : kind === 'count' ? 'Kho · ban kiểm kê' : 'Kho đi → đến'}</Th><Th>Chứng từ</Th><Th className="text-right">Số dòng</Th><Th className="text-right">{kind === 'count' ? 'Thừa / thiếu' : 'Số lượng'}</Th><Th>Người lập</Th><Th /></tr></thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map(v => (
              <tr key={v.id} onClick={() => setOpen(v)} className="hover:bg-slate-50 cursor-pointer">
                <Td><div className="font-semibold whitespace-nowrap">{v.code}</div><div className="text-xs text-slate-400">{fmtDateTime(v.createdAt)}</div></Td>
                <Td className="text-xs"><Badge tone={KIND_LABEL[v.kind].tone}>{v.kind === 'fg' ? (v.reason === 'Xuất chuyển kho' ? 'Gửi về kho' : v.lines.some(l => l.toWarehouseId) ? 'Giao + gửi về kho' : 'Giao đi') : v.reason}</Badge></Td>
                <Td className="text-xs max-w-64 truncate">{kind === 'in' ? [v.partner, v.deliverer].filter(Boolean).join(' · ') || '—'
                  : kind === 'out' ? [v.receiver || v.partner, v.department].filter(Boolean).join(' · ') || v.note || '—'
                  : kind === 'fg' ? [v.receiver, v.issueReason].filter(Boolean).join(' · ') || '—'
                  : kind === 'count' ? [whName?.(v.warehouseId), v.counters].filter(Boolean).join(' · ')
                  : `${whName?.(v.warehouseId) || 'Kho chính'} → ${whName?.(v.toWarehouseId) || v.toWarehouseId}`}</Td>
                <Td className="text-xs">{v.docRef || '—'}{v.purchaseOrderId && <div className="text-slate-400">theo đơn đặt NCC</div>}</Td>
                <Td className="text-right tabular-nums">{v.lines.length}</Td>
                <Td className="text-right tabular-nums">{kind === 'count'
                  ? <><span className="text-emerald-700">+{v.lines.filter(l => l.qty > 0).reduce((s, l) => s + l.qty, 0)}</span> / <span className="text-rose-600">{v.lines.filter(l => l.qty < 0).reduce((s, l) => s + l.qty, 0)}</span></>
                  : v.lines.reduce((s, l) => s + Math.abs(l.qty), 0).toLocaleString('vi-VN')}</Td>
                <Td className="text-xs">{v.createdBy}</Td>
                <Td><button onClick={e => { e.stopPropagation(); printVoucher(v.id).catch(err => notify?.(err.message)); }} className="p-1.5 text-slate-400 hover:text-blue-700 cursor-pointer" aria-label={`In ${v.code}`}><Printer className="w-4 h-4" /></button></Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </>)}
      {open && (
        <Modal open onClose={() => setOpen(null)} wide title={`${open.code} · ${open.issueReason || open.reason}`}>
          <div className="space-y-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-slate-600">{fmtDateTime(open.createdAt)} · {open.createdBy}{open.warehouseId || open.kind !== 'transfer' ? ` · ${whName?.(open.warehouseId) || 'Kho chính'}` : ''}</div>
              <Button variant="secondary" onClick={() => printVoucher(open.id).catch(e => notify?.(e.message))}><Printer className="w-4 h-4" /> In {open.kind === 'in' ? 'phiếu nhập (01-VT)' : open.kind === 'out' ? 'phiếu xuất (02-VT)' : open.kind === 'count' ? 'biên bản kiểm kê' : open.kind === 'fg' ? 'phiếu xuất kho (QR04.003D)' : 'phiếu chuyển kho'}</Button>
            </div>
            <dl className="grid sm:grid-cols-2 gap-x-4 gap-y-1 text-xs bg-slate-50 rounded-xl p-3">
              {([
                [open.kind === 'in' ? 'Nhà cung cấp / nguồn' : 'Đối tác', open.partner],
                ['Chứng từ', [open.docRef, open.docDate && fmtDate(open.docDate)].filter(Boolean).join(' ngày ')],
                ['Người giao hàng', open.deliverer], ['Người nhận', open.receiver], ['Biển số xe', open.kind === 'fg' ? open.transport?.vehicle : undefined], ['Thời gian xuất', open.issuedAt && fmtDateTime(open.issuedAt)], ['Bộ phận', open.department],
                ['Ban kiểm kê', open.counters], ['Kiểm tra đầu vào', [open.qcBy, open.qcNote].filter(Boolean).join(' — ')],
              ] as Array<[string, string | undefined]>).filter(([, v]) => v).map(([k, v]) => <div key={k}><dt className="inline text-slate-500">{k}: </dt><dd className="inline font-semibold">{v}</dd></div>)}
              {open.kind === 'transfer' && <div className="sm:col-span-2"><b>{whName?.(open.warehouseId) || 'Kho chính'}</b> → <b>{whName?.(open.toWarehouseId) || open.toWarehouseId}</b>
                {open.transport && <span> · {[open.transport.driver && `Tài xế ${open.transport.driver}`, open.transport.driverPhone, open.transport.vehicle && `xe ${open.transport.vehicle}`, open.transport.receiver && `người nhận ${open.transport.receiver}`].filter(Boolean).join(' · ')}</span>}</div>}
            </dl>
            {open.note && <p className="bg-slate-50 rounded-xl p-3">{open.note}</p>}
            <ul className="divide-y divide-slate-100 border border-slate-200 rounded-xl">
              {open.lines.map((l, i) => (
                <li key={i} className="px-3 py-2 flex justify-between gap-3">
                  <div><div className="font-semibold">{l.name}</div>
                    <div className="text-xs text-slate-500">{l.sku} · lô {l.lotNo}{l.expiryDate ? ` · HSD ${fmtDate(l.expiryDate)}` : ''}{open.kind === 'count' ? ` · sổ sách ${l.systemQty} · thực tế ${l.actualQty ?? (l.systemQty ?? 0) + l.qty}` : ''}{l.docQty && l.docQty !== l.qty ? ` · theo chứng từ ${l.docQty}` : ''}{l.location ? ` · vị trí ${l.location}` : ''}</div>
                    {open.kind === 'fg' && <div className="text-xs text-slate-600">Quy cách {packSpec(l.packSize)} · {cartonNote(l.qty, l.packSize, l.unit)} · {l.orderId ? <>đơn <b>{l.orderCode}</b> – {l.customerName}{l.orderStatus && <> · <Badge tone={l.orderStatus === 'Đã huỷ' || l.orderStatus === 'Trả hàng' ? 'red' : 'slate'}>{l.orderStatus === 'Đã huỷ' ? 'Đơn đã huỷ – hàng hoàn kho' : l.orderStatus}</Badge></>}</> : l.toWarehouseId ? `gửi về ${whName?.(l.toWarehouseId) || l.toWarehouseId}` : 'xuất khác'}</div>}
                    {(l.qcStatus && l.qcStatus !== 'Đạt') && <div className="mt-1"><QcBadge qc={l.qcStatus} /></div>}
                    {l.reason && <div className="text-xs text-slate-600 italic">{l.reason}</div>}
                  </div>
                  <div className={`font-bold tabular-nums ${open.kind === 'in' || (open.kind === 'count' && l.qty > 0) ? 'text-emerald-700' : open.kind === 'count' && !l.qty ? 'text-slate-400' : 'text-rose-600'}`}>{open.kind === 'count' && !l.qty ? 'Khớp' : <>{open.kind === 'in' || (open.kind === 'count' && l.qty > 0) ? '+' : ''}{open.kind === 'out' || open.kind === 'fg' ? (-l.qty).toLocaleString('vi-VN') : l.qty.toLocaleString('vi-VN')}</>}</div>
                </li>
              ))}
            </ul>
          </div>
        </Modal>
      )}
    </Card>
    </>
  );
}

// ================================================================ stock card
function CardPanel({ refreshKey, wh }: { refreshKey: number; wh: string }) {
  const products = useLoad(() => crm.products.list(), []);
  const [productId, setProductId] = useState('');
  const [type, setType] = useState('');
  const { data, error, loading, reload } = useLoad(() => crm.inventory.moves({ productId: productId || undefined, type: type || undefined, warehouseId: wh || undefined }), [refreshKey, productId, type, wh]);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  const rows = data?.moves || [];
  return (
    <>
      <div className="flex flex-col sm:flex-row gap-2">
        <Select value={productId} onChange={e => setProductId(e.target.value)} className="sm:w-80" aria-label="Lọc theo sản phẩm"><option value="">Tất cả sản phẩm</option>{(products.data?.products || []).map(p => <option key={p.id} value={p.id}>{p.sku} · {p.name}</option>)}</Select>
        <Select value={type} onChange={e => setType(e.target.value)} className="sm:w-56" aria-label="Lọc theo loại"><option value="">Mọi loại</option>{['Nhập mua', 'Nhập trả hàng', 'Nhập khác', 'Tồn đầu kỳ', 'Xuất bán', 'Xuất huỷ', 'Xuất mẫu / tặng', 'Xuất trả NCC', 'Xuất khác', 'Hoàn kho huỷ đơn', 'Điều chỉnh kiểm kê', 'Xuất chuyển kho', 'Nhập chuyển kho'].map(t => <option key={t}>{t}</option>)}</Select>
      </div>
      <Card>
        {loading && !data ? <Loading /> : rows.length === 0 ? <Empty text="Chưa có biến động" /> : (<>
          <MobileList rows={rows} keyOf={m => m.id} render={m => (
            <div className="flex justify-between gap-3 text-sm">
              <div className="min-w-0"><div className="font-semibold">{m.type} <span className="text-xs font-normal text-slate-400">{m.ref}</span></div><div className="text-xs text-slate-500">{m.sku} · lô {m.lotNo} · {fmtDateTime(m.at)}</div>{m.note && <div className="text-xs text-slate-400 truncate">{m.note}</div>}</div>
              <div className="text-right shrink-0"><div className={`font-bold tabular-nums ${MOVE_IN(m.qty) ? 'text-emerald-700' : 'text-rose-600'}`}>{MOVE_IN(m.qty) ? '+' : ''}{m.qty}</div><div className="text-xs text-slate-400">tồn {m.balanceAfter}</div></div>
            </div>
          )} />
          <Table desktopOnly>
            <thead className="border-b border-slate-100"><tr><Th>Thời gian</Th><Th>Loại</Th><Th>Chứng từ</Th><Th>Sản phẩm</Th><Th>Lô / HSD</Th><Th className="text-right">Nhập / xuất</Th><Th className="text-right">Tồn sau</Th><Th>Người / ghi chú</Th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map(m => (
                <tr key={m.id}>
                  <Td className="text-xs whitespace-nowrap">{fmtDateTime(m.at)}</Td>
                  <Td className="text-xs">{m.type}</Td>
                  <Td className="text-xs font-semibold whitespace-nowrap">{m.ref || '—'}</Td>
                  <Td className="text-xs">{m.sku}</Td>
                  <Td className="text-xs"><span className="font-mono">{m.lotNo}</span>{m.expiryDate ? ` · ${fmtDate(m.expiryDate)}` : ''}</Td>
                  <Td className={`text-right tabular-nums font-bold ${MOVE_IN(m.qty) ? 'text-emerald-700' : 'text-rose-600'}`}>{MOVE_IN(m.qty) ? '+' : ''}{m.qty.toLocaleString('vi-VN')}</Td>
                  <Td className="text-right tabular-nums">{m.balanceAfter.toLocaleString('vi-VN')}</Td>
                  <Td className="text-xs text-slate-500 max-w-56 truncate">{m.by}{m.note ? ` · ${m.note}` : ''}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </>)}
      </Card>
    </>
  );
}

// ================================================================ product drawer
function ProductStockDrawer({ productId, refreshKey, onClose, onTrace, onCount, whName }: { productId: string; refreshKey: number; whName: (id?: string) => string; onClose: () => void; onTrace: (id: string) => void; onCount?: () => void }) {
  const lots = useLoad(() => crm.inventory.lots({ productId }), [productId, refreshKey]);
  const moves = useLoad(() => crm.inventory.moves({ productId, limit: 50 }), [productId, refreshKey]);
  const name = lots.data?.lots[0]?.name || moves.data?.moves[0]?.sku || 'Sản phẩm';
  return (
    <Drawer open onClose={onClose} title={name} actions={onCount && <Button variant="secondary" onClick={onCount}><ClipboardCheck className="w-4 h-4" /> Kiểm kê</Button>}>
      <Card title="Các lô đang tồn">{lots.loading && !lots.data ? <Loading /> : <LotsList lots={lots.data?.lots || []} onTrace={onTrace} whName={whName} />}</Card>
      <Card title="Thẻ kho (50 biến động gần nhất)">
        {moves.loading && !moves.data ? <Loading /> : (moves.data?.moves || []).length === 0 ? <Empty text="Chưa có biến động" /> : (
          <ul className="divide-y divide-slate-100">
            {moves.data!.moves.map(m => (
              <li key={m.id} className="px-4 py-2.5 flex justify-between gap-3 text-sm">
                <div className="min-w-0"><div className="font-semibold">{m.type} <span className="text-xs font-normal text-slate-400">{m.ref}</span></div><div className="text-xs text-slate-500">lô {m.lotNo} · {fmtDateTime(m.at)}{m.note ? ` · ${m.note}` : ''}</div></div>
                <div className="text-right shrink-0"><div className={`font-bold tabular-nums ${MOVE_IN(m.qty) ? 'text-emerald-700' : 'text-rose-600'}`}>{MOVE_IN(m.qty) ? '+' : ''}{m.qty}</div><div className="text-xs text-slate-400">tồn {m.balanceAfter}</div></div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </Drawer>
  );
}

// ================================================================ trace
function TraceModal({ lotId, onClose }: { lotId: string; onClose: () => void }) {
  const { data, error, loading } = useLoad(() => crm.inventory.trace(lotId), [lotId]);
  return (
    <Modal open onClose={onClose} wide title={data ? `Truy xuất lô ${data.lot.lotNo} · ${data.lot.name}` : 'Truy xuất lô'}>
      {error ? <ErrorBox error={error} /> : loading || !data ? <Loading /> : (
        <div className="space-y-4 text-sm">
          <div className="flex flex-wrap gap-2 items-center">
            <ExpiryBadge lot={data.lot} />
            <span className="text-slate-600">NSX {data.lot.mfgDate ? fmtDate(data.lot.mfgDate) : '—'} · HSD {data.lot.expiryDate ? fmtDate(data.lot.expiryDate) : '—'} · còn {data.lot.qty} {data.lot.unit}</span>
          </div>
          <div>
            <div className="font-bold mb-1">Đã giao cho {data.orders.length} đơn hàng</div>
            {data.orders.length === 0 ? <p className="text-slate-400">Chưa xuất bán từ lô này.</p> : (
              <ul className="divide-y divide-slate-100 border border-slate-200 rounded-xl">
                {data.orders.map(o => (
                  <li key={o.id} className="px-3 py-2 flex justify-between gap-3">
                    <div><div className="font-semibold">{o.customerName} <span className="text-xs font-normal text-slate-400">{o.customerPhone}</span></div><div className="text-xs text-slate-500">{o.code} · {fmtDateTime(o.createdAt)} · {o.status}</div></div>
                    <div className="font-bold tabular-nums">{o.qty}</div>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <div className="font-bold mb-1">Lịch sử lô</div>
            <ul className="divide-y divide-slate-100 border border-slate-200 rounded-xl">
              {data.moves.map(m => (
                <li key={m.id} className="px-3 py-2 flex justify-between gap-3">
                  <div><div>{m.type} <span className="text-xs text-slate-400">{m.ref}</span></div><div className="text-xs text-slate-500">{fmtDateTime(m.at)} · {m.by}{m.note ? ` · ${m.note}` : ''}</div></div>
                  <div className={`font-bold tabular-nums ${MOVE_IN(m.qty) ? 'text-emerald-700' : 'text-rose-600'}`}>{MOVE_IN(m.qty) ? '+' : ''}{m.qty}</div>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </Modal>
  );
}

// ================================================================ receipt
interface RLine { productId: string; lotNo: string; mfgDate: string; expiryDate: string; qty: number; cost: number; docQty: number; qcStatus: QcStatus; location: string }
const blankLine = (): RLine => ({ productId: '', lotNo: '', mfgDate: '', expiryDate: '', qty: 0, cost: 0, docQty: 0, qcStatus: 'Đạt', location: '' });

function ReceiptModal({ notify, onClose, onDone, warehouses, defaultWh }: { notify: (m: string) => void; onClose: () => void; onDone: () => void; warehouses: Warehouse[]; defaultWh: string }) {
  const [warehouseId, setWarehouseId] = useState(defaultWh || 'MAIN');
  const products = useLoad(() => crm.products.list(), []);
  const list = (products.data?.products || []).filter(p => p.status !== 'Ngừng bán');
  const [reason, setReason] = useState('Nhập mua');
  const [partner, setPartner] = useState('');
  const [note, setNote] = useState('');
  const [head, setHead] = useState({ docRef: '', docDate: '', deliverer: '', qcBy: '', qcNote: '' });
  const [lines, setLines] = useState<RLine[]>([blankLine()]);
  const { busy, run } = useAction(notify);
  const setH = (patch: Partial<typeof head>) => setHead(h => ({ ...h, ...patch }));
  const set = (i: number, patch: Partial<RLine>) => setLines(ls => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const prod = (id: string) => list.find(p => p.id === id);
  // Scan: +1 on the last line of that product, else fill an empty line, else add one.
  const onScan = (p: Product) => setLines(ls => {
    const i = ls.map(l => l.productId).lastIndexOf(p.id);
    if (i >= 0) return ls.map((l, j) => (j === i ? { ...l, qty: (l.qty || 0) + 1 } : l));
    const empty = ls.findIndex(l => !l.productId);
    const line = { ...blankLine(), productId: p.id, qty: 1, cost: p.cost || 0 };
    return empty >= 0 ? ls.map((l, j) => (j === empty ? line : l)) : [...ls, line];
  });

  const save = async () => {
    const valid = lines.filter(l => l.productId && l.qty > 0);
    if (!valid.length) return notify('Thêm ít nhất 1 dòng có sản phẩm và số lượng');
    const r = await run(() => crm.inventory.receipt({
      reason, partner: partner || undefined, note: note || undefined, warehouseId,
      docRef: head.docRef || undefined, docDate: head.docDate || undefined, deliverer: head.deliverer || undefined, qcBy: head.qcBy || undefined, qcNote: head.qcNote || undefined,
      lines: valid.map(l => ({
        productId: l.productId, lotNo: l.lotNo, mfgDate: l.mfgDate || undefined, expiryDate: l.expiryDate || undefined, qty: l.qty, cost: l.cost || undefined,
        qcStatus: l.qcStatus, location: l.location || undefined, docQty: l.docQty || undefined,
      })),
    }));
    if (r) {
      const held = valid.filter(l => l.qcStatus !== 'Đạt').length;
      notify(`Đã lập phiếu nhập ${r.voucher.code}${held ? ` — ${held} lô đang chờ kiểm, chưa bán được` : ''}`);
      onDone();
    }
  };

  return (
    <Modal open onClose={onClose} wide title="Phiếu nhập kho"
      footer={<><Button variant="secondary" onClick={onClose}>Huỷ</Button><Button disabled={busy} onClick={save}>Lưu phiếu nhập</Button></>}>
      <div className="space-y-4">
        <div className="grid sm:grid-cols-3 gap-3">
          <Field label="Loại nhập"><Select value={reason} onChange={e => setReason(e.target.value)}><option>Nhập mua</option><option>Nhập trả hàng</option><option>Nhập khác</option></Select></Field>
          <Field label={reason === 'Nhập trả hàng' ? 'Khách trả hàng' : 'Nhà cung cấp / nguồn'} className="sm:col-span-2"><Input value={partner} onChange={e => setPartner(e.target.value)} placeholder="VD: Nhà máy Pure — Bình Dương" /></Field>
        </div>
        <div className="grid sm:grid-cols-3 gap-3">
          <Field label="Theo chứng từ số" hint="Hoá đơn / phiếu giao hàng / lệnh SX"><Input value={head.docRef} onChange={e => setH({ docRef: e.target.value })} placeholder="HĐ 0001234" /></Field>
          <Field label="Ngày chứng từ"><Input type="date" value={head.docDate} max={today()} onChange={e => setH({ docDate: e.target.value })} /></Field>
          <Field label="Người giao hàng"><Input value={head.deliverer} onChange={e => setH({ deliverer: e.target.value })} placeholder="Họ tên, biển số xe" /></Field>
        </div>
        <div className="grid sm:grid-cols-3 gap-3">
          <Field label="Người kiểm tra đầu vào (QC)"><Input value={head.qcBy} onChange={e => setH({ qcBy: e.target.value })} /></Field>
          <Field label="Kết luận kiểm tra" className="sm:col-span-2"><Input value={head.qcNote} onChange={e => setH({ qcNote: e.target.value })} placeholder="Bao bì, nhãn, số lô / HSD đúng; COA kèm theo…" /></Field>
        </div>
        {warehouses.length > 1 && <Field label="Nhập vào kho"><Select value={warehouseId} onChange={e => setWarehouseId(e.target.value)}>{warehouses.filter(w => w.active !== false).map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</Select></Field>}
        <ScanInput products={list} notify={notify} onProduct={onScan} id="receipt-scan" />
        <div className="space-y-3">
          {lines.map((l, i) => {
            const p = prod(l.productId);
            const needsExpiry = p ? p.trackExpiry !== false : true;
            return (
              <div key={i} className="border border-slate-200 rounded-xl p-3 space-y-3">
                <div className="flex gap-2 items-end">
                  <Field label={`Sản phẩm ${lines.length > 1 ? i + 1 : ''}`} className="flex-1">
                    <Select value={l.productId} onChange={e => { const np = prod(e.target.value); set(i, { productId: e.target.value, cost: l.cost || np?.cost || 0 }); }}>
                      <option value="">— Chọn sản phẩm —</option>{list.map(x => <option key={x.id} value={x.id}>{x.sku} · {x.name}</option>)}
                    </Select>
                  </Field>
                  {lines.length > 1 && <button onClick={() => setLines(ls => ls.filter((_, j) => j !== i))} className="p-2.5 text-slate-400 hover:text-rose-600 cursor-pointer" aria-label={`Xoá dòng ${i + 1}`}><Trash2 className="w-4 h-4" /></button>}
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                  <Field label="Số lô" required><Input value={l.lotNo} onChange={e => set(i, { lotNo: e.target.value.toUpperCase() })} placeholder="L2611-01" autoCapitalize="characters" /></Field>
                  <Field label="Ngày SX"><Input type="date" value={l.mfgDate} max={today()} onChange={e => set(i, { mfgDate: e.target.value })} /></Field>
                  {needsExpiry
                    ? <Field label="Hạn sử dụng" required><Input type="date" value={l.expiryDate} onChange={e => set(i, { expiryDate: e.target.value })} /></Field>
                    : <div className="text-xs text-slate-400 self-center">Không theo dõi HSD</div>}
                  <Field label="Số lượng" required><Input type="number" inputMode="numeric" min={1} value={l.qty || ''} onChange={e => set(i, { qty: Math.max(0, Math.round(Number(e.target.value) || 0)) })} /></Field>
                  <Field label="Giá vốn / đv"><Input type="number" inputMode="numeric" min={0} value={l.cost || ''} onChange={e => set(i, { cost: Math.max(0, Number(e.target.value) || 0) })} /></Field>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                  <Field label="SL theo chứng từ"><Input type="number" inputMode="numeric" min={0} value={l.docQty || ''} placeholder={l.qty ? String(l.qty) : ''} onChange={e => set(i, { docQty: Math.max(0, Math.round(Number(e.target.value) || 0)) })} /></Field>
                  <Field label="Kiểm tra đầu vào"><Select value={l.qcStatus} onChange={e => set(i, { qcStatus: e.target.value as QcStatus })}><option value="Đạt">Đạt — cho bán</option><option value="Chờ kiểm">Chờ kiểm (biệt trữ)</option><option value="Không đạt">Không đạt</option></Select></Field>
                  <Field label="Vị trí lưu" className="sm:col-span-1"><Input value={l.location} onChange={e => set(i, { location: e.target.value.toUpperCase() })} placeholder="A-02-03" /></Field>
                  {l.docQty > 0 && l.qty > 0 && l.docQty !== l.qty && <div className="col-span-2 text-xs text-amber-700 self-center">Thực nhập {l.qty > l.docQty ? 'thừa' : 'thiếu'} {Math.abs(l.qty - l.docQty)} so với chứng từ — ghi rõ trong ghi chú / lập biên bản với NCC.</div>}
                </div>
                {needsExpiry && l.expiryDate && l.expiryDate < today() && <div className="text-xs text-rose-600">Hạn sử dụng đã qua — lô này sẽ không bán được.</div>}
              </div>
            );
          })}
          <Button variant="ghost" onClick={() => setLines(ls => [...ls, blankLine()])}><Plus className="w-4 h-4" /> Thêm dòng</Button>
        </div>
        <Field label="Ghi chú"><Textarea rows={2} value={note} onChange={e => setNote(e.target.value)} placeholder="Số hoá đơn, biển số xe giao hàng…" /></Field>
        <div className="text-sm text-right text-slate-600">Tổng: <b>{lines.reduce((s, l) => s + (l.qty || 0), 0).toLocaleString('vi-VN')}</b> đơn vị · giá trị <b>{vnd(lines.reduce((s, l) => s + (l.qty || 0) * (l.cost || 0), 0))}</b></div>
      </div>
    </Modal>
  );
}

// ================================================================ issue
function IssueModal({ notify, preset, onClose, onDone, wh }: { notify: (m: string) => void; preset?: { reason: string; lot: LotView }; onClose: () => void; onDone: () => void; wh: string }) {
  const lotsQ = useLoad(() => crm.inventory.lots({ warehouseId: wh || undefined }), [wh]);
  const lots = lotsQ.data?.lots || [];
  const [reason, setReason] = useState(preset?.reason || 'Xuất mẫu / tặng');
  const [partner, setPartner] = useState('');
  const [head, setHead] = useState({ receiver: '', department: '', docRef: '' });
  const [note, setNote] = useState(preset ? `Huỷ lô hết hạn ${preset.lot.lotNo}` : '');
  /** Non-conforming lots (chờ kiểm / tạm giữ / không đạt) may only leave to be destroyed or returned to the supplier. */
  const nonconformingOk = reason === 'Xuất huỷ' || reason === 'Xuất trả NCC';
  const allowed = (l: LotView) => nonconformingOk || l.qc === 'Đạt';
  const [lines, setLines] = useState<Array<{ lotId: string; qty: number }>>(preset ? [{ lotId: preset.lot.id, qty: preset.lot.qty }] : [{ lotId: '', qty: 0 }]);
  const { busy, run } = useAction(notify);
  const lotOf = (id: string) => lots.find(l => l.id === id);
  const set = (i: number, patch: Partial<{ lotId: string; qty: number }>) => setLines(ls => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const productsQ = useLoad(() => crm.products.list(), []);
  // Scan: write-offs take expired lots first, other issues the earliest sellable lot (FEFO).
  const onScan = (p: Product) => setLines(ls => {
    const cand = lots.filter(l => l.productId === p.id && l.qty > 0 && allowed(l))
      .sort((a, b) => Number(b.status === 'Hết hạn' || b.qc !== 'Đạt') - Number(a.status === 'Hết hạn' || a.qc !== 'Đạt'))
      .filter(l => nonconformingOk || l.status !== 'Hết hạn');
    if (!cand.length) { notify(`${p.sku} không còn lô phù hợp trong kho`); return ls; }
    const withRoom = cand.find(l => (ls.find(x => x.lotId === l.id)?.qty || 0) < l.qty);
    if (!withRoom) { notify(`Đã chọn hết tồn của ${p.sku}`); return ls; }
    const i = ls.findIndex(x => x.lotId === withRoom.id);
    if (i >= 0) return ls.map((x, j) => (j === i ? { ...x, qty: x.qty + 1 } : x));
    const empty = ls.findIndex(x => !x.lotId);
    return empty >= 0 ? ls.map((x, j) => (j === empty ? { lotId: withRoom.id, qty: 1 } : x)) : [...ls, { lotId: withRoom.id, qty: 1 }];
  });

  const save = async () => {
    const valid = lines.filter(l => l.lotId && l.qty > 0);
    if (!valid.length) return notify('Chọn lô và số lượng xuất');
    const blocked = valid.map(l => lotOf(l.lotId)).find(l => l && !allowed(l));
    if (blocked) return notify(`Lô ${blocked.lotNo} đang "${blocked.qc}" — chỉ được Xuất huỷ hoặc Xuất trả NCC`);
    const r = await run(() => crm.inventory.issue({
      reason, partner: partner || undefined, note: note || undefined, lines: valid,
      receiver: head.receiver || undefined, department: head.department || undefined, docRef: head.docRef || undefined,
    }));
    if (r) { notify(`Đã lập phiếu xuất ${r.voucher.code}`); onDone(); }
  };

  return (
    <Modal open onClose={onClose} wide title="Phiếu xuất kho"
      footer={<><Button variant="secondary" onClick={onClose}>Huỷ</Button><Button variant={reason === 'Xuất huỷ' ? 'danger' : 'primary'} disabled={busy} onClick={save}>Lưu phiếu xuất</Button></>}>
      <div className="space-y-4">
        <p className="text-xs text-slate-500">Hàng bán cho khách được xuất tự động khi đơn được xác nhận. Dùng phiếu này cho hàng huỷ, hàng mẫu, quà tặng, trả nhà cung cấp, xuất khác. Lô chờ kiểm / tạm giữ / không đạt chỉ được xuất huỷ hoặc trả NCC.</p>
        <div className="grid sm:grid-cols-3 gap-3">
          <Field label="Lý do xuất"><Select value={reason} onChange={e => setReason(e.target.value)}><option>Xuất huỷ</option><option>Xuất mẫu / tặng</option><option>Xuất trả NCC</option><option>Xuất khác</option></Select></Field>
          <Field label={reason === 'Xuất huỷ' ? 'Hội đồng / người xác nhận huỷ' : reason === 'Xuất trả NCC' ? 'Nhà cung cấp nhận lại' : 'Đơn vị / đối tác nhận'} className="sm:col-span-2"><Input value={partner} onChange={e => setPartner(e.target.value)} /></Field>
        </div>
        <div className="grid sm:grid-cols-3 gap-3">
          <Field label="Người nhận hàng"><Input value={head.receiver} onChange={e => setHead(h => ({ ...h, receiver: e.target.value }))} placeholder="Họ tên" /></Field>
          <Field label="Bộ phận"><Input value={head.department} onChange={e => setHead(h => ({ ...h, department: e.target.value }))} placeholder="Marketing, QA, Kinh doanh…" /></Field>
          <Field label={reason === 'Xuất huỷ' ? 'Quyết định / biên bản huỷ số' : 'Theo chứng từ / đề nghị số'}><Input value={head.docRef} onChange={e => setHead(h => ({ ...h, docRef: e.target.value }))} /></Field>
        </div>
        {lotsQ.loading && !lotsQ.data ? <Loading /> : (
          <div className="space-y-3">
            <ScanInput products={productsQ.data?.products || []} notify={notify} onProduct={onScan} id="issue-scan" />
            {lines.map((l, i) => {
              const lot = lotOf(l.lotId);
              return (
                <div key={i} className="grid grid-cols-[1fr_auto] sm:grid-cols-[1fr_140px_auto] gap-2 items-end border border-slate-200 rounded-xl p-3">
                  <Field label={`Lô hàng ${lines.length > 1 ? i + 1 : ''}`} className="col-span-2 sm:col-span-1">
                    <Select value={l.lotId} onChange={e => set(i, { lotId: e.target.value, qty: Math.min(l.qty || 1, lotOf(e.target.value)?.qty || 0) })}>
                      <option value="">— Chọn lô —</option>
                      {lots.filter(x => allowed(x) || x.id === l.lotId).map(x => <option key={x.id} value={x.id}>{x.sku} · lô {x.lotNo} · {x.expiryDate ? `HSD ${fmtDate(x.expiryDate)}` : 'không hạn'} · còn {x.qty}{x.status === 'Hết hạn' ? ' · HẾT HẠN' : x.status === 'Cận date' ? ' · cận date' : ''}{x.qc !== 'Đạt' ? ` · ${x.qc.toUpperCase()}` : ''}</option>)}
                    </Select>
                  </Field>
                  <Field label={lot ? `Số lượng (tối đa ${lot.qty})` : 'Số lượng'}><Input type="number" inputMode="numeric" min={1} max={lot?.qty} value={l.qty || ''} onChange={e => set(i, { qty: Math.max(0, Math.round(Number(e.target.value) || 0)) })} /></Field>
                  {lines.length > 1 ? <button onClick={() => setLines(ls => ls.filter((_, j) => j !== i))} className="p-2.5 text-slate-400 hover:text-rose-600 cursor-pointer" aria-label={`Xoá dòng ${i + 1}`}><Trash2 className="w-4 h-4" /></button> : <span />}
                </div>
              );
            })}
            <Button variant="ghost" onClick={() => setLines(ls => [...ls, { lotId: '', qty: 0 }])}><Plus className="w-4 h-4" /> Thêm dòng</Button>
          </div>
        )}
        <Field label="Ghi chú / lý do chi tiết"><Textarea rows={2} value={note} onChange={e => setNote(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}


// ================================================================ count
/** Common causes of a count difference (ISO: record the cause and how it was handled). */
const COUNT_REASONS = ['Nhầm lẫn khi xuất / nhập', 'Hư hỏng, vỡ, móp', 'Mất mát', 'Chưa ghi phiếu', 'Nhầm lô / vị trí', 'Hàng mẫu chưa ghi xuất', 'Khác'];

function CountModal({ notify, productId: initial, onClose, onDone, warehouses, defaultWh }: { notify: (m: string) => void; productId?: string; onClose: () => void; onDone: () => void; warehouses: Warehouse[]; defaultWh: string }) {
  const products = useLoad(() => crm.products.list(), []);
  const [scope, setScope] = useState<'product' | 'warehouse'>(initial ? 'product' : 'warehouse');
  const [warehouseId, setWarehouseId] = useState(defaultWh || 'MAIN');
  const [productId, setProductId] = useState(initial || '');
  const lotsQ = useLoad(
    () => (scope === 'warehouse' ? crm.inventory.lots({ warehouseId })
      : productId ? crm.inventory.lots({ productId, warehouseId: warehouses.length > 1 ? warehouseId : undefined }) : Promise.resolve({ lots: [] as LotView[], total: 0 })),
    [scope, productId, warehouseId],
  );
  const [actual, setActual] = useState<Record<string, string>>({});
  const [why, setWhy] = useState<Record<string, string>>({});
  const [head, setHead] = useState({ docRef: '', counters: '' });
  const [note, setNote] = useState('');
  const [q, setQ] = useState('');
  const { busy, run } = useAction(notify);
  useEffect(() => { setActual({}); setWhy({}); }, [productId, scope, warehouseId]);
  const lots = lotsQ.data?.lots || [];
  const valOf = (l: LotView) => (actual[l.id] === undefined || actual[l.id] === '' ? undefined : Math.max(0, Math.round(Number(actual[l.id]) || 0)));
  const counted = lots.filter(l => valOf(l) !== undefined);
  const diffs = useMemo(() => lots.map(l => ({ lot: l, actual: valOf(l) ?? l.qty })).filter(x => x.actual !== x.lot.qty), [lots, actual]); // eslint-disable-line react-hooks/exhaustive-deps
  const list: Product[] = products.data?.products || [];
  const shown = lots.filter(l => !q || `${l.sku} ${l.name} ${l.lotNo} ${l.location || ''}`.toLowerCase().includes(q.toLowerCase()));
  /** Scan in a whole-warehouse count: +1 on the first lot of that product (FEFO order) — or jump to it in a product count. */
  const onScan = (p: Product) => {
    if (scope === 'product') return setProductId(p.id);
    const lot = lots.find(l => l.productId === p.id);
    if (!lot) return notify(`${p.sku} không có lô nào trong kho này`);
    setActual(s => ({ ...s, [lot.id]: String((valOf(lot) ?? 0) + 1) }));
  };

  const save = async () => {
    // A whole-warehouse count records every lot (uncounted = matches the books); a product count records its lots.
    const sheet = lots.map(l => ({ lot: l, actual: valOf(l) ?? l.qty }));
    if (!sheet.length) return notify('Không có lô nào để kiểm kê');
    const missing = sheet.filter(s => s.actual !== s.lot.qty && !why[s.lot.id]);
    if (missing.length) return notify(`Chọn nguyên nhân chênh lệch cho ${missing.length} lô (${missing.slice(0, 3).map(m => m.lot.lotNo).join(', ')}${missing.length > 3 ? '…' : ''})`);
    if (scope === 'warehouse' && counted.length < lots.length && !confirm(`${lots.length - counted.length} lô chưa nhập số thực tế sẽ được ghi là khớp sổ sách. Tiếp tục?`)) return;
    const r = await run(() => crm.inventory.count({
      note: note || undefined, docRef: head.docRef || undefined, counters: head.counters || undefined,
      lines: sheet.map(s => ({ lotId: s.lot.id, actualQty: s.actual, reason: s.actual !== s.lot.qty ? why[s.lot.id] : undefined })),
    }));
    if (r) { notify(`Đã lập biên bản kiểm kê ${r.voucher.code}: ${sheet.length} lô, ${diffs.length} lô chênh lệch`); onDone(); }
  };

  return (
    <Modal open onClose={onClose} wide title="Kiểm kê kho"
      footer={<><Button variant="secondary" onClick={onClose}>Huỷ</Button><Button disabled={busy || !lots.length} onClick={save}>Lưu biên bản kiểm kê</Button></>}>
      <div className="space-y-4">
        <div className="grid sm:grid-cols-3 gap-3">
          <Field label="Phạm vi"><Select value={scope} onChange={e => setScope(e.target.value as 'product' | 'warehouse')}><option value="warehouse">Toàn kho (định kỳ)</option><option value="product">Theo sản phẩm (đột xuất)</option></Select></Field>
          {warehouses.length > 1 && <Field label="Kho"><Select value={warehouseId} onChange={e => setWarehouseId(e.target.value)}>{warehouses.filter(w => w.active !== false).map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</Select></Field>}
          {scope === 'product' && <Field label="Sản phẩm" className={warehouses.length > 1 ? '' : 'sm:col-span-2'}><Select value={productId} onChange={e => setProductId(e.target.value)}><option value="">— Chọn sản phẩm —</option>{list.map(p => <option key={p.id} value={p.id}>{p.sku} · {p.name}</option>)}</Select></Field>}
        </div>
        <div className="grid sm:grid-cols-3 gap-3">
          <Field label="Căn cứ quyết định kiểm kê số"><Input value={head.docRef} onChange={e => setHead(h => ({ ...h, docRef: e.target.value }))} placeholder="QĐ-KK-12/2026" /></Field>
          <Field label="Ban kiểm kê" className="sm:col-span-2"><Input value={head.counters} onChange={e => setHead(h => ({ ...h, counters: e.target.value }))} placeholder="Thủ kho, kế toán, đại diện QA…" /></Field>
        </div>
        <ScanInput products={list} notify={notify} onProduct={onScan} placeholder={scope === 'warehouse' ? 'Quét mã vạch: mỗi lần quét +1 vào số thực tế' : 'Quét mã vạch để chọn sản phẩm cần kiểm'} id="count-scan" />
        {scope === 'warehouse' && lots.length > 8 && <div className="relative"><Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" /><Input value={q} onChange={e => setQ(e.target.value)} placeholder="Lọc theo SKU, số lô, vị trí…" className="pl-9" /></div>}
        {(scope === 'warehouse' || productId) && (lotsQ.loading && !lotsQ.data ? <Loading /> : lots.length === 0 ? <Empty text="Không còn lô nào trong kho" /> : (<>
          <div className="text-xs text-slate-500">Đã nhập {counted.length}/{lots.length} lô · {diffs.length} lô chênh lệch{diffs.length ? ` (thừa ${diffs.filter(d => d.actual > d.lot.qty).reduce((s, d) => s + d.actual - d.lot.qty, 0)}, thiếu ${diffs.filter(d => d.actual < d.lot.qty).reduce((s, d) => s + d.lot.qty - d.actual, 0)})` : ''}. Ô trống = khớp sổ sách.</div>
          <ul className="divide-y divide-slate-100 border border-slate-200 rounded-xl max-h-[50vh] overflow-y-auto">
            {shown.map(l => {
              const a = actual[l.id];
              const v = valOf(l);
              const diff = v === undefined ? 0 : v - l.qty;
              return (
                <li key={l.id} className="p-3 grid grid-cols-[1fr_100px] sm:grid-cols-[1fr_200px_100px] gap-3 items-center">
                  <div className="min-w-0"><div className="font-semibold truncate">{scope === 'warehouse' ? `${l.sku} · ` : ''}Lô {l.lotNo}{l.location ? <span className="text-xs font-normal text-slate-500"> · {l.location}</span> : null}</div>
                    <div className="text-xs text-slate-500">{scope === 'warehouse' ? `${l.name} · ` : ''}HSD {l.expiryDate ? fmtDate(l.expiryDate) : '—'} · sổ sách <b>{l.qty}</b>{diff ? <span className={diff > 0 ? 'text-emerald-700 font-semibold' : 'text-rose-600 font-semibold'}> · {diff > 0 ? 'thừa' : 'thiếu'} {Math.abs(diff)}</span> : null}{l.qc !== 'Đạt' ? ` · ${l.qc}` : ''}</div></div>
                  <div className="col-span-2 sm:col-span-1 row-start-2 sm:row-start-auto">
                    {diff !== 0 && <Select value={why[l.id] || ''} onChange={e => setWhy(s => ({ ...s, [l.id]: e.target.value }))} aria-label={`Nguyên nhân chênh lệch lô ${l.lotNo}`} className={!why[l.id] ? 'border-amber-400' : ''}>
                      <option value="">— Nguyên nhân —</option>{COUNT_REASONS.map(r => <option key={r}>{r}</option>)}
                    </Select>}
                  </div>
                  <label className="text-[11px] font-semibold text-slate-500 col-start-2 row-start-1 sm:col-start-auto sm:row-start-auto">Thực tế
                    <Input type="number" inputMode="numeric" min={0} value={a ?? ''} placeholder={String(l.qty)} onChange={e => setActual(s => ({ ...s, [l.id]: e.target.value }))} className="mt-1 text-center" />
                  </label>
                </li>
              );
            })}
          </ul>
        </>))}
        <Field label="Ý kiến giải quyết chênh lệch / ghi chú"><Textarea rows={2} value={note} onChange={e => setNote(e.target.value)} placeholder="VD: Thủ kho bồi thường phần thiếu; điều chỉnh sổ theo thực tế…" /></Field>
      </div>
    </Modal>
  );
}
