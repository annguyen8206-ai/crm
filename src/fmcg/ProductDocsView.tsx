import React, { useMemo, useState } from 'react';
import { Search, Plus, FileText, Pencil, Trash2, ExternalLink } from 'lucide-react';
import { crm, type Product, type ProductDocument } from './api';
import { apiClient } from '../utils/apiClient';
import {
  PageHeader, Card, Input, Select, Textarea, Button, Badge, Loading, ErrorBox, Empty, Drawer, Modal, Field, Stat,
  Table, MobileList, Th, Td, useLoad, useAction, fmtDate, today, type ViewProps, type Tone,
} from './ui';

const DOC_TYPES: ProductDocument['docType'][] = ['Hồ sơ công bố', 'Phiếu kiểm nghiệm', 'Giấy chứng nhận', 'Khác'];
const WARN_DAYS = 60;

type Validity = 'Còn hiệu lực' | 'Sắp hết hiệu lực' | 'Hết hiệu lực' | 'Không thời hạn';
const VALIDITY_TONE: Record<Validity, Tone> = { 'Còn hiệu lực': 'green', 'Sắp hết hiệu lực': 'amber', 'Hết hiệu lực': 'red', 'Không thời hạn': 'slate' };
function validityOf(d: ProductDocument, t = today()): Validity {
  if (!d.expiryDate) return 'Không thời hạn';
  if (d.expiryDate < t) return 'Hết hiệu lực';
  const days = (Date.parse(d.expiryDate) - Date.parse(t)) / 86_400_000;
  return days <= WARN_DAYS ? 'Sắp hết hiệu lực' : 'Còn hiệu lực';
}

/** Per product: which papers exist and the worst validity among them. */
function productStatus(docs: ProductDocument[]): { label: string; tone: Tone } {
  const hasDeclaration = docs.some(d => d.docType === 'Hồ sơ công bố' && validityOf(d) !== 'Hết hiệu lực');
  if (!hasDeclaration) return { label: 'Thiếu hồ sơ công bố', tone: 'red' };
  if (docs.some(d => validityOf(d) === 'Hết hiệu lực')) return { label: 'Có giấy tờ hết hiệu lực', tone: 'red' };
  if (docs.some(d => validityOf(d) === 'Sắp hết hiệu lực')) return { label: 'Sắp hết hiệu lực', tone: 'amber' };
  if (!docs.some(d => d.docType === 'Phiếu kiểm nghiệm')) return { label: 'Chưa có phiếu kiểm nghiệm', tone: 'amber' };
  return { label: 'Đầy đủ', tone: 'green' };
}

