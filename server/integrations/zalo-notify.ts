import type { DispatchResult, IntegrationStatus } from './types';
import type { OrderRecord } from '../commerce-types';

/**
 * Order notifications to Zalo chats (a staff group, a warehouse keeper, a manager).
 *
 * Zalo has no official API that posts into a group created by personal accounts,
 * nor one that messages an arbitrary personal account. What works:
 *
 *   1. Zalo Bot (bot.zaloplatforms.com) — ZALO_BOT_TOKEN. Add the bot to the group
 *      (or have the person chat with the bot once) to get its chat_id; the bot then
 *      posts with a Telegram-style sendMessage call.
 *   2. Webhook — ZALO_NOTIFY_WEBHOOK_URL: the CRM POSTs {chatId, kind, text} to a
 *      bridge you run (n8n / Make / an OA Group Message Framework integration).
 *   3. Neither configured → "simulated"; the UI offers copy-text + open Zalo so the
 *      user can paste it by hand (always works, on phone and desktop).
 *
 * Messages to the CUSTOMER go through the Zalo OA (customer must follow the OA and
 * have chatted with it) — see sendReply in ./messaging.
 */

export interface ZaloRecipient {
  id: string;
  name: string;              // "Nhóm Kho HCM", "Anh Minh – Thủ kho"
  kind: 'group' | 'person';
  chatId: string;            // Zalo Bot chat_id (group id / user id) or the id your webhook understands
  autoOnCreate?: boolean;    // send every new order here automatically
  active?: boolean;
}

const botBase = () => (process.env.ZALO_BOT_API_BASE || 'https://bot-api.zaloplatforms.com').replace(/\/$/, '');
export const zaloBotConfigured = () => !!process.env.ZALO_BOT_TOKEN;
export const zaloNotifyWebhookConfigured = () => !!process.env.ZALO_NOTIFY_WEBHOOK_URL;

export function zaloNotifyStatus(): IntegrationStatus {
  const live = zaloBotConfigured() || zaloNotifyWebhookConfigured();
  return {
    name: 'zalo-notify', configured: live, mode: live ? 'live' : 'simulated',
    provider: zaloBotConfigured() ? 'zalo-bot' : zaloNotifyWebhookConfigured() ? 'webhook' : 'none',
    detail: live ? undefined : 'Chưa cấu hình ZALO_BOT_TOKEN hoặc ZALO_NOTIFY_WEBHOOK_URL — dùng sao chép & dán thủ công',
  };
}

const MAX_TEXT = 1900;

/** Message time from the API: seconds or milliseconds; now when missing. */
const stampMs = (v: unknown) => { const n = Number(v); return !n ? Date.now() : n < 1e12 ? n * 1000 : n; };

/** A chat the bot has heard from — where its chat_id comes from (group or person). */
export interface SeenChat { chatId: string; kind: 'group' | 'person'; title: string; lastText?: string; at: string }

/**
 * Pull new messages the bot received (getUpdates) and return the chats they came
 * from, so staff can pick a group without copying chat_id by hand. Accepts both a
 * single update and a list in `result`, as the API returns one shape or the other.
 * getUpdates is refused while a webhook is set — the error says so.
 */
export async function fetchZaloBotChats(): Promise<{ ok: true; chats: SeenChat[] } | { ok: false; error: string }> {
  if (!zaloBotConfigured()) return { ok: false, error: 'Chưa cấu hình Zalo Bot Token (Cài đặt → Gửi đơn hàng vào nhóm / cá nhân Zalo)' };
  try {
    const res = await fetch(`${botBase()}/bot${process.env.ZALO_BOT_TOKEN}/getUpdates`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ timeout: 1 }),
      signal: AbortSignal.timeout(15_000),
    });
    const json: any = await res.json().catch(() => ({}));
    if (!res.ok || json.ok === false) return { ok: false, error: json.description || json.message || `Zalo Bot trả về HTTP ${res.status}` };
    const updates: any[] = Array.isArray(json.result) ? json.result : json.result ? [json.result] : [];
    const chats = new Map<string, SeenChat>();
    for (const u of updates) {
      const m = u?.message || u;
      const chat = m?.chat;
      if (!chat?.id) continue;
      const group = String(chat.chat_type || '').toUpperCase() === 'GROUP';
      chats.set(String(chat.id), {
        chatId: String(chat.id), kind: group ? 'group' : 'person',
        title: String(chat.title || chat.name || (group ? '' : m?.from?.display_name || m?.from?.name) || (group ? 'Nhóm Zalo' : 'Người dùng Zalo')).slice(0, 100),
        lastText: m?.text ? String(m.text).slice(0, 80) : undefined,
        at: new Date(stampMs(m?.date)).toISOString(),
      });
    }
    return { ok: true, chats: [...chats.values()] };
  } catch (e: any) {
    return { ok: false, error: e.name === 'TimeoutError' ? 'Zalo Bot không phản hồi' : e.message };
  }
}

