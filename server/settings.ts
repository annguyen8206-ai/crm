import { pool } from './database';
import { encryptSecret, decryptSecret } from './crypto';

/**
 * Runtime-editable integration settings.
 *
 * Stored in a dedicated `app_settings` table (NOT the JSONB snapshot / history),
 * loaded on boot and applied ON TOP OF `process.env` — so a value entered in the
 * admin UI wins over the same key in `.env`. Clearing a field in the UI removes
 * the row and the original `.env` value (captured at boot) is restored.
 *
 * Only integration keys are editable here; core infra (DATABASE_URL, JWT_SECRET,
 * AUTH_BOOTSTRAP_*, NODE_ENV, DATABASE_SSL) is deliberately NOT in the registry.
 */

export type SettingField = { key: string; label: string; secret?: boolean; placeholder?: string };
export type SettingGroup = { id: string; title: string; hint?: string; fields: SettingField[] };

export const SETTING_GROUPS: SettingGroup[] = [
  {
    id: 'company', title: 'Thông tin công ty (bên bán)',
    hint: 'In trên phiếu kho, hoá đơn… và dùng khi đọc PO của khách: tên / MST của công ty mình (nhà cung cấp trên PO) không bao giờ bị nhận nhầm là khách hàng. Nhiều pháp nhân thì ghi thêm ở 2 ô "khác", cách nhau dấu ;',
    fields: [
      { key: 'COMPANY_NAME', label: 'Tên công ty', placeholder: 'Công ty Cổ phần Pure Global' },
      { key: 'COMPANY_TAX_CODE', label: 'Mã số thuế' },
      { key: 'COMPANY_ADDRESS', label: 'Địa chỉ' },
      { key: 'COMPANY_PHONE', label: 'Điện thoại' },
      { key: 'COMPANY_OTHER_NAMES', label: 'Tên pháp nhân khác (cách nhau ;)', placeholder: 'Công ty TNHH Sản xuất Thương mại Pure' },
      { key: 'COMPANY_OTHER_TAX_CODES', label: 'MST pháp nhân khác (cách nhau ;)' },
    ],
  },
  {
    id: 'fg_form', title: 'Phiếu xuất kho thành phẩm (mẫu QR04.003D)',
    hint: 'Phần đầu phiếu "Phiếu xuất kho kiêm lệnh xuất kho" in từ Kho → Xuất thành phẩm. Để trống = dùng giá trị mặc định (như mẫu đang in). Số phiếu: PXK + 6 chữ số, nối tiếp số lớn nhất đã có hoặc "Số phiếu bắt đầu".',
    fields: [
      { key: 'FG_FORM_CODE', label: 'Mã số biểu mẫu', placeholder: 'QR04.003D' },
      { key: 'FG_FORM_REVISION', label: 'Lần sửa đổi', placeholder: '00' },
      { key: 'FG_FORM_EFFECTIVE', label: 'Ngày hiệu lực', placeholder: '04.07.2025' },
      { key: 'FG_COMPANY_NAME', label: 'Tên đơn vị trên phiếu', placeholder: 'CHI NHÁNH CÔNG TY CỔ PHẦN PURE GLOBAL' },
      { key: 'FG_COMPANY_LINES', label: 'Địa chỉ (mỗi dòng cách nhau dấu ;)', placeholder: 'VPGD: …; Kho: …; Nhà máy: …' },
      { key: 'FG_COMPANY_EMAIL', label: 'Email', placeholder: 'info@mhkgroup.vn' },
      { key: 'FG_COMPANY_WEBSITE', label: 'Website', placeholder: 'pureiols.vn' },
      { key: 'FG_COMPANY_HOTLINE', label: 'Hotline', placeholder: '0785.249.131' },
      { key: 'FG_COMPANY_TAX_CODE', label: 'MST', placeholder: '0313991052' },
      { key: 'FG_PLACE', label: 'Nơi lập phiếu (dòng "…, ngày … tháng … năm …")', placeholder: 'Tân Long' },
      { key: 'FG_CODE_START', label: 'Số phiếu bắt đầu (phần số sau PXK)', placeholder: '26049' },
    ],
  },
  {
    id: 'zalo', title: 'Zalo OA & ZNS',
    hint: 'Dùng ZALO_OA_ACCESS_TOKEN (dán tay) HOẶC bộ APP_ID/SECRET/REFRESH_TOKEN (tự làm mới).',
    fields: [
      { key: 'ZALO_OA_ACCESS_TOKEN', label: 'OA Access Token', secret: true },
      { key: 'ZALO_APP_ID', label: 'App ID', secret: true },
      { key: 'ZALO_APP_SECRET', label: 'App Secret (đổi token)', secret: true },
      { key: 'ZALO_OA_SECRET_KEY', label: 'OA Secret Key (ký webhook — lấy ở trang Webhook)', secret: true },
      { key: 'ZALO_OA_REFRESH_TOKEN', label: 'OA Refresh Token', secret: true },
      { key: 'ZNS_TEMPLATE_OTP', label: 'Template ID — OTP' },
      { key: 'ZNS_OTP_PARAM', label: 'Tên tham số mã trong template', placeholder: 'otp' },
      { key: 'ZNS_TEMPLATE_APPOINTMENT_CONFIRMED', label: 'Template ID — Xác nhận lịch' },
      { key: 'ZNS_TEMPLATE_POST_VISIT_CARE', label: 'Template ID — Dặn dò sau khám' },
      { key: 'ZNS_TEMPLATE_AUTO_RECALL', label: 'Template ID — Nhắc tái khám' },
      { key: 'ZNS_TEMPLATE_HEALTH_FOLLOWUP', label: 'Template ID — Khảo sát sức khỏe' },
      { key: 'ZALO_WEBHOOK_DEBUG', label: 'Log gỡ lỗi chữ ký webhook Zalo (true/false)', placeholder: 'false' },
    ],
  },
  {
    id: 'zalo_notify', title: 'Gửi đơn hàng vào nhóm / cá nhân Zalo',
    hint: 'Zalo Bot: tạo bot tại bot.zaloplatforms.com, thêm bot vào nhóm (hoặc nhắn bot 1 lần) để có chat_id, rồi khai báo nhóm/người nhận trong màn hình "Gửi Zalo" của đơn. Hoặc dùng Webhook (n8n/Make) tự chuyển tin. Bỏ trống cả hai = sao chép & dán thủ công.',
    fields: [
      { key: 'ZALO_BOT_TOKEN', label: 'Zalo Bot Token', secret: true },
      { key: 'ZALO_BOT_API_BASE', label: 'Zalo Bot API URL', placeholder: 'https://bot-api.zaloplatforms.com' },
      { key: 'ZALO_NOTIFY_WEBHOOK_URL', label: 'Webhook URL (thay cho Bot)' },
      { key: 'ZALO_NOTIFY_WEBHOOK_TOKEN', label: 'Webhook Bearer token', secret: true },
    ],
  },
  {
    id: 'sms', title: 'SMS',
    hint: 'SMS_PROVIDER: twilio | esms | generic. Dùng làm fallback khi Zalo không gửi được.',
    fields: [
      { key: 'SMS_PROVIDER', label: 'Nhà cung cấp (twilio/esms/generic)', placeholder: 'esms' },
      { key: 'ESMS_API_KEY', label: 'eSMS API Key', secret: true },
      { key: 'ESMS_SECRET_KEY', label: 'eSMS Secret Key', secret: true },
      { key: 'ESMS_BRANDNAME', label: 'eSMS Brandname' },
      { key: 'TWILIO_ACCOUNT_SID', label: 'Twilio Account SID', secret: true },
      { key: 'TWILIO_AUTH_TOKEN', label: 'Twilio Auth Token', secret: true },
      { key: 'TWILIO_FROM', label: 'Twilio From' },
      { key: 'SMS_WEBHOOK_URL', label: 'Generic Webhook URL' },
      { key: 'SMS_WEBHOOK_TOKEN', label: 'Generic Webhook Bearer', secret: true },
    ],
  },
  {
    id: 'otp', title: 'OTP',
    fields: [
      { key: 'OTP_CHANNEL_ORDER', label: 'Thứ tự kênh', placeholder: 'zalo,sms,email' },
      { key: 'OTP_TTL_SECONDS', label: 'Hạn mã (giây)', placeholder: '300' },
      { key: 'OTP_LENGTH', label: 'Độ dài mã', placeholder: '6' },
      { key: 'OTP_DEV_ECHO', label: 'Trả mã trong response (true/false — chỉ dev)', placeholder: 'false' },
      { key: 'OTP_LOG_CODES', label: 'Ghi mã OTP vào log server (true/false — để đọc mã từ pm2 logs khi Zalo lỗi)', placeholder: 'false' },
    ],
  },
  {
    id: 'email', title: 'Email (SMTP)',
    fields: [
      { key: 'SMTP_HOST', label: 'SMTP Host' },
      { key: 'SMTP_PORT', label: 'SMTP Port', placeholder: '587' },
      { key: 'SMTP_SECURE', label: 'SMTP Secure (true nếu cổng 465)', placeholder: 'false' },
      { key: 'SMTP_USER', label: 'SMTP User' },
      { key: 'SMTP_PASS', label: 'SMTP Password', secret: true },
      { key: 'SMTP_FROM', label: 'From' },
    ],
  },
  {
    id: 'messaging', title: 'Facebook Messenger',
    fields: [
      { key: 'FACEBOOK_APP_SECRET', label: 'App Secret', secret: true },
      { key: 'FACEBOOK_PAGE_ACCESS_TOKEN', label: 'Page Access Token', secret: true },
      { key: 'FACEBOOK_VERIFY_TOKEN', label: 'Verify Token', secret: true },
    ],
  },
  {
    id: 'payments', title: 'Thanh toán / VietQR',
    fields: [
      { key: 'VIETQR_BANK_CODE', label: 'Mã ngân hàng', placeholder: 'MB' },
      { key: 'VIETQR_ACCOUNT_NUMBER', label: 'Số tài khoản' },
      { key: 'VIETQR_ACCOUNT_NAME', label: 'Tên tài khoản' },
      { key: 'PAYMENT_PROVIDER', label: 'Provider webhook (casso/sepay/generic)' },
      { key: 'PAYMENT_WEBHOOK_SECRET', label: 'Webhook Secret (tự đối soát)', secret: true },
    ],
  },
  {
    id: 'voip', title: 'Tổng đài (VoIP)',
    fields: [
      { key: 'VOIP_PROVIDER', label: 'Provider (stringee/generic)' },
      { key: 'STRINGEE_API_KEY_SID', label: 'Stringee API Key SID', secret: true },
      { key: 'STRINGEE_API_KEY_SECRET', label: 'Stringee API Key Secret', secret: true },
      { key: 'STRINGEE_FROM_NUMBER', label: 'Stringee From Number' },
      { key: 'STRINGEE_ANSWER_URL', label: 'Stringee Answer URL' },
      { key: 'VOIP_WEBHOOK_URL', label: 'Generic Webhook URL' },
      { key: 'VOIP_WEBHOOK_TOKEN', label: 'Generic Webhook Bearer', secret: true },
      { key: 'VOIP_WEBHOOK_SECRET', label: 'Inbound Webhook Secret (screen-pop)', secret: true },
    ],
  },
  {
    id: 'ai', title: 'AI (Gemini)',
    fields: [
      { key: 'AI_ENABLED', label: 'Bật AI (true/false)', placeholder: 'false' },
      { key: 'GEMINI_API_KEY', label: 'Gemini API Key', secret: true },
      { key: 'GEMINI_MODEL', label: 'Model đọc PO (PDF)', placeholder: 'gemini-2.5-flash' },
    ],
  },
  {
    id: 'app', title: 'Ứng dụng',
    fields: [
      { key: 'APP_URL', label: 'URL công khai (cho QR số thứ tự, webhook...)' },
      { key: 'REMINDER_ENABLED', label: 'Bật nhắc lịch tự động (true/false)', placeholder: 'false' },
      { key: 'DAILY_REPORT_ENABLED', label: 'Bật báo cáo cuối ngày (true/false)', placeholder: 'false' },
      { key: 'DAILY_REPORT_TO', label: 'Email nhận báo cáo (phân tách bằng dấu phẩy)' },
      { key: 'DAILY_REPORT_HOUR', label: 'Giờ gửi báo cáo (0-23)', placeholder: '18' },
    ],
  },
  {
    id: 'dicom', title: 'DICOM / Máy siêu âm',
    hint: 'Kết nối máy siêu âm qua Orthanc chạy tại phòng khám. Xem dicom-bridge/README.md.',
    fields: [
      { key: 'DICOM_DEPARTMENTS', label: 'Chuyên khoa sinh Worklist (phân tách bằng dấu phẩy)', placeholder: 'Siêu âm tim thai,Siêu âm tim nhi' },
      { key: 'DICOM_BRIDGE_SECRET', label: 'Khóa bí mật cho bridge tại phòng khám', secret: true },
      { key: 'ORTHANC_VIEWER_URL', label: 'URL xem ảnh (OHIF/Orthanc, cho bác sĩ)' },
    ],
  },
];