export function ProductDocsView({ notify, can, refreshKey }: ViewProps) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [openProduct, setOpenProduct] = useState<Product | null>(null);
  const { data, error, loading, reload } = useLoad(
    () => Promise.all([crm.products.list(), crm.productDocs.list()]).then(([p, d]) => ({ products: p.products, docs: d.documents })),
    [refreshKey],
  );
  const canEdit = can('canManageProducts') || can('canManageInventory');

  const rows = useMemo(() => {
    if (!data) return [];
    const byProduct = new Map<string, ProductDocument[]>();
    for (const d of data.docs) (byProduct.get(d.productId) || byProduct.set(d.productId, []).get(d.productId)!).push(d);
    const q = search.toLowerCase().trim();
    return data.products
      .filter(p => p.status !== 'Ngừng bán' || byProduct.has(p.id))
      .map(p => {
        const docs = byProduct.get(p.id) || [];
        return { p, docs, status: productStatus(docs) };
      })
      .filter(r => (!q || `${r.p.name} ${r.p.sku} ${r.docs.map(d => `${d.docNo || ''} ${d.lotNo || ''}`).join(' ')}`.toLowerCase().includes(q))
        && (!statusFilter || r.status.label === statusFilter));
  }, [data, search, statusFilter]);

  const all = data?.docs || [];
  const productsActive = (data?.products || []).filter(p => p.status !== 'Ngừng bán');
  const withDecl = new Set(all.filter(d => d.docType === 'Hồ sơ công bố' && validityOf(d) !== 'Hết hiệu lực').map(d => d.productId));

  return (
    <div className="space-y-4">
      <PageHeader title="Hồ sơ sản phẩm" subtitle="Hồ sơ tự công bố, phiếu kiểm nghiệm và giấy chứng nhận của từng sản phẩm — tra cứu & tải về khi khách / cơ quan yêu cầu" />
      {error ? <ErrorBox error={error} onRetry={reload} /> : loading && !data ? <Loading /> : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Stat label="SP có hồ sơ công bố" value={`${productsActive.filter(p => withDecl.has(p.id)).length}/${productsActive.length}`} tone={productsActive.some(p => !withDecl.has(p.id)) ? 'amber' : 'green'} />
            <Stat label="Phiếu kiểm nghiệm" value={all.filter(d => d.docType === 'Phiếu kiểm nghiệm').length} />
            <Stat label="Sắp hết hiệu lực" value={all.filter(d => validityOf(d) === 'Sắp hết hiệu lực').length} hint={`Trong ${WARN_DAYS} ngày tới`} tone="amber" />
            <Stat label="Đã hết hiệu lực" value={all.filter(d => validityOf(d) === 'Hết hiệu lực').length} tone={all.some(d => validityOf(d) === 'Hết hiệu lực') ? 'red' : undefined} />
          </div>
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <Input value={search} onChange={e => setSearch(e.target.value)} placeholder="Tên SP, SKU, số công bố, số lô…" className="pl-9" />
            </div>
            <Select value={statusFilter} onChange={e => setStatusFilter(e.target.value)} className="sm:w-56">
              <option value="">Mọi tình trạng</option>
              {['Thiếu hồ sơ công bố', 'Có giấy tờ hết hiệu lực', 'Sắp hết hiệu lực', 'Chưa có phiếu kiểm nghiệm', 'Đầy đủ'].map(s => <option key={s}>{s}</option>)}
            </Select>
          </div>
          <Card>
            {rows.length === 0 ? <Empty text="Không có sản phẩm phù hợp" /> : (<>
              <MobileList rows={rows} keyOf={r => r.p.id} onSelect={r => setOpenProduct(r.p)} render={r => (
                <div className="space-y-1">
                  <div className="font-semibold text-slate-900">{r.p.name}</div>
                  <div className="text-xs text-slate-400">{r.p.sku} · {r.docs.length} giấy tờ</div>
                  <Badge tone={r.status.tone}>{r.status.label}</Badge>
                </div>
              )} />
              <Table desktopOnly>
                <thead className="border-b border-slate-100"><tr><Th>Sản phẩm</Th><Th>Hồ sơ công bố</Th><Th>Phiếu kiểm nghiệm</Th><Th>Tình trạng</Th><Th /></tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {rows.map(({ p, docs, status }) => {
                    const decl = docs.filter(d => d.docType === 'Hồ sơ công bố');
                    const coa = docs.filter(d => d.docType === 'Phiếu kiểm nghiệm');
                    return (
                      <tr key={p.id} className="hover:bg-slate-50 cursor-pointer" onClick={() => setOpenProduct(p)}>
                        <Td><div className="font-semibold text-slate-900">{p.name}</div><div className="text-xs text-slate-400">{p.sku}</div></Td>
                        <Td className="text-xs">{decl.length ? <>{decl[0].docNo || '(chưa ghi số)'}{decl[0].issuedDate ? ` · ${fmtDate(decl[0].issuedDate)}` : ''}{decl.length > 1 ? <span className="text-slate-400"> +{decl.length - 1}</span> : null}</> : <span className="text-slate-400">—</span>}</Td>
                        <Td className="text-xs">{coa.length ? <>{coa.length} phiếu{coa[0].lotNo ? ` · lô mới nhất ${coa[0].lotNo}` : ''}</> : <span className="text-slate-400">—</span>}</Td>
                        <Td><Badge tone={status.tone}>{status.label}</Badge></Td>
                        <Td className="text-right text-xs font-bold text-blue-600 whitespace-nowrap">{canEdit ? 'Xem / thêm' : 'Xem'}</Td>
                      </tr>
                    );
                  })}
                </tbody>
              </Table>
            </>)}
          </Card>
        </>
      )}
      {openProduct && data && (
        <ProductDocsDrawer product={openProduct} docs={data.docs.filter(d => d.productId === openProduct.id)} canEdit={canEdit}
          notify={notify} onClose={() => setOpenProduct(null)} onChanged={() => void reload()} />
      )}
    </div>
  );
}

