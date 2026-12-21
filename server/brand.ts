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
/** ASCII form for SMS (no diacritics — avoids Unicode SMS splitting / cost). */
export const APP_NAME_ASCII = APP_NAME.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');
