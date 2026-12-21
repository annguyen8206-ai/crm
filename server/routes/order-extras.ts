import type { Express, Request } from 'express';
import express from 'express';
import { unlink } from 'node:fs/promises';
import { dbStore } from '../store';
import { requirePerm, hasPerm, isAdmin, roleKeyOf } from '../rbac';
import { canAccessBranch, scopeList } from '../branch-scope';
import { digitsOnly } from '../http-util';
import { pool, persistStore } from '../database';
import { emitChange } from '../events';
import { log } from '../logger';
import { sellableQty, warehouseList, MAIN_WAREHOUSE } from '../inventory';
import { parsePoPdf, type PoAlias, type PoLayout } from '../po-import';
import { ownIdentity } from '../brand';
import { sendToZaloChat, orderZaloText, zaloNotifyStatus, fetchZaloBotChats, type ZaloRecipient, type SeenChat } from '../integrations/zalo-notify';
import { sendReply, zaloConfigured } from '../integrations/messaging';
import {
  commissionReport, sanitizePolicy, DEFAULT_POLICY, type CommissionPolicy, type CommissionPayout,
} from '../commission';
import type { OrderRecord, ProductDocument, OrderZaloSend } from '../commerce-types';
import { PRODUCT_DOC_TYPES } from '../commerce-types';
import { dayOf } from '../dates';

