/** Product name shown in OTP texts, emails and pages (APP_NAME overrides). */
export const APP_NAME = process.env.APP_NAME || 'Pure CRM';
/** Brand name used in customer-facing messages (BRAND_NAME overrides). */
export const BRAND_NAME = process.env.BRAND_NAME || 'Pure Essential Oils';
/** Seller details printed on delivery notes / invoices (COMPANY_* in .env). */
/** Every legal name / tax code of our own company (main + COMPANY_OTHER_*), for telling us apart from customers. */
export function ownIdentity(): { names: string[]; taxCodes: string[] } {
  const list = (...v: Array<string | undefined>) => v.flatMap(x => String(x || '').split(';')).map(s => s.trim()).filter(Boolean);
  return {
    names: list(process.env.COMPANY_NAME, process.env.COMPANY_OTHER_NAMES),
    taxCodes: list(process.env.COMPANY_TAX_CODE, process.env.COMPANY_OTHER_TAX_CODES),
  };
}

export function companyInfo() {
  return {
    name: process.env.COMPANY_NAME || BRAND_NAME,
    taxCode: process.env.COMPANY_TAX_CODE || '',
    address: process.env.COMPANY_ADDRESS || '',
    phone: process.env.COMPANY_PHONE || '',
    bankAccount: process.env.COMPANY_BANK_ACCOUNT || '',
  };
}
/**
 * Header of the finished-goods issue note (phiếu xuất kho kiêm lệnh xuất kho) — the factory's ISO form QR04.003D.
 * Every value can be changed in Cài đặt → "Phiếu xuất kho thành phẩm" when the form is revised.
 */
export function fgFormInfo() {
  const e = (k: string, d: string) => (process.env[k] ?? '').trim() || d;
  return {
    code: e('FG_FORM_CODE', 'QR04.003D'),
    revision: e('FG_FORM_REVISION', '00'),
    effective: e('FG_FORM_EFFECTIVE', '04.07.2025'),
    company: e('FG_COMPANY_NAME', 'CHI NHÁNH CÔNG TY CỔ PHẦN PURE GLOBAL'),
    lines: e('FG_COMPANY_LINES', 'VPGD: Số 5 Đường 105A Trịnh Quang Nghị, P. Bình Đông, TP. Hồ Chí Minh; Kho: Số 68 Trịnh Quang Nghị, Xã Bình Hưng, TP. Hồ Chí Minh; Nhà máy: Đường Quốc Lộ N2, Ấp 1, Xã Tân Long, Tỉnh Tây Ninh')
      .split(';').map(s => s.trim()).filter(Boolean),
    email: e('FG_COMPANY_EMAIL', 'info@mhkgroup.vn'),
    website: e('FG_COMPANY_WEBSITE', 'pureiols.vn'),
    hotline: e('FG_COMPANY_HOTLINE', '0785.249.131'),
    taxCode: e('FG_COMPANY_TAX_CODE', (process.env.COMPANY_TAX_CODE || '').trim() || '0313991052'),
    place: e('FG_PLACE', 'Tân Long'),
  };
}
export type FgFormInfo = ReturnType<typeof fgFormInfo>;
/** First PXK number to use when there is none yet higher (settings FG_CODE_START). */
export const fgCodeStart = () => Math.max(1, Math.floor(Number(process.env.FG_CODE_START) || 1));

/** ASCII form for SMS (no diacritics — avoids Unicode SMS splitting / cost). */
export const APP_NAME_ASCII = APP_NAME.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');