export async function sendToZaloChat(r: Pick<ZaloRecipient, 'chatId' | 'kind' | 'name'>, text: string): Promise<DispatchResult> {
  const body = text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text;
  if (zaloBotConfigured()) {
    try {
      const res = await fetch(`${botBase()}/bot${process.env.ZALO_BOT_TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: r.chatId, text: body }),
      });
      const json: any = await res.json().catch(() => ({}));
      if (res.ok && json.ok !== false) return { ok: true, mode: 'live', provider: 'zalo-bot', ref: json.result?.message_id, raw: json };
      return { ok: false, mode: 'live', provider: 'zalo-bot', error: json.description || json.message || `HTTP ${res.status}`, raw: json };
    } catch (e: any) {
      return { ok: false, mode: 'live', provider: 'zalo-bot', error: e.message };
    }
  }
  if (zaloNotifyWebhookConfigured()) {
    try {
      const res = await fetch(process.env.ZALO_NOTIFY_WEBHOOK_URL!, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(process.env.ZALO_NOTIFY_WEBHOOK_TOKEN ? { Authorization: `Bearer ${process.env.ZALO_NOTIFY_WEBHOOK_TOKEN}` } : {}),
        },
        body: JSON.stringify({ chatId: r.chatId, kind: r.kind, name: r.name, text: body }),
      });
      if (res.ok) return { ok: true, mode: 'live', provider: 'webhook' };
      return { ok: false, mode: 'live', provider: 'webhook', error: `Webhook trả về HTTP ${res.status}` };
    } catch (e: any) {
      return { ok: false, mode: 'live', provider: 'webhook', error: e.message };
    }
  }
  console.log(`[zalo-notify:simulated] → ${r.name} (${r.chatId}): ${body.split('\n')[0]}`);
  return { ok: true, mode: 'simulated', provider: 'none' };
}

const d = (ymd?: string) => (ymd ? ymd.slice(0, 10).split('-').reverse().join('/') : '');
const money = (n: number) => `${Math.round(n || 0).toLocaleString('vi-VN')}đ`;

/** Plain-text order summary for a Zalo chat. `withPrices: false` for warehouse / delivery staff. */
export function orderZaloText(o: OrderRecord, opts: { withPrices?: boolean; warehouseName?: string } = {}): string {
  const withPrices = opts.withPrices !== false;
  const lines = [
    `🧾 ĐƠN HÀNG ${o.code}${o.status === 'Chờ duyệt' ? ' (chờ duyệt)' : ''}`,
    `Khách: ${o.customerName} – ${o.customerPhone}`,
    o.poNumber ? `PO: ${o.poNumber}${o.poDate ? ` · ngày đặt ${d(o.poDate)}` : ''}` : '',
    o.deliveryAddress ? `Giao đến: ${o.deliveryAddress}` : '',
    o.expectedDeliveryDate ? `Ngày giao dự kiến: ${d(o.expectedDeliveryDate)}` : '',
    opts.warehouseName ? `Xuất từ: ${opts.warehouseName}` : '',
    '— Hàng hoá —',
    ...o.items.map((i, n) => {
      const short = i.requestedQty && i.requestedQty > i.quantity ? ` (PO ${i.requestedQty}, thiếu ${i.requestedQty - i.quantity})` : '';
      return `${n + 1}. ${i.isGift ? '🎁 ' : ''}${i.name} [${i.sku}] × ${i.quantity} ${i.unit}${short}${withPrices && !i.isGift ? ` = ${money(i.lineTotal)}` : ''}`;
    }),
    withPrices ? `Tổng cộng: ${money(o.total)} · ${o.paymentStatus}` : '',
    o.salesRep ? `NV phụ trách: ${o.salesRep}` : '',
    o.notes ? `Ghi chú: ${o.notes}` : '',
  ];
  return lines.filter(Boolean).join('\n');
}
