/** Product name shown in OTP texts, emails and pages (APP_NAME overrides). */
export const APP_NAME = process.env.APP_NAME || 'Pure CRM';
/** Brand name used in customer-facing messages (BRAND_NAME overrides). */
export const BRAND_NAME = process.env.BRAND_NAME || 'Pure Essential Oils';
/** Seller details printed on delivery notes / invoices (COMPANY_* in .env). */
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