const EDITABLE_KEYS = new Set(SETTING_GROUPS.flatMap(g => g.fields.map(f => f.key)));
const SECRET_KEYS = new Set(SETTING_GROUPS.flatMap(g => g.fields.filter(f => f.secret).map(f => f.key)));

// Values entered in the UI, keyed by env-var name. Only non-empty values are kept.
const overlay = new Map<string, string>();
// `.env` values captured before any overlay was applied, so "clear in UI" can revert.
const originalEnv = new Map<string, string | undefined>();
let captured = false;

function captureOriginalEnv(): void {
  if (captured) return;
  for (const key of EDITABLE_KEYS) originalEnv.set(key, process.env[key]);
  captured = true;
}

function applyToProcessEnv(): void {
  for (const key of EDITABLE_KEYS) {
    if (overlay.has(key)) {
      process.env[key] = overlay.get(key)!;
    } else {
      const orig = originalEnv.get(key);
      if (orig === undefined) delete process.env[key];
      else process.env[key] = orig;
    }
  }
}

/** Create the table, load saved values and apply them over process.env. Safe with no DB. */
export async function initSettings(): Promise<void> {
  captureOriginalEnv();
  if (!pool) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  const rows = await pool.query<{ key: string; value: string }>('SELECT key, value FROM app_settings');
  overlay.clear();
  for (const r of rows.rows) {
    if (!EDITABLE_KEYS.has(r.key)) continue;
    const plain = SECRET_KEYS.has(r.key) ? decryptSecret(r.value) : r.value;
    if (plain !== '') overlay.set(r.key, plain);
  }
  applyToProcessEnv();
}