const nowIso = () => new Date().toISOString();
const actor = (req: Request) => req.authUser?.name || 'Hệ thống';
const str = (v: unknown, max = 500) => (v == null ? undefined : String(v).trim().slice(0, max) || undefined);
const ymd = (v: unknown) => { const s = str(v, 10); return s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : undefined; };
const isRep = (req: Request) => roleKeyOf(req.authUser?.role) === 'sales_rep';
const uid = (p: string) => `${p}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const MAX_PO_BYTES = 15 * 1024 * 1024;

// ------------------------------------------------------------------ shared helpers

export const poAliases = () => ((dbStore.collections.poAliases ||= []) as PoAlias[]);

/** Remember "this PO wording = this product" so the next PO from the customer matches by itself. */
export function rememberPoAliases(customerId: string, input: unknown): void {
  if (!Array.isArray(input)) return;
  const list = poAliases();
  for (const a of input.slice(0, 200)) {
    const raw = str(a?.raw, 200);
    const productId = str(a?.productId, 80);
    if (!raw || !productId || !dbStore.products.some(p => p.id === productId)) continue;
    const i = list.findIndex(x => x.customerId === customerId && x.raw.toLowerCase() === raw.toLowerCase());
    if (i >= 0) list[i].productId = productId; else list.push({ customerId, raw, productId });
  }
  if (list.length > 5000) list.splice(0, list.length - 5000);
}

export const poLayouts = () => ((dbStore.collections.poLayouts ||= []) as PoLayout[]);

/**
 * Remember "a PO that looks like this (header words) = this customer", so the next PO in the
 * same format picks the customer by itself — works for any customer's layout, not only the
 * chains the reader knows. A customer keeps up to 5 layouts (branches, new templates).
 */
export function rememberPoLayout(customerId: string, input: unknown): void {
  if (!Array.isArray(input)) return;
  const tokens = [...new Set(input.slice(0, 200).map(t => String(t ?? '').toLowerCase()).filter(t => /^[a-z0-9]{3,40}$/.test(t)))];
  if (tokens.length < 3) return;
  const list = poLayouts();
  const set = new Set(tokens);
  const same = list.find(l => l.customerId === customerId
    && l.tokens.filter(x => set.has(x)).length / (set.size + l.tokens.length - l.tokens.filter(x => set.has(x)).length) >= 0.8);
  if (same) { same.tokens = tokens; same.count += 1; same.updatedAt = nowIso(); }
  else {
    list.push({ customerId, tokens, count: 1, updatedAt: nowIso() });
    const mine = list.filter(l => l.customerId === customerId);
    if (mine.length > 5) {
      const oldest = mine.reduce((a, b) => (a.updatedAt < b.updatedAt ? a : b));
      list.splice(list.indexOf(oldest), 1);
    }
  }
  if (list.length > 3000) list.splice(0, list.length - 3000);
}

export const zaloRecipients = () => ((dbStore.collections.zaloRecipients ||= []) as ZaloRecipient[]);

const warehouseName = (o: OrderRecord) => warehouseList(dbStore.collections).find(w => w.id === (o.warehouseId || MAIN_WAREHOUSE))?.name;

function logSend(o: OrderRecord, s: OrderZaloSend) {
  (o.zaloSends ||= []).push(s);
  if (o.zaloSends.length > 30) o.zaloSends.splice(0, o.zaloSends.length - 30);
}

/** Send a new order to every recipient marked "auto" (fire-and-forget after the order is saved). */
export function autoSendNewOrder(o: OrderRecord, by: string): void {
  const targets = zaloRecipients().filter(r => r.autoOnCreate && r.active !== false && r.chatId);
  if (!targets.length) return;
  void (async () => {
    for (const r of targets) {
      const res = await sendToZaloChat(r, orderZaloText(o, { warehouseName: warehouseName(o) }));
      logSend(o, { at: nowIso(), by, target: r.name, mode: res.mode, ok: res.ok, error: res.error });
    }
    await persistStore().catch(() => undefined);
    emitChange({ type: 'store', path: `/api/orders/${o.id}/zalo`, method: 'POST' });
  })().catch(e => log.warn('auto zalo send failed', { error: e.message, order: o.code }));
}

/** Customer's Zalo OA conversation, if they follow the OA and have chatted with it. */
function customerZaloConversation(customerId: string) {
  return dbStore.conversations.find(c => c.channel === 'zalo' && c.patientId === customerId);
}

function findOrderFor(req: Request): { o?: OrderRecord; error?: [number, string] } {
  const o = dbStore.orders.find(x => x.id === req.params.id);
  if (!o) return { error: [404, 'Không tìm thấy đơn hàng'] };
  if (!canAccessBranch(req, o.branchId)) return { error: [403, 'Đơn hàng thuộc chi nhánh khác'] };
  if (isRep(req) && o.salesRep !== actor(req) && o.createdBy !== actor(req)) return { error: [403, 'Đây không phải đơn của bạn'] };
  return { o };
}

const productDocs = () => ((dbStore.collections.productDocuments ||= []) as ProductDocument[]);
const canManageDocs = (req: Request) => hasPerm(req.authUser?.role, 'canManageProducts', 'canManageInventory');

const commissionPolicy = (): CommissionPolicy => ((dbStore.collections.commissionPolicy || [])[0] as CommissionPolicy) || DEFAULT_POLICY;
const commissionPayouts = () => ((dbStore.collections.commissionPayouts ||= []) as CommissionPayout[]);
/** Who sees everybody's commission (others only see their own). */
const seesAllCommission = (req: Request) => hasPerm(req.authUser?.role, 'canViewFinancialBI');

export function registerOrderExtraRoutes(app: Express): void {
  // ================================================================ PO import
  /** Read a customer PO (PDF bytes in the body) into a draft order. Nothing is saved. */
  app.post('/api/orders/parse-po', requirePerm('canManageOrders'),
    express.raw({ type: () => true, limit: MAX_PO_BYTES }), async (req, res) => {
      const buf: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (!buf.length) return res.status(400).json({ error: 'Chưa có tệp PDF' });
      if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') return res.status(415).json({ error: 'Tệp không phải PDF' });
      try {
        // Same customers the order form offers (active ones).
        const customers = scopeList(req, dbStore.customers, c => c.branchId).filter(c => c.status === 'Đang hoạt động');
        const products = dbStore.products.filter(p => p.status !== 'Ngừng bán');
        // We are the supplier on the PO: never take our own name / tax code as the customer.
        const draft = await parsePoPdf(new Uint8Array(buf), { customers, products, orders: dbStore.orders, aliases: poAliases(), own: ownIdentity(), layouts: poLayouts() });
        res.json({ draft });
      } catch (e: any) {
        log.error('parse po failed', { error: e.message });
        res.status(500).json({ error: 'Không đọc được PO — hãy nhập tay' });
      }
    });

  /**
   * Can the requested quantities ship in full? Sellable (non-expired) stock per line
   * in the shipping warehouse, plus what other warehouses hold.
   */
  app.post('/api/orders/stock-check', requirePerm('canManageOrders'), (req, res) => {
    const b = req.body || {};
    const c = dbStore.customers.find(x => x.id === b.customerId);
    const list = warehouseList(dbStore.collections).filter(w => w.active !== false);
    const wh = (b.warehouseId && list.find(w => w.id === String(b.warehouseId))?.id)
      || (c && list.find(w => w.branchId && w.branchId === c.branchId)?.id) || MAIN_WAREHOUSE;
    const want = new Map<string, number>();
    for (const l of Array.isArray(b.items) ? b.items.slice(0, 300) : []) {
      const q = Math.round(Number(l?.quantity) || 0);
      if (l?.productId && q > 0) want.set(String(l.productId), (want.get(String(l.productId)) || 0) + q);
    }
    const lines = [...want].map(([productId, requested]) => {
      const p = dbStore.products.find(x => x.id === productId);
      const available = sellableQty(dbStore, productId, undefined, wh);
      const everywhere = sellableQty(dbStore, productId);
      return { productId, sku: p?.sku, name: p?.name, unit: p?.unit, requested, available, short: Math.max(0, requested - available), otherWarehouses: Math.max(0, everywhere - available) };
    });
    const shortLines = lines.filter(l => l.short > 0);
    res.json({
      warehouseId: wh, warehouseName: list.find(w => w.id === wh)?.name || 'Kho chính',
      lines, full: shortLines.length === 0,
      summary: shortLines.length ? `Thiếu ${shortLines.length}/${lines.length} mặt hàng` : 'Đủ hàng giao toàn bộ',
    });
  });

  // ================================================================ Zalo
  app.get('/api/zalo-recipients', requirePerm('canManageOrders', 'canViewOrders'), (_req, res) => {
    res.json({ recipients: zaloRecipients(), status: zaloNotifyStatus() });
  });

  /**
   * Find chat_ids: groups / people who recently messaged the bot. Each message is
   * handed out by getUpdates only once, so every chat seen is remembered (newest first).
   */
  app.post('/api/zalo-recipients/discover', requirePerm('canApproveOrders', 'canAdminister'), async (_req, res) => {
    const r = await fetchZaloBotChats();
    if (r.ok === false) return res.status(400).json({ error: r.error });
    const seen = ((dbStore.collections.zaloSeenChats ||= []) as SeenChat[]);
    const merged = [...r.chats, ...seen.filter(s => !r.chats.some(c => c.chatId === s.chatId))].slice(0, 50);
    dbStore.collections.zaloSeenChats = merged;
    res.json({ chats: merged, fresh: r.chats.length });
  });

  app.put('/api/zalo-recipients', requirePerm('canApproveOrders', 'canAdminister'), (req, res) => {
    const items = Array.isArray(req.body?.items) ? req.body.items : null;
    if (!items) return res.status(400).json({ error: 'Thiếu danh sách' });
    const clean: ZaloRecipient[] = items.slice(0, 50).map((r: any) => ({
      id: str(r?.id, 80) || uid('zr'),
      name: str(r?.name, 100) || 'Không tên',
      kind: r?.kind === 'person' ? 'person' : 'group',
      chatId: str(r?.chatId, 120) || '',
      autoOnCreate: !!r?.autoOnCreate,
      active: r?.active !== false,
    })).filter((r: ZaloRecipient) => r.chatId);
    dbStore.collections.zaloRecipients = clean;
    res.json({ success: true, recipients: clean });
  });

  /** What can be sent for this order: the message text, recipients and the customer's Zalo options. */
  app.get('/api/orders/:id/zalo', requirePerm('canViewOrders'), (req, res) => {
    const { o, error } = findOrderFor(req);
    if (error) return res.status(error[0]).json({ error: error[1] });
    const conv = customerZaloConversation(o!.customerId);
    const phone = digitsOnly(o!.customerPhone).replace(/^84/, '0');
    res.json({
      text: orderZaloText(o!, { warehouseName: warehouseName(o!) }),
      textNoPrices: orderZaloText(o!, { warehouseName: warehouseName(o!), withPrices: false }),
      recipients: zaloRecipients().filter(r => r.active !== false),
      status: zaloNotifyStatus(),
      customer: {
        viaOa: !!conv && zaloConfigured(),
        oaFollower: !!conv,
        zaloLink: phone.length >= 9 ? `https://zalo.me/${phone}` : undefined,
      },
      sends: o!.zaloSends || [],
    });
  });

  /**
   * Send the order to Zalo. Body: { recipientId } (group / staff via Zalo Bot or webhook)
   * or { to: 'customer' } (Zalo OA chat), optional { text } to send an edited message,
   * or { manual: true, target } to just log that the user pasted it by hand.
   */
  app.post('/api/orders/:id/zalo', requirePerm('canManageOrders', 'canViewOrders'), async (req, res) => {
    const { o, error } = findOrderFor(req);
    if (error) return res.status(error[0]).json({ error: error[1] });
    const b = req.body || {};
    const text = str(b.text, 4000) || orderZaloText(o!, { warehouseName: warehouseName(o!) });
    if (b.manual) {
      logSend(o!, { at: nowIso(), by: actor(req), target: str(b.target, 100) || 'Zalo (dán thủ công)', mode: 'manual', ok: true });
      return res.json({ success: true, order: o });
    }
    if (b.to === 'customer') {
      const conv = customerZaloConversation(o!.customerId);
      if (!conv) return res.status(400).json({ error: 'Khách chưa quan tâm / chưa nhắn Zalo OA của công ty — dùng "Sao chép & mở Zalo" để gửi từ Zalo cá nhân' });
      const r = await sendReply('zalo', conv.externalUserId, text);
      const at = nowIso();
      dbStore.messages.push({
        id: uid('msg'), conversationId: conv.id, channel: 'zalo', direction: 'out', senderId: req.authUser?.id || 'staff',
        senderName: actor(req), text, attachments: [], status: r.ok ? (r.mode === 'live' ? 'sent' : 'simulated') : 'failed', at,
        externalMessageId: r.ref,
      });
      conv.lastMessageAt = at; conv.lastMessagePreview = text.slice(0, 120);
      logSend(o!, { at, by: actor(req), target: 'Khách hàng (Zalo OA)', mode: r.mode, ok: r.ok, error: r.error });
      if (!r.ok) return res.status(502).json({ error: `Zalo OA: ${r.error || 'gửi lỗi'}`, order: o });
      return res.json({ success: true, mode: r.mode, order: o });
    }
    const rcp = zaloRecipients().find(r => r.id === b.recipientId && r.active !== false);
    if (!rcp) return res.status(400).json({ error: 'Chọn nhóm / người nhận' });
    const r = await sendToZaloChat(rcp, text);
    logSend(o!, { at: nowIso(), by: actor(req), target: rcp.name, mode: r.mode, ok: r.ok, error: r.error });
    if (!r.ok) return res.status(502).json({ error: `Gửi Zalo lỗi: ${r.error || 'không rõ'}`, order: o });
    res.json({ success: true, mode: r.mode, order: o });
  });

  // ================================================================ product documents
  app.get('/api/product-documents', (req, res) => {
    const productId = str(req.query.productId, 80);
    const rows = productDocs().filter(d => !productId || d.productId === productId)
      .sort((a, b) => (b.issuedDate || b.createdAt).localeCompare(a.issuedDate || a.createdAt));
    res.json({ documents: rows });
  });

  const readDoc = (b: any, existing?: ProductDocument): Partial<ProductDocument> | { error: string } => {
    const productId = str(b.productId, 80) ?? existing?.productId;
    if (!productId || !dbStore.products.some(p => p.id === productId)) return { error: 'Chọn sản phẩm' };
    const docType = PRODUCT_DOC_TYPES.includes(b.docType) ? b.docType : existing?.docType;
    if (!docType) return { error: 'Chọn loại hồ sơ' };
    const issuedDate = ymd(b.issuedDate), expiryDate = ymd(b.expiryDate);
    if (issuedDate && expiryDate && expiryDate < issuedDate) return { error: 'Ngày hết hiệu lực trước ngày cấp' };
    return {
      productId, docType, docNo: str(b.docNo, 100), lotNo: str(b.lotNo, 60), issuer: str(b.issuer, 200),
      issuedDate, expiryDate, note: str(b.note, 1000),
      ...('fileId' in b ? { fileId: str(b.fileId, 80), filename: str(b.filename, 200) } : {}),
    };
  };

  app.post('/api/product-documents', (req, res) => {
    if (!canManageDocs(req)) return res.status(403).json({ error: 'Vai trò của bạn không được thêm hồ sơ sản phẩm' });
    const d = readDoc(req.body || {});
    if ('error' in d) return res.status(400).json({ error: d.error });
    const doc: ProductDocument = { ...(d as ProductDocument), id: uid('pdoc'), createdBy: actor(req), createdAt: nowIso() };
    productDocs().unshift(doc);
    res.status(201).json({ success: true, document: doc });
  });

  app.put('/api/product-documents/:id', (req, res) => {
    if (!canManageDocs(req)) return res.status(403).json({ error: 'Vai trò của bạn không được sửa hồ sơ sản phẩm' });
    const doc = productDocs().find(x => x.id === req.params.id);
    if (!doc) return res.status(404).json({ error: 'Không tìm thấy hồ sơ' });
    const d = readDoc(req.body || {}, doc);
    if ('error' in d) return res.status(400).json({ error: d.error });
    Object.assign(doc, d, { updatedAt: nowIso() });
    res.json({ success: true, document: doc });
  });

  app.delete('/api/product-documents/:id', async (req, res) => {
    if (!canManageDocs(req)) return res.status(403).json({ error: 'Vai trò của bạn không được xoá hồ sơ sản phẩm' });
    const list = productDocs();
    const i = list.findIndex(x => x.id === req.params.id);
    if (i < 0) return res.status(404).json({ error: 'Không tìm thấy hồ sơ' });
    const [doc] = list.splice(i, 1);
    // The scanned paper goes with the record.
    if (doc.fileId && pool) {
      try {
        const r = await pool.query('DELETE FROM file_attachments WHERE id = $1 RETURNING storage_path', [doc.fileId]);
        if (r.rowCount) await unlink(r.rows[0].storage_path).catch(() => undefined);
      } catch (e: any) { log.warn('product doc file delete failed', { error: e.message }); }
    }
    res.json({ success: true });
  });

  // ================================================================ commission
  app.get('/api/commission', requirePerm('canManageOrders', 'canViewFinancialBI'), (req, res) => {
    const month = /^\d{4}-\d{2}$/.test(String(req.query.month || '')) ? String(req.query.month) : dayOf(nowIso()).slice(0, 7);
    let orders = scopeList(req, dbStore.orders, o => o.branchId);
    const all = seesAllCommission(req);
    if (!all) orders = orders.filter(o => o.salesRep === actor(req));
    else if (req.query.salesRep) orders = orders.filter(o => o.salesRep === String(req.query.salesRep));
    const policy = commissionPolicy();
    const payouts = commissionPayouts().filter(p => all || p.salesRep === actor(req));
    res.json({ month, policy, scope: all ? 'all' : 'mine', ...commissionReport(orders, policy, payouts, month), payouts: payouts.filter(p => p.month === month) });
  });

  app.get('/api/commission/policy', requirePerm('canManageOrders', 'canViewFinancialBI'), (_req, res) => {
    res.json({ policy: commissionPolicy() });
  });

  app.put('/api/commission/policy', (req, res) => {
    if (!isAdmin(req.authUser?.role)) return res.status(403).json({ error: 'Chỉ Quản trị viên / Ban Giám đốc sửa chính sách hoa hồng' });
    const p = sanitizePolicy(req.body || {});
    if ('error' in p) return res.status(400).json({ error: p.error });
    const policy: CommissionPolicy = { ...p, updatedAt: nowIso(), updatedBy: actor(req) };
    dbStore.collections.commissionPolicy = [policy];
    res.json({ success: true, policy });
  });

  /** Accounting pays a rep's earned (not yet paid) commission for a month — amounts are frozen. */
  app.post('/api/commission/payouts', requirePerm('canApproveOrders'), (req, res) => {
    if (!seesAllCommission(req)) return res.status(403).json({ error: 'Vai trò của bạn không được chi hoa hồng' });
    const salesRep = str(req.body?.salesRep, 100);
    const month = /^\d{4}-\d{2}$/.test(String(req.body?.month || '')) ? String(req.body.month) : undefined;
    if (!salesRep || !month) return res.status(400).json({ error: 'Thiếu nhân viên hoặc tháng' });
    const orders = scopeList(req, dbStore.orders, o => o.branchId).filter(o => o.salesRep === salesRep);
    const report = commissionReport(orders, commissionPolicy(), commissionPayouts(), month);
    const due = report.rows.filter(r => r.state === 'Đã ghi nhận' && r.amount > 0);
    if (!due.length) return res.status(400).json({ error: 'Không có hoa hồng nào chờ chi trong tháng này' });
    const payout: CommissionPayout = {
      id: uid('cmp'), salesRep, month,
      amount: due.reduce((s, r) => s + r.amount, 0),
      lines: due.map(r => ({ orderId: r.orderId, code: r.code, base: r.base, rate: r.rate, amount: r.amount })),
      note: str(req.body?.note, 300), paidAt: nowIso(), by: actor(req),
    };
    commissionPayouts().unshift(payout);
    res.status(201).json({ success: true, payout });
  });
}