function ProductDocsDrawer({ product, docs, canEdit, notify, onClose, onChanged }: {
  product: Product; docs: ProductDocument[]; canEdit: boolean; notify: (m: string) => void; onClose: () => void; onChanged: () => void;
}) {
  const [editing, setEditing] = useState<ProductDocument | 'new' | null>(null);
  const { busy, run } = useAction(notify);
  return (
    <Drawer open onClose={onClose} title={<span>{product.name} <span className="text-slate-400 font-normal text-sm">· {product.sku}</span></span>}
      actions={canEdit ? <Button onClick={() => setEditing('new')}><Plus className="w-4 h-4" /> Thêm hồ sơ</Button> : undefined}>
      {docs.length === 0 ? <Empty text="Chưa có hồ sơ nào cho sản phẩm này" action={canEdit && <Button onClick={() => setEditing('new')}>Thêm hồ sơ đầu tiên</Button>} /> : DOC_TYPES.filter(t => docs.some(d => d.docType === t)).map(t => (
        <Card key={t} title={t}>
          <ul className="divide-y divide-slate-100 px-4 pb-2">
            {docs.filter(d => d.docType === t).map(d => {
              const v = validityOf(d);
              return (
                <li key={d.id} className="py-3 text-sm space-y-1">
                  <div className="flex items-start gap-2">
                    <FileText className="w-4 h-4 mt-0.5 text-slate-400 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold">{d.docNo || '(chưa ghi số)'}{d.lotNo ? <span className="font-normal text-slate-500"> · lô {d.lotNo}</span> : null}</div>
                      <div className="text-xs text-slate-500">
                        {d.issuer ? `${d.issuer} · ` : ''}{d.issuedDate ? `cấp ${fmtDate(d.issuedDate)}` : 'chưa ghi ngày cấp'}{d.expiryDate ? ` · hiệu lực đến ${fmtDate(d.expiryDate)}` : ''}
                      </div>
                      {d.note && <div className="text-xs text-slate-600 mt-0.5">{d.note}</div>}
                    </div>
                    <Badge tone={VALIDITY_TONE[v]}>{v}</Badge>
                  </div>
                  <div className="flex flex-wrap gap-3 pl-6 text-xs">
                    {d.fileId ? <a href={apiClient.files.downloadUrl(d.fileId)} target="_blank" rel="noreferrer" className="flex items-center gap-1 font-bold text-blue-700 hover:underline"><ExternalLink className="w-3.5 h-3.5" />{d.filename || 'Mở file'}</a> : <span className="text-slate-400">Chưa đính kèm file</span>}
                    {canEdit && <button onClick={() => setEditing(d)} className="flex items-center gap-1 text-slate-500 hover:text-blue-600 cursor-pointer"><Pencil className="w-3.5 h-3.5" />Sửa</button>}
                    {canEdit && <button disabled={busy} onClick={async () => {
                      if (!confirm(`Xoá ${d.docType} ${d.docNo || ''}? File đính kèm cũng bị xoá.`)) return;
                      const r = await run(() => crm.productDocs.remove(d.id), 'Đã xoá hồ sơ');
                      if (r) onChanged();
                    }} className="flex items-center gap-1 text-slate-500 hover:text-rose-600 cursor-pointer"><Trash2 className="w-3.5 h-3.5" />Xoá</button>}
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
      ))}
      {editing && <DocFormModal product={product} editing={editing === 'new' ? null : editing} notify={notify} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); onChanged(); }} />}
    </Drawer>
  );
}

function DocFormModal({ product, editing, notify, onClose, onSaved }: {
  product: Product; editing: ProductDocument | null; notify: (m: string) => void; onClose: () => void; onSaved: () => void;
}) {
  const [d, setD] = useState<Partial<ProductDocument>>(editing ? { ...editing } : { docType: 'Hồ sơ công bố' });
  const [file, setFile] = useState<File | null>(null);
  const { busy, run } = useAction(notify);
  const set = <K extends keyof ProductDocument>(k: K, v: ProductDocument[K]) => setD(p => ({ ...p, [k]: v }));
  const save = async () => {
    if (!editing && !file) return notify('Đính kèm file hồ sơ (PDF hoặc ảnh chụp)');
    const r = await run(async () => {
      let fileFields: Partial<ProductDocument> = {};
      if (file) {
        const up = await apiClient.files.upload('product', product.id, file);
        fileFields = { fileId: up.id, filename: up.filename };
      }
      const payload = {
        productId: product.id, docType: d.docType, docNo: d.docNo, lotNo: d.lotNo, issuer: d.issuer,
        issuedDate: d.issuedDate, expiryDate: d.expiryDate, note: d.note, ...fileFields,
      };
      return editing ? crm.productDocs.update(editing.id, payload) : crm.productDocs.create(payload);
    }, editing ? 'Đã cập nhật hồ sơ' : 'Đã thêm hồ sơ');
    if (r) onSaved();
  };
  return (
    <Modal open onClose={onClose} title={editing ? `Sửa ${editing.docType}` : `Thêm hồ sơ · ${product.sku}`}
      footer={<><Button variant="secondary" onClick={onClose}>Huỷ</Button><Button disabled={busy} onClick={save}>Lưu</Button></>}>
      <div className="space-y-3">
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label="Loại hồ sơ" required><Select value={d.docType} onChange={e => set('docType', e.target.value as ProductDocument['docType'])}>{DOC_TYPES.map(t => <option key={t}>{t}</option>)}</Select></Field>
          <Field label={d.docType === 'Phiếu kiểm nghiệm' ? 'Số phiếu' : 'Số công bố / số giấy'}><Input value={d.docNo || ''} onChange={e => set('docNo', e.target.value)} /></Field>
          {d.docType === 'Phiếu kiểm nghiệm' && <Field label="Số lô kiểm nghiệm"><Input value={d.lotNo || ''} onChange={e => set('lotNo', e.target.value)} /></Field>}
          <Field label={d.docType === 'Phiếu kiểm nghiệm' ? 'Đơn vị kiểm nghiệm' : 'Cơ quan tiếp nhận / cấp'}><Input value={d.issuer || ''} onChange={e => set('issuer', e.target.value)} /></Field>
          <Field label="Ngày cấp / ngày ký"><Input type="date" value={d.issuedDate || ''} onChange={e => set('issuedDate', e.target.value)} /></Field>
          <Field label="Hiệu lực đến" hint="Để trống nếu không có thời hạn"><Input type="date" value={d.expiryDate || ''} onChange={e => set('expiryDate', e.target.value)} /></Field>
        </div>
        <Field label={editing ? 'Thay file (tuỳ chọn)' : 'File hồ sơ'} required={!editing} hint="PDF hoặc ảnh chụp, tối đa 15MB">
          <input type="file" accept="application/pdf,image/*" onChange={e => setFile(e.target.files?.[0] || null)} className="block w-full text-sm" />
          {editing?.filename && !file && <div className="text-xs text-slate-500 mt-1">Đang dùng: {editing.filename}</div>}
        </Field>
        <Field label="Ghi chú"><Textarea rows={2} value={d.note || ''} onChange={e => set('note', e.target.value)} /></Field>
      </div>
    </Modal>
  );
}
