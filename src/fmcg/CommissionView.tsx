import React, { useState } from 'react';
import { Settings2, Plus, Trash2, Wallet } from 'lucide-react';
import { crm, type CommissionPolicy, type CommissionRow } from './api';
import {
  PageHeader, Card, Tabs, Input, Select, Button, Badge, Loading, ErrorBox, Empty, Modal, Field, Stat, MoneyInput,
  Table, MobileList, Th, Td, useLoad, useAction, vnd, shortVnd, fmtDate, fmtDateTime, today, type ViewProps, type Tone,
} from './ui';

const STATE_TONE: Record<CommissionRow['state'], Tone> = { 'Chờ thanh toán đủ': 'slate', 'Đã ghi nhận': 'green', 'Đã chi': 'blue' };

function policyText(p: CommissionPolicy): string {
  const tiers = p.tiers.map(t => `${t.from ? `từ ${shortVnd(t.from)}` : 'dưới mốc đầu'}: ${t.rate}%`).join(' · ');
  return `${p.basis === 'month' ? 'Theo tổng doanh số tháng của nhân viên' : 'Theo giá trị từng đơn'} (${p.base === 'goods' ? 'tiền hàng, không tính phí giao' : 'tổng tiền đơn'}) — ${tiers}`;
}

export function CommissionView({ notify, can, refreshKey }: ViewProps) {
  const [month, setMonth] = useState(today().slice(0, 7));
  const [tab, setTab] = useState<'earned' | 'pending'>('earned');
  const [rep, setRep] = useState('');
  const [policyOpen, setPolicyOpen] = useState(false);
  const [payFor, setPayFor] = useState<{ salesRep: string; amount: number } | null>(null);
  const { data, error, loading, reload } = useLoad(() => crm.commission.report(month), [refreshKey, month]);
  const isAdminUser = can('canAdminister');
  const canPay = can('canApproveOrders') && can('canViewFinancialBI');

  const rows = (data?.rows || []).filter(r => (!rep || r.salesRep === rep) && (tab === 'pending' ? r.state === 'Chờ thanh toán đủ' : r.state !== 'Chờ thanh toán đủ'));
  const totals = (data?.byRep || []).filter(r => !rep || r.salesRep === rep).reduce(
    (a, r) => ({ earned: a.earned + r.earned, paidOut: a.paidOut + r.paidOut, unpaid: a.unpaid + r.unpaid, pending: a.pending + r.pendingEstimate, base: a.base + r.earnedBase }),
    { earned: 0, paidOut: 0, unpaid: 0, pending: 0, base: 0 });

  return (
    <div className="space-y-4">
      <PageHeader title="Hoa hồng bán hàng" subtitle="Hoa hồng theo chính sách công ty trên doanh số đơn hàng — chỉ ghi nhận khi đơn đã thanh toán đủ 100%"
        actions={<>
          <Input type="month" value={month} onChange={e => setMonth(e.target.value || today().slice(0, 7))} className="w-40" aria-label="Tháng" />
          {isAdminUser && <Button variant="secondary" onClick={() => setPolicyOpen(true)}><Settings2 className="w-4 h-4" /> Chính sách</Button>}
        </>} />
      {error ? <ErrorBox error={error} onRetry={reload} /> : loading && !data ? <Loading /> : data && (
        <>
          <div className="text-xs text-slate-600 bg-white border border-slate-200 rounded-xl px-3 py-2">
            <b>Chính sách:</b> {policyText(data.policy)}. Đơn huỷ / trả hàng không tính; trả một phần thì tính trên giá trị còn lại.
            {data.policy.note ? <span className="text-slate-400"> {data.policy.note}</span> : null}
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Stat label={`Hoa hồng ghi nhận T${month.slice(5)}`} value={shortVnd(totals.earned)} hint={`Trên doanh số ${shortVnd(totals.base)}`} tone="green" />
            <Stat label="Đã chi" value={shortVnd(totals.paidOut)} />
            <Stat label="Chờ chi" value={shortVnd(totals.unpaid)} tone={totals.unpaid ? 'amber' : undefined} />
            <Stat label="Dự kiến (đơn chưa thanh toán đủ)" value={shortVnd(totals.pending)} hint="Ghi nhận khi khách trả đủ 100%" />
          </div>

          {data.scope === 'all' && (
            <Card title="Theo nhân viên">
              {data.byRep.length === 0 ? <Empty text="Chưa có hoa hồng trong tháng" /> : (
                <Table>
                  <thead className="border-b border-slate-100"><tr><Th>Nhân viên</Th><Th className="text-right">Doanh số đã thu đủ</Th>{data.policy.basis === 'month' && <Th className="text-right">Bậc</Th>}<Th className="text-right">Hoa hồng</Th><Th className="text-right">Đã chi</Th><Th className="text-right">Chờ chi</Th><Th className="text-right">Dự kiến</Th><Th /></tr></thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.byRep.map(r => (
                      <tr key={r.salesRep} className={`hover:bg-slate-50 cursor-pointer ${rep === r.salesRep ? 'bg-blue-50/60' : ''}`} onClick={() => setRep(rep === r.salesRep ? '' : r.salesRep)}>
                        <Td className="font-semibold">{r.salesRep}</Td>
                        <Td className="text-right tabular-nums">{vnd(r.earnedBase)}</Td>
                        {data.policy.basis === 'month' && <Td className="text-right tabular-nums">{r.rate ?? 0}%</Td>}
                        <Td className="text-right tabular-nums font-semibold">{vnd(r.earned)}</Td>
                        <Td className="text-right tabular-nums">{vnd(r.paidOut)}</Td>
                        <Td className={`text-right tabular-nums ${r.unpaid ? 'text-amber-700 font-semibold' : 'text-slate-400'}`}>{vnd(r.unpaid)}</Td>
                        <Td className="text-right tabular-nums text-slate-500">{vnd(r.pendingEstimate)}<div className="text-[11px]">{r.pendingOrders} đơn</div></Td>
                        <Td className="text-right">{canPay && r.unpaid > 0 && <Button variant="secondary" onClick={e => { e.stopPropagation(); setPayFor({ salesRep: r.salesRep, amount: r.unpaid }); }}><Wallet className="w-4 h-4" /> Chi</Button>}</Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </Card>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Tabs value={tab} onChange={setTab} items={[{ id: 'earned', label: 'Đã ghi nhận' }, { id: 'pending', label: 'Chờ thanh toán đủ' }]} />
            {data.scope === 'all' && (
              <Select value={rep} onChange={e => setRep(e.target.value)} className="sm:w-56 ml-auto">
                <option value="">Tất cả nhân viên</option>
                {[...new Set(data.rows.map(r => r.salesRep))].map(n => <option key={n}>{n}</option>)}
              </Select>
            )}
          </div>
          <Card>
            {rows.length === 0 ? <Empty text={tab === 'pending' ? 'Không có đơn nào đang chờ thanh toán đủ' : 'Chưa có hoa hồng ghi nhận trong tháng'} /> : (<>
              <MobileList rows={rows} keyOf={r => r.orderId} render={r => (
                <div className="space-y-1 text-sm">
                  <div className="flex justify-between gap-2"><b>{r.code}</b><span className="tabular-nums font-bold">{r.state === 'Chờ thanh toán đủ' ? <span className="text-slate-400">~{vnd(r.estimate)}</span> : vnd(r.amount)}</span></div>
                  <div className="text-xs text-slate-500">{r.customerName} · {r.salesRep} · {vnd(r.base)} × {r.rate}%</div>
                  <PaidBar pct={r.paidPct} /> <Badge tone={STATE_TONE[r.state]}>{r.state}</Badge>
                </div>
              )} />
              <Table desktopOnly>
                <thead className="border-b border-slate-100"><tr><Th>Đơn</Th><Th>Khách hàng</Th>{data.scope === 'all' && <Th>NV</Th>}<Th className="text-right">Doanh số tính HH</Th><Th>Đã thanh toán</Th><Th className="text-right">Tỷ lệ</Th><Th className="text-right">Hoa hồng</Th><Th>Trạng thái</Th></tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {rows.map(r => (
                    <tr key={r.orderId}>
                      <Td><div className="font-semibold whitespace-nowrap">{r.code}</div><div className="text-xs text-slate-400">{fmtDate(r.createdAt)}</div></Td>
                      <Td className="max-w-56 truncate">{r.customerName}</Td>
                      {data.scope === 'all' && <Td className="text-xs">{r.salesRep}</Td>}
                      <Td className="text-right tabular-nums">{vnd(r.base)}</Td>
                      <Td className="w-40"><PaidBar pct={r.paidPct} />{r.earnedAt && <div className="text-[11px] text-slate-400">Đủ lúc {fmtDateTime(r.earnedAt)}</div>}</Td>
                      <Td className={`text-right tabular-nums ${r.state === 'Chờ thanh toán đủ' ? 'text-slate-400' : 'font-semibold'}`}>{r.rate}%</Td>
                      <Td className="text-right tabular-nums">{r.state === 'Chờ thanh toán đủ' ? <span className="text-slate-400" title="Dự kiến — ghi nhận khi thanh toán đủ">~{vnd(r.estimate)}</span> : <b>{vnd(r.amount)}</b>}</Td>
                      <Td><Badge tone={STATE_TONE[r.state]}>{r.state}</Badge></Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </>)}
          </Card>

          {data.payouts.length > 0 && (
            <Card title={`Đã chi hoa hồng tháng ${month.slice(5)}/${month.slice(0, 4)}`}>
              <ul className="divide-y divide-slate-100 px-4 pb-2 text-sm">
                {data.payouts.map(p => (
                  <li key={p.id} className="py-2 flex justify-between gap-2">
                    <span>{p.salesRep} · {p.lines.length} đơn · {fmtDateTime(p.paidAt)} bởi {p.by}{p.note ? ` · ${p.note}` : ''}</span>
                    <b className="tabular-nums">{vnd(p.amount)}</b>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </>
      )}
      {policyOpen && data && <PolicyModal policy={data.policy} notify={notify} onClose={() => setPolicyOpen(false)} onSaved={() => { setPolicyOpen(false); void reload(); }} />}
      {payFor && <PayoutModal month={month} salesRep={payFor.salesRep} amount={payFor.amount} notify={notify} onClose={() => setPayFor(null)} onDone={() => { setPayFor(null); void reload(); }} />}
    </div>
  );
}

function PaidBar({ pct }: { pct: number }) {
  return (
    <div className="flex items-center gap-2">
      <div className="h-1.5 flex-1 rounded-full bg-slate-100 overflow-hidden"><div className={`h-full ${pct >= 100 ? 'bg-emerald-500' : 'bg-amber-400'}`} style={{ width: `${pct}%` }} /></div>
      <span className="text-[11px] tabular-nums text-slate-500 w-9 text-right">{pct}%</span>
    </div>
  );
}

function PolicyModal({ policy, notify, onClose, onSaved }: { policy: CommissionPolicy; notify: (m: string) => void; onClose: () => void; onSaved: () => void }) {
  const [p, setP] = useState<CommissionPolicy>({ ...policy, tiers: policy.tiers.map(t => ({ ...t })) });
  const { busy, run } = useAction(notify);
  const setTier = (i: number, patch: Partial<CommissionPolicy['tiers'][number]>) => setP(x => ({ ...x, tiers: x.tiers.map((t, j) => (j === i ? { ...t, ...patch } : t)) }));
  return (
    <Modal open onClose={onClose} title="Chính sách hoa hồng"
      footer={<><Button variant="secondary" onClick={onClose}>Huỷ</Button><Button disabled={busy} onClick={async () => { const r = await run(() => crm.commission.savePolicy(p), 'Đã lưu chính sách hoa hồng'); if (r) onSaved(); }}>Lưu</Button></>}>
      <div className="space-y-3">
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label="Xét bậc theo">
            <Select value={p.basis} onChange={e => setP(x => ({ ...x, basis: e.target.value as CommissionPolicy['basis'] }))}>
              <option value="order">Giá trị từng đơn hàng</option>
              <option value="month">Tổng doanh số tháng của nhân viên</option>
            </Select>
          </Field>
          <Field label="Doanh số tính hoa hồng">
            <Select value={p.base} onChange={e => setP(x => ({ ...x, base: e.target.value as CommissionPolicy['base'] }))}>
              <option value="goods">Tiền hàng (không tính phí giao)</option>
              <option value="total">Tổng tiền đơn</option>
            </Select>
          </Field>
        </div>
        <div className="border border-slate-200 rounded-xl p-3 space-y-2">
          <div className="text-xs font-bold text-slate-500 uppercase">Bậc hoa hồng</div>
          {p.tiers.map((t, i) => (
            <div key={i} className="grid grid-cols-[1fr_110px_auto] gap-2 items-end">
              <Field label={i === 0 ? 'Doanh số từ (đ)' : ''}><MoneyInput value={t.from} onChange={v => setTier(i, { from: v })} /></Field>
              <Field label={i === 0 ? 'Tỷ lệ %' : ''}><Input type="number" min={0} max={100} step={0.1} value={t.rate} onChange={e => setTier(i, { rate: Number(e.target.value) || 0 })} /></Field>
              <button onClick={() => setP(x => ({ ...x, tiers: x.tiers.filter((_, j) => j !== i) }))} disabled={p.tiers.length <= 1} className="p-2 mb-1 text-slate-400 hover:text-rose-600 disabled:opacity-30 cursor-pointer" aria-label="Xoá bậc"><Trash2 className="w-4 h-4" /></button>
            </div>
          ))}
          <Button variant="ghost" onClick={() => setP(x => ({ ...x, tiers: [...x.tiers, { from: (x.tiers[x.tiers.length - 1]?.from || 0) + 10_000_000, rate: 0 }] }))}><Plus className="w-4 h-4" /> Thêm bậc</Button>
        </div>
        <Field label="Ghi chú"><Input value={p.note || ''} onChange={e => setP(x => ({ ...x, note: e.target.value }))} /></Field>
        <p className="text-xs text-slate-500">Hoa hồng chỉ được ghi nhận khi đơn đã thanh toán đủ 100%. Đổi chính sách áp dụng cho các khoản chưa chi; khoản đã chi giữ nguyên số tiền lúc chi.</p>
      </div>
    </Modal>
  );
}

function PayoutModal({ month, salesRep, amount, notify, onClose, onDone }: { month: string; salesRep: string; amount: number; notify: (m: string) => void; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState('');
  const { busy, run } = useAction(notify);
  return (
    <Modal open onClose={onClose} title={`Chi hoa hồng · ${salesRep}`}
      footer={<><Button variant="secondary" onClick={onClose}>Huỷ</Button><Button disabled={busy} onClick={async () => { const r = await run(() => crm.commission.payout(salesRep, month, note || undefined), `Đã ghi nhận chi ${vnd(amount)}`); if (r) onDone(); }}>Xác nhận đã chi</Button></>}>
      <div className="space-y-3 text-sm">
        <p>Chi <b>{vnd(amount)}</b> hoa hồng tháng {month.slice(5)}/{month.slice(0, 4)} cho <b>{salesRep}</b> (các đơn đã thanh toán đủ, chưa chi).</p>
        <Field label="Ghi chú (số phiếu chi, kỳ lương…)"><Input value={note} onChange={e => setNote(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}
