import React, { useEffect, useState } from 'react';
import { Send, Copy, ExternalLink, Users, User, Settings2, Plus, Trash2, CheckCircle2, XCircle } from 'lucide-react';
import { crm, type Order, type ZaloInfo, type ZaloRecipient } from './api';
import { Modal, Button, Badge, Field, Input, Select, Textarea, Loading, ErrorBox, fmtDateTime, useAction } from './ui';

async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back */ }
  const ta = document.createElement('textarea');
  ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  const ok = document.execCommand('copy');
  ta.remove();
  return ok;
}

/**
 * Send an order to Zalo: a staff group / a person (Zalo Bot or webhook), the
 * customer (Zalo OA), or copy the text and paste it by hand in any Zalo chat.
 */
export function ZaloSendModal({ order, onClose, notify, can, onChanged }: {
  order: Order; onClose: () => void; notify: (m: string) => void; can: (p: string) => boolean; onChanged?: (o: Order) => void;
}) {
  const [info, setInfo] = useState<ZaloInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [hidePrices, setHidePrices] = useState(false);
  const [manage, setManage] = useState(false);
  const { busy, run } = useAction(notify);

  const load = () => crm.orders.zalo(order.id).then(r => { setInfo(r); setText(hidePrices ? r.textNoPrices : r.text); setError(null); }).catch(e => setError(e.message));
  useEffect(() => { void load(); }, [order.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (info) setText(hidePrices ? info.textNoPrices : info.text); }, [hidePrices]); // eslint-disable-line react-hooks/exhaustive-deps

  const after = (o: Order) => { onChanged?.(o); void load(); };

  const sendTo = async (r: ZaloRecipient) => {
    const res = await run(() => crm.orders.sendZalo(order.id, { recipientId: r.id, text }));
    if (res) { notify(res.mode === 'simulated' ? `Giả lập gửi "${r.name}" (chưa cấu hình Zalo Bot / webhook) — hãy dùng Sao chép & mở Zalo` : `Đã gửi đơn vào "${r.name}"`); after(res.order); }
  };
  const sendCustomerOa = async () => {
    const res = await run(() => crm.orders.sendZalo(order.id, { to: 'customer', text }));
    if (res) { notify(res.mode === 'simulated' ? 'Giả lập gửi Zalo OA (chưa kết nối OA thật)' : 'Đã gửi đơn cho khách qua Zalo OA'); after(res.order); }
  };
  /** Copy + open a Zalo chat; the user pastes. Logged so the order shows it was sent. */
  const copyAndOpen = async (target: string, url?: string) => {
    const ok = await copyText(text);
    notify(ok ? 'Đã sao chép nội dung đơn — dán (Ctrl+V / nhấn giữ → Dán) vào khung chat Zalo' : 'Không sao chép được — hãy bôi đen nội dung và sao chép tay');
    if (url) window.open(url, '_blank', 'noopener');
    if (ok) { const r = await crm.orders.sendZalo(order.id, { manual: true, target }).catch(() => null); if (r) after(r.order); }
  };

  return (
    <Modal open onClose={onClose} wide title={`Gửi đơn ${order.code} qua Zalo`}
      footer={<Button variant="secondary" onClick={onClose}>Đóng</Button>}>
      {error ? <ErrorBox error={error} onRetry={load} /> : !info ? <Loading /> : (
        <div className="space-y-4">
          <div>
            <div className="flex items-center justify-between mb-1">
              <span className="text-xs font-bold text-slate-500 uppercase">Nội dung gửi (sửa được)</span>
              <label className="text-xs flex items-center gap-1.5 text-slate-600"><input type="checkbox" checked={hidePrices} onChange={e => setHidePrices(e.target.checked)} />Ẩn giá (gửi kho / giao hàng)</label>
            </div>
            <Textarea rows={8} value={text} onChange={e => setText(e.target.value)} className="font-mono text-xs" />
          </div>

          <section className="border border-slate-200 rounded-xl p-3 space-y-2">
            <div className="flex items-center gap-2 font-bold text-sm"><Users className="w-4 h-4 text-blue-600" />Nhóm Zalo / nhân viên nội bộ
              <Badge tone={info.status.configured ? 'green' : 'slate'} className="ml-1">{info.status.configured ? (info.status.provider === 'zalo-bot' ? 'Zalo Bot' : 'Webhook') : 'Chưa kết nối — dán thủ công'}</Badge>
              {can('canApproveOrders') && <button onClick={() => setManage(m => !m)} className="ml-auto text-xs font-bold text-blue-600 flex items-center gap-1 cursor-pointer"><Settings2 className="w-3.5 h-3.5" />Danh sách nhận</button>}
            </div>
            {info.recipients.length === 0 && !manage && (
              <p className="text-xs text-slate-500">Chưa khai báo nhóm / người nhận.{can('canApproveOrders') ? ' Bấm "Danh sách nhận" để thêm (cần chat_id từ Zalo Bot).' : ' Nhờ Quản lý khai báo.'} Trong lúc chờ, dùng nút <b>Sao chép & mở Zalo</b> bên dưới để dán vào nhóm.</p>
            )}
            <div className="flex flex-wrap gap-2">
              {info.recipients.map(r => (
                <Button key={r.id} variant="secondary" disabled={busy} onClick={() => sendTo(r)}>
                  {r.kind === 'group' ? <Users className="w-4 h-4" /> : <User className="w-4 h-4" />}{r.name}{r.autoOnCreate ? <span className="text-[10px] text-emerald-700">· tự động</span> : null}
                </Button>
              ))}
              <Button variant="ghost" onClick={() => copyAndOpen('Nhóm Zalo (dán thủ công)', 'https://chat.zalo.me/')}><Copy className="w-4 h-4" />Sao chép & mở Zalo</Button>
            </div>
            {manage && <RecipientsEditor initial={info.recipients} notify={notify} onSaved={() => { setManage(false); void load(); }} />}
          </section>

          <section className="border border-slate-200 rounded-xl p-3 space-y-2">
            <div className="flex items-center gap-2 font-bold text-sm"><User className="w-4 h-4 text-blue-600" />Khách hàng: {order.customerName}</div>
            <div className="flex flex-wrap gap-2">
              {info.customer.oaFollower && <Button disabled={busy} onClick={sendCustomerOa}><Send className="w-4 h-4" />Gửi qua Zalo OA</Button>}
              {info.customer.zaloLink && <Button variant="secondary" onClick={() => copyAndOpen('Khách hàng (Zalo cá nhân)', info.customer.zaloLink)}><ExternalLink className="w-4 h-4" />Sao chép & mở Zalo của khách</Button>}
            </div>
            <p className="text-xs text-slate-500">
              {info.customer.oaFollower
                ? 'Khách đã nhắn Zalo OA của công ty — CRM gửi thẳng vào hội thoại OA.'
                : 'Khách chưa quan tâm / chưa nhắn Zalo OA nên CRM không tự gửi được vào Zalo cá nhân của khách (Zalo không cho phép). Bấm "Sao chép & mở Zalo của khách" rồi dán nội dung.'}
            </p>
          </section>

          {info.sends.length > 0 && (
            <div>
              <div className="text-xs font-bold text-slate-500 uppercase mb-1">Đã gửi</div>
              <ul className="text-xs space-y-1">
                {[...info.sends].reverse().map((s, i) => (
                  <li key={i} className="flex items-center gap-1.5">
                    {s.ok ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> : <XCircle className="w-3.5 h-3.5 text-rose-600" />}
                    {fmtDateTime(s.at)} · {s.target}{s.mode === 'simulated' ? ' (giả lập)' : s.mode === 'manual' ? ' (dán thủ công)' : ''}{s.by ? ` · ${s.by}` : ''}{s.error ? ` · ${s.error}` : ''}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

function RecipientsEditor({ initial, notify, onSaved }: { initial: ZaloRecipient[]; notify: (m: string) => void; onSaved: () => void }) {
  const [rows, setRows] = useState<ZaloRecipient[]>(initial);
  const [found, setFound] = useState<Awaited<ReturnType<typeof crm.zaloRecipients.discover>>['chats'] | null>(null);
  const { busy, run } = useAction(notify);
  const set = (i: number, patch: Partial<ZaloRecipient>) => setRows(rs => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const discover = async () => {
    const r = await run(() => crm.zaloRecipients.discover());
    if (!r) return;
    setFound(r.chats);
    if (!r.chats.length) notify('Chưa thấy tin nhắn nào — nhắn 1 tin trong nhóm có bot (hoặc nhắn trực tiếp cho bot) rồi bấm lại');
  };
  const add = (c: NonNullable<typeof found>[number]) => {
    if (rows.some(r => r.chatId === c.chatId)) return notify('Đã có trong danh sách');
    setRows(rs => [...rs, { id: '', name: c.title, kind: c.kind, chatId: c.chatId, active: true }]);
  };
  return (
    <div className="bg-slate-50 rounded-xl p-3 space-y-2">
      <p className="text-xs text-slate-500">Thêm Zalo Bot vào nhóm (hoặc người nhận nhắn bot 1 tin), nhắn 1 tin bất kỳ trong nhóm, rồi bấm <b>Dò chat_id</b> để chọn — không cần tự tìm mã. Đánh dấu <b>Tự động</b> để mọi đơn mới được gửi ngay vào đó.</p>
      {found && found.length > 0 && (
        <ul className="divide-y divide-slate-200 border border-slate-200 rounded-xl bg-white text-sm">
          {found.map(c => (
            <li key={c.chatId} className="px-3 py-2 flex items-center gap-2">
              {c.kind === 'group' ? <Users className="w-4 h-4 text-slate-400 shrink-0" /> : <User className="w-4 h-4 text-slate-400 shrink-0" />}
              <div className="min-w-0 flex-1"><div className="font-semibold truncate">{c.title}</div><div className="text-xs text-slate-500 truncate">{c.kind === 'group' ? 'Nhóm' : 'Cá nhân'} · {fmtDateTime(c.at)}{c.lastText ? ` · “${c.lastText}”` : ''}</div></div>
              {rows.some(r => r.chatId === c.chatId) ? <Badge tone="green">Đã thêm</Badge> : <Button variant="secondary" onClick={() => add(c)}><Plus className="w-4 h-4" />Thêm</Button>}
            </li>
          ))}
        </ul>
      )}
      {rows.map((r, i) => (
        <div key={r.id || i} className="grid grid-cols-[1fr_110px_1fr_auto_auto] gap-2 items-end">
          <Field label="Tên hiển thị"><Input value={r.name} onChange={e => set(i, { name: e.target.value })} placeholder="Nhóm Kho HCM" /></Field>
          <Field label="Loại"><Select value={r.kind} onChange={e => set(i, { kind: e.target.value as ZaloRecipient['kind'] })}><option value="group">Nhóm</option><option value="person">Cá nhân</option></Select></Field>
          <Field label="chat_id"><Input value={r.chatId} onChange={e => set(i, { chatId: e.target.value.trim() })} /></Field>
          <label className="text-xs flex items-center gap-1 pb-3"><input type="checkbox" checked={!!r.autoOnCreate} onChange={e => set(i, { autoOnCreate: e.target.checked })} />Tự động</label>
          <button onClick={() => setRows(rs => rs.filter((_, j) => j !== i))} className="p-2 mb-1 text-slate-400 hover:text-rose-600 cursor-pointer" aria-label="Xoá"><Trash2 className="w-4 h-4" /></button>
        </div>
      ))}
      <div className="flex gap-2">
        <Button variant="secondary" disabled={busy} onClick={discover}><Users className="w-4 h-4" />Dò chat_id</Button>
        <Button variant="ghost" onClick={() => setRows(rs => [...rs, { id: '', name: '', kind: 'group', chatId: '', active: true }])}><Plus className="w-4 h-4" />Nhập tay</Button>
        <Button className="ml-auto" disabled={busy} onClick={async () => {
          const r = await run(() => crm.zaloRecipients.save(rows.filter(x => x.chatId && x.name)), 'Đã lưu danh sách nhận Zalo');
          if (r) onSaved();
        }}>Lưu</Button>
      </div>
    </div>
  );
}
