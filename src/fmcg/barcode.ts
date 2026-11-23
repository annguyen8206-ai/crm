// Barcode → product lookup, shared by every screen with a scan box.
// Pure: no React, so it is unit-tested directly.

export interface Scannable { id: string; sku: string; barcode?: string; status?: string }

/** Barcodes compare as digits without leading zeros: UPC-A (12) and EAN-13 "0…" are the same code. */
export function normalizeCode(code: string): string {
  const c = String(code || '').trim().replace(/\s+/g, '');
  return /^\d+$/.test(c) ? c.replace(/^0+(?=\d)/, '') : c.toUpperCase();
}

/**
 * Find the product a scanned / typed code belongs to: barcode first, then SKU.
 * Archived products are only matched when nothing else is.
 */
export function findProductByCode<T extends Scannable>(products: T[], code: string): T | undefined {
  const n = normalizeCode(code);
  if (!n) return undefined;
  const live = (p: T) => p.status !== 'Ngừng bán';
  const byBarcode = products.filter(p => p.barcode && normalizeCode(p.barcode) === n);
  const bySku = products.filter(p => p.sku && p.sku.toUpperCase() === String(code).trim().toUpperCase());
  return byBarcode.find(live) || bySku.find(live) || byBarcode[0] || bySku[0];
}