/**
 * Persist a patch of {key: value}. Empty string / null removes the override
 * (reverting to whatever `.env` had). Unknown keys are ignored.
 */
export async function saveSettings(patch: Record<string, unknown>): Promise<{ changed: string[] }> {
  captureOriginalEnv();
  const changed: string[] = [];
  for (const [key, raw] of Object.entries(patch)) {
    if (!EDITABLE_KEYS.has(key)) continue;
    const value = raw == null ? '' : String(raw).trim();
    if (value === '') {
      if (overlay.delete(key)) changed.push(key);
      if (pool) await pool.query('DELETE FROM app_settings WHERE key = $1', [key]);
    } else {
      if (overlay.get(key) !== value) changed.push(key);
      overlay.set(key, value);
      if (pool) {
        const stored = SECRET_KEYS.has(key) ? encryptSecret(value) : value;
        await pool.query(
          `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, NOW())
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
          [key, stored]
        );
      }
    }
  }
  applyToProcessEnv();
  return { changed };
}

/** Masked view for the admin UI: never returns raw secret values. */
export function describeSettings(): {
  groups: SettingGroup[];
  values: Record<string, { set: boolean; source: 'ui' | 'env' | 'none'; preview: string }>;
} {
  const values: Record<string, { set: boolean; source: 'ui' | 'env' | 'none'; preview: string }> = {};
  for (const key of EDITABLE_KEYS) {
    const inUi = overlay.has(key);
    const raw = inUi ? overlay.get(key)! : (originalEnv.get(key) ?? process.env[key] ?? '');
    const source: 'ui' | 'env' | 'none' = inUi ? 'ui' : raw ? 'env' : 'none';
    let preview = '';
    if (raw) {
      preview = SECRET_KEYS.has(key)
        ? (raw.length <= 4 ? '••••' : '••••' + raw.slice(-4))
        : raw;
    }
    values[key] = { set: Boolean(raw), source, preview };
  }
  return { groups: SETTING_GROUPS, values };
}
