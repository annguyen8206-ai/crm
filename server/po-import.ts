/**
 * Customer purchase order (PO) import: PDF → draft order.
 *
 * Two readers, same output:
 *   1. AI (Gemini) when AI_ENABLED=true + GEMINI_API_KEY — reads any layout,
 *      including scanned PDFs (images).
 *   2. Text — pulls the text layer out of the PDF (unpdf / pdf.js), rebuilds the
 *      table rows and matches them against OUR master data: customers by tax code
 *      / name, products by remembered alias, barcode, SKU or name.
 *
 * Whatever is read is only a DRAFT: the order form shows it for the user to
 * correct before anything is saved. Nothing here writes to the store.
 */
import type { CustomerRecord, OrderRecord, ProductRecord } from './commerce-types';
import { getAi } from './http-util';
import { log } from './logger';

export interface PoAlias { customerId?: string; raw: string; productId: string }

export interface PoRawLine { code?: string; name: string; unit?: string; quantity: number; unitPrice?: number }
export interface PoRaw {
  customerName?: string;
  customerTaxCode?: string;
  poNumber?: string;
  poDate?: string;           // YYYY-MM-DD
  deliveryDate?: string;     // YYYY-MM-DD
  deliveryAddress?: string;
  lines: PoRawLine[];
}

/** Master data a PO is matched against; `own` = our company (the supplier on the PO). */
export interface OwnCompany { names?: string[]; taxCodes?: string[] }
/**
 * A PO layout learned from an order: the words printed in the PO header (buyer name, address,
 * labels…) → the customer the user booked it under. Lets any customer's own PO format be
 * recognised from its second PO on, without code changes.
 */
export interface PoLayout { customerId: string; tokens: string[]; count: number; updatedAt: string }
export interface PoMatchData { customers: CustomerRecord[]; products: ProductRecord[]; aliases?: PoAlias[]; own?: OwnCompany; layouts?: PoLayout[] }

export interface PoDraftLine extends PoRawLine {
  productId?: string;
  /** How the product was recognised — shown so the user knows what to double-check. */
  matchedBy?: 'alias' | 'barcode' | 'sku' | 'name';
}
export interface PoDraft {
  source: 'ai' | 'text';
  poNumber?: string;
  poDate?: string;
  expectedDeliveryDate?: string;
  /** Where the buyer wants the goods (address / receiving warehouse), as printed. */
  deliveryAddress?: string;
  /** Retail chain recognised on the PO (shown when no customer record matched). */
  buyerHint?: string;
  /** Header words of this PO — sent back with the order so the layout is learned. */
  fingerprint?: string[];
  customer: { raw?: string; taxCode?: string; matchedId?: string; candidates: Array<{ id: string; name: string; code: string; score: number }> };
  lines: PoDraftLine[];
  duplicateOf?: { orderId: string; code: string };
  warnings: string[];
}

// ------------------------------------------------------------------ text helpers

/** Lower-case, no Vietnamese diacritics, single spaces — for fuzzy comparisons. */
export function norm(s: string | undefined): string {
  return String(s || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd').replace(/Đ/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}
const tokens = (s: string) => norm(s).split(' ').filter(t => t.length > 1 || /\d/.test(t));
const digits = (s: string) => String(s || '').replace(/\D/g, '');

/** "1.200" / "1,200" / "1 200" / "12,5" → number (Vietnamese and English grouping). */
export function parseNumber(raw: string): number | null {
  let s = raw.trim().replace(/\s/g, '');
  if (!s || !/\d/.test(s)) return null;
  const dots = (s.match(/\./g) || []).length;
  const commas = (s.match(/,/g) || []).length;
  if (dots && commas) {
    // the last separator is the decimal one
    s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (dots > 1 || (dots === 1 && /\.\d{3}$/.test(s))) {
    s = s.replace(/\./g, '');
  } else if (commas > 1 || (commas === 1 && /,\d{3}$/.test(s))) {
    s = s.replace(/,/g, '');
  } else if (commas === 1) {
    s = s.replace(',', '.');
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

const pad = (n: number) => String(n).padStart(2, '0');
function ymdOf(d: number, m: number, y: number): string | undefined {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 2000 || y > 2100) return undefined;
  return `${y}-${pad(m)}-${pad(d)}`;
}
/** First date in a string: dd/mm/yyyy, dd-mm-yy, yyyy-mm-dd, "ngày 5 tháng 3 năm 2026". */
export function findDate(s: string): string | undefined {
  const t = norm(s);
  let m = t.match(/ngay\s*(\d{1,2})\s*thang\s*(\d{1,2})\s*nam\s*(\d{4})/);
  if (m) return ymdOf(+m[1], +m[2], +m[3]);
  m = s.match(/\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/);
  if (m) return ymdOf(+m[3], +m[2], +m[1]);
  m = s.match(/\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/);
  if (m) return ymdOf(+m[1], +m[2], +m[3]);
  return undefined;
}

// ------------------------------------------------------------------ header fields

/** Labels printed before a PO number, matched on the original (accented) text. */
const PO_LABEL = /(?:s[ốo]\s*(?:PO|P\.O\.?|đơn\s*(?:đặt\s*)?hàng|don\s*(?:dat\s*)?hang|đặt\s*hàng)|m[ãa]\s*(?:PO|đơn\s*(?:đặt\s*)?hàng)|purchase\s*order\s*(?:no\.?|number|#)?|P\.?O\.?\s*(?:no\.?|number|#|s[ốo])|order\s*(?:no\.?|number|#)|\bPO\b)/iu;

/** PO number: the token after a "Số PO / PO No / Số đơn hàng" label. */
export function findPoNumber(lines: string[]): string | undefined {
  for (const line of lines) {
    const m = line.match(PO_LABEL);
    if (!m) continue;
    const rest = line.slice(m.index! + m[0].length);
    const tok = rest.replace(/^[\s:：#.\-–]+/, '').match(/^([A-Za-z0-9][A-Za-z0-9\-/._]{2,40})/);
    if (tok && /\d/.test(tok[1]) && !/^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$/.test(tok[1])) return tok[1].replace(/[._-]+$/, '');
  }
  return undefined;
}

const ORDER_DATE_LABEL = /(ngay\s*(dat|dat\s*hang|don\s*hang|lap|po|tao|chung\s*tu)|order\s*date|po\s*date|date\s*of\s*order)/;
const DELIVERY_DATE_LABEL = /(ngay\s*(ncc\s*)?(giao|nhan)(\s*hang)?|delivery\s*date|han\s*giao)/;

/** Every numeric date on a line with the label text just before it ("Ngày đặt: 1/2/26  Ngày giao: 3/2/26"). */
function datesWithLabels(line: string): Array<{ ymd: string; label: string }> {
  const out: Array<{ ymd: string; label: string }> = [];
  const re = /\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b|\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/g;
  let prevEnd = 0;
  for (const m of line.matchAll(re)) {
    const ymd = m[1] ? ymdOf(+m[3], +m[2], +m[1]) : ymdOf(+m[4], +m[5], +m[6]);
    const between = line.slice(prevEnd, m.index);
    // "14/12/2026 - 24/12/2026": a delivery window — keep its label, the later date is the deadline.
    if (ymd && out.length && /^\s*(-|–|đến|den|to)\s*$/i.test(between)) out[out.length - 1] = { ymd, label: out[out.length - 1].label };
    else if (ymd) out.push({ ymd, label: norm(between) });
    prevEnd = m.index! + m[0].length;
  }
  if (!out.length) { const d = findDate(line); if (d) out.push({ ymd: d, label: norm(line) }); }
  return out;
}

export function findDates(lines: string[]): { poDate?: string; deliveryDate?: string } {
  let poDate: string | undefined, deliveryDate: string | undefined, first: string | undefined;
  for (const line of lines) {
    for (const { ymd, label } of datesWithLabels(line)) {
      if (!deliveryDate && DELIVERY_DATE_LABEL.test(label)) deliveryDate = ymd;
      else if (!poDate && ORDER_DATE_LABEL.test(label)) poDate = ymd;
      first ||= ymd;
    }
  }
  return { poDate: poDate || (first !== deliveryDate ? first : undefined), deliveryDate };
}

/**
 * Retail chains whose POs we receive. Their name is often only in the logo (an
 * image), so the text layer is recognised by other marks — e.g. An Khang's POs
 * print "AKP" and warehouse codes "AK_CTH". `key` is the word a customer record
 * of that chain carries in its name.
 */
export const KNOWN_BUYERS: Array<{ name: string; key: string; re: RegExp }> = [
  { name: 'Nhà thuốc An Khang', key: 'an khang', re: /\ban\s*khang\b|^\s*akp\b|\bak_[a-z]{2,}|\bak\s*<>/m },
  { name: 'Pharmacity', key: 'pharmacity', re: /\bpharmacity\b/ },
  { name: 'Nhà thuốc Long Châu', key: 'long chau', re: /\blong\s*chau\b/ },
  { name: 'Guardian', key: 'guardian', re: /\bguardian\b/ },
  { name: 'Medicare', key: 'medicare', re: /\bmedicare\b/ },
  { name: 'Watsons', key: 'watsons', re: /\bwatsons\b/ },
  { name: 'Bách Hoá Xanh', key: 'bach hoa xanh', re: /\bbach\s*hoa\s*xanh\b/ },
  { name: 'Saigon Co.op', key: 'co op', re: /\bco\s*op(mart|xtra|food)?\b|\bsaigon\s*co\s*op\b/ },
  { name: 'WinMart', key: 'winmart', re: /\bwin\s*mart\b|\bwincommerce\b/ },
  { name: 'AEON', key: 'aeon', re: /\baeon\b/ },
  { name: 'Lotte Mart', key: 'lotte', re: /\blotte\s*mart\b/ },
  { name: 'MM Mega Market', key: 'mega market', re: /\bmega\s*market\b|\bmm\s*mega\b/ },
  { name: 'Kingfoodmart', key: 'kingfood', re: /\bkingfood\s*mart\b/ },
];

/** A known chain named on the PO (by name or its marks); text is the raw PO text, lines in order. */
export function findKnownBuyer(text: string): { name: string; key: string } | undefined {
  // Normalise line by line so "^AKP" still means the start of a printed line.
  const t = text.split('\n').map(l => {
    const raw = l.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'd').toLowerCase();
    return raw.replace(/[^a-z0-9_<>]+/g, ' ').trim();
  }).join('\n');
  const hit = KNOWN_BUYERS.find(b => b.re.test(t));
  return hit ? { name: hit.name, key: hit.key } : undefined;
}

/** The buyer's name as printed (for display when no customer matches). */
export function findBuyerName(lines: string[]): string | undefined {
  const label = /^(ben\s*mua|khach\s*hang|don\s*vi\s*(dat\s*hang|mua\s*hang)|nguoi\s*mua|buyer|bill\s*to|ten\s*(khach\s*hang|don\s*vi))\b/;
  for (const line of lines) {
    const n = norm(line);
    if (!label.test(n)) continue;
    const v = line.replace(/^[^:：]*[:：]\s*/, '').trim();
    if (v && v !== line.trim() && v.length > 3) return v.slice(0, 200);
  }
  return undefined;
}

/**
 * Where the goods must go: "Delivery address", "Địa chỉ giao hàng", and the chain's
 * receiving warehouse ("Kho NCC giao hàng: 11943 - AK_CTH - Kho AK Trà Nóc").
 * Stops at the next label printed on the same row (two-column layouts).
 */
export function findDeliveryAddress(lines: string[]): string | undefined {
  const label = /(delivery\s*address|ship\s*to|dia\s*chi\s*(kho\s*)?(ncc\s*)?(giao|nhan)(\s*hang)?|noi\s*(giao|nhan)\s*hang|(?<!chi\s)kho\s*(ncc\s*)?(giao|nhan)(\s*hang)?)\s*/g;
  const parts: string[] = [];
  for (const line of lines) {
    const n = norm(line);
    for (const m of n.matchAll(label)) {
    // Map the label end back onto the accented line: walk its tokens until as many
    // normalised words have gone by (a token like "AK_CTH" is two words, "-" none).
    const words = n.slice(0, m.index! + m[0].length).trim().split(' ').length;
    let seen = 0, start = line.length;
    for (const t of line.matchAll(/\S+/g)) {
      if (seen >= words) { start = t.index!; break; }
      seen += norm(t[0]).split(' ').filter(Boolean).length;
    }
    const orig = line.slice(start).replace(/^[:：\s]+/, '');
    const value = orig.split(/\s{2,}(?=[^\s:：]{2,}[^:：]{0,40}[:：])/)[0].replace(/[:：]\s*$/, '').trim();
    if (value.length > 3 && !parts.includes(value)) parts.push(value.slice(0, 200));
    }
  }
  return parts.length ? parts.join(' — ') : undefined;
}

// ------------------------------------------------------------------ matching

/**
 * Words that identify a PO's layout: letters-only words (≥3 chars) of the header — PO numbers,
 * dates and amounts change every time and are left out, and so is our own company name
 * (it is on every customer's PO). The buyer's tax codes are kept as "mst<digits>".
 */
export function poFingerprint(header: string, taxCodes: string[] = [], own?: OwnCompany): string[] {
  const ownWords = new Set((own?.names || []).flatMap(n => norm(n).split(' ')));
  const words = norm(header).split(' ').filter(w => w.length >= 3 && /^[a-z]+$/.test(w) && !ownWords.has(w));
  return [...new Set([...words, ...taxCodes.filter(t => t.length >= 10).map(t => `mst${t}`)])].slice(0, 200);
}

const jaccard = (a: Set<string>, b: string[]) => {
  if (!a.size || !b.length) return 0;
  const hit = b.filter(x => a.has(x)).length;
  return hit / (a.size + b.length - hit);
};

/**
 * Customers whose learned layouts resemble this PO. `learnedId` is set only when one customer
 * is clearly the closest (a chain's branches share a layout and differ by address — then
 * nobody is picked and they are offered as candidates).
 */
export function layoutMatch(fingerprint: string[] | undefined, layouts: PoLayout[] | undefined): { scores: Map<string, number>; learnedId?: string } {
  const scores = new Map<string, number>();
  if (!fingerprint?.length || !layouts?.length) return { scores };
  const fp = new Set(fingerprint);
  const best = new Map<string, number>();
  for (const l of layouts) {
    const s = jaccard(fp, l.tokens);
    if (s > (best.get(l.customerId) || 0)) best.set(l.customerId, s);
  }
  const ranked = [...best].sort((a, b) => b[1] - a[1]);
  const [top, second] = ranked;
  const learnedId = top && top[1] >= 0.5 && (!second || top[1] - second[1] >= 0.15) ? top[0] : undefined;
  for (const [id, s] of ranked) {
    if (id === learnedId) scores.set(id, 99);
    else if (s >= 0.35) scores.set(id, Math.round(s * 60));
  }
  return { scores, learnedId };
}

export function matchCustomer(
  raw: { name?: string; taxCode?: string; text?: string; chainKey?: string; own?: OwnCompany; fingerprint?: string[]; layouts?: PoLayout[] },
  customers: CustomerRecord[],
): PoDraft['customer'] {
  const learned = layoutMatch(raw.fingerprint, raw.layouts);
  const hay = norm([raw.name, raw.text].filter(Boolean).join(' '));
  const hayDigits = ` ${(raw.text || '').replace(/[^\d]+/g, ' ')} ${digits(raw.taxCode || '')} `;
  // We are the supplier on the PO: our own name / tax code must never pick a customer.
  const ownTax = new Set((raw.own?.taxCodes || []).map(digits).filter(Boolean));
  const ownNames = (raw.own?.names || []).map(norm).filter(n => n.length >= 4);
  const scored = customers.map(c => {
    let score = 0;
    const tax = digits(c.taxCode || '');
    if (tax.length >= 10 && !ownTax.has(tax) && (digits(raw.taxCode || '') === tax || hayDigits.includes(` ${tax} `))) score += 100;
    for (const nm of [c.companyName, c.name]) {
      const n = norm(nm);
      if (n && ownNames.some(o => n === o || n.includes(o) || o.includes(n))) continue;
      // A chain recognised on the PO (e.g. An Khang, whose name is only in the logo).
      if (raw.chainKey && ` ${n} `.includes(` ${raw.chainKey} `)) score = Math.max(score, 85);
      if (n.length >= 4 && hay.includes(n)) score = Math.max(score, Math.min(90, 40 + n.length));
      else if (n && raw.name) {
        const t = tokens(nm || ''), r = new Set(tokens(raw.name));
        const hit = t.filter(x => r.has(x)).length;
        if (t.length && hit / t.length >= 0.6) score = Math.max(score, Math.round(30 * hit / t.length));
      }
    }
    // Booked under this customer before from a PO that looked like this one.
    score = Math.max(score, learned.scores.get(c.id) || 0);
    return { id: c.id, name: c.name, code: c.code, score };
  }).filter(x => x.score > 0).sort((a, b) => b.score - a.score);
  const top = scored[0];
  // Confident only when clearly ahead of the runner-up — or when the user already booked
  // this layout under that customer and no tax code points elsewhere.
  // A tax code printed on the PO that only one customer has is decisive.
  const matchedId = top && top.score >= 40 && (!scored[1] || top.score - scored[1].score >= 10
    || ((top.score >= 100 || top.id === learned.learnedId) && scored[1].score < 100)) ? top.id : undefined;
  return { raw: raw.name, taxCode: raw.taxCode, matchedId, candidates: scored.slice(0, 5) };
}

/** Alias key: the wording without stand-alone numbers (quantity / price columns change every PO). */
export const aliasKey = (s: string) => norm(s).replace(/\b\d+\b/g, ' ').replace(/\s+/g, ' ').trim();
/** A table row without its figure columns — readable product wording for the user (keeps "10ml"). */
export const rowLabel = (row: string) =>
  row.replace(/^\s*\d{1,3}[\s.)]+/, '').replace(/(?<![\p{L}\d])\d[\d.,]*(?![\p{L}\d])/gu, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, 200);

const normCode = (c?: string) => {
  const s = String(c || '').trim().replace(/\s+/g, '');
  return /^\d+$/.test(s) ? s.replace(/^0+(?=\d)/, '') : s.toUpperCase();
};

/** Best product for one PO line: remembered alias → barcode → SKU → name similarity. */
export function matchProduct(
  line: { code?: string; name: string },
  products: ProductRecord[],
  aliases: PoAlias[] = [],
  customerId?: string,
): { productId: string; matchedBy: PoDraftLine['matchedBy'] } | undefined {
  const rawN = aliasKey(line.name);
  const alias = rawN ? (aliases.find(a => a.customerId === customerId && aliasKey(a.raw) === rawN)
    || aliases.find(a => !a.customerId && aliasKey(a.raw) === rawN)) : undefined;
  if (alias && products.some(p => p.id === alias.productId)) return { productId: alias.productId, matchedBy: 'alias' };

  const codes = [line.code, ...String(line.name).split(/\s+/)].map(normCode).filter(c => c.length >= 3);
  for (const c of codes) {
    const byBarcode = products.find(p => p.barcode && normCode(p.barcode) === c);
    if (byBarcode) return { productId: byBarcode.id, matchedBy: 'barcode' };
  }
  for (const c of codes) {
    const bySku = products.find(p => normCode(p.sku) === c);
    if (bySku) return { productId: bySku.id, matchedBy: 'sku' };
  }
  const lt = new Set(tokens(line.name));
  if (!lt.size) return undefined;
  let best: { id: string; score: number } | undefined;
  for (const p of products) {
    const pt = tokens(p.name);
    if (!pt.length) continue;
    const hit = pt.filter(t => lt.has(t)).length;
    // Share of the product's name found in the line, lightly penalised for extra words.
    const score = hit / pt.length - Math.max(0, lt.size - hit) * 0.02;
    if (hit >= Math.min(2, pt.length) && score >= 0.7 && (!best || score > best.score)) best = { id: p.id, score };
  }
  return best ? { productId: best.id, matchedBy: 'name' } : undefined;
}

// ------------------------------------------------------------------ text reader

const NUM_RE = /\d[\d.,]*/g;
/** Stand-alone figures only: "10ml", "500g", "AK_CTH2" and codes glued to letters are not quantities. */
const FIGURE_RE = /(?<![\p{L}\d_])\d[\d.,]*(?![\p{L}\d_])/gu;
const DATE_RE = /\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b|\b\d{4}-\d{1,2}-\d{1,2}\b/g;
/** Amount columns may include VAT (0 / 5 / 8 / 10 %). */
const VAT_FACTORS = [1, 1.05, 1.08, 1.1];

/**
 * Quantity in a table row: prefer q × price ≈ amount (amount may include VAT);
 * else the first small integer after the name. Dates (a per-line delivery date)
 * and figures glued to units ("10ml") are ignored.
 */
export function quantityOf(row: string, afterIndex = 0): { quantity?: number; unitPrice?: number } {
  const clean = row.replace(DATE_RE, m => ' '.repeat(m.length));
  const found: Array<{ v: number; i: number; raw: string }> = [];
  for (const m of clean.matchAll(FIGURE_RE)) {
    const v = parseNumber(m[0].replace(/[.,]$/, ''));
    if (v !== null) found.push({ v, i: m.index!, raw: m[0] });
  }
  const nums = found.filter(n => n.i >= afterIndex && !/^\d{8,}$/.test(n.raw)); // drop barcodes
  for (const f of VAT_FACTORS) {
    for (let a = 0; a < nums.length; a++) {
      for (let b = a + 1; b < nums.length; b++) {
        for (let c = b + 1; c < nums.length; c++) {
          const q = nums[a].v, p = nums[b].v, t = nums[c].v;
          if (q > 0 && q < 100000 && Number.isInteger(q) && p >= 100 && t > 0 && Math.abs(q * p * f - t) <= Math.max(2, t * 0.005)) {
            return { quantity: q, unitPrice: p };
          }
        }
      }
    }
  }
  const q = nums.find(n => Number.isInteger(n.v) && n.v > 0 && n.v < 100000);
  return { quantity: q?.v };
}

/** Rows that look like order lines (start with a running number and carry figures) but match nothing. */
const looksLikeItemRow = (row: string) => /^\s*\d{1,3}[\s.)]/.test(row) && (row.match(NUM_RE) || []).length >= 3 && /[a-zA-ZÀ-ỹ]{3,}/.test(row);

export function parsePoText(lines: string[], data: PoMatchData): Omit<PoDraft, 'source' | 'duplicateOf'> {
  const text = lines.join('\n');
  const own = data.own || {};
  const ownTax = new Set((own.taxCodes || []).map(digits));
  const chain = findKnownBuyer(text);
  const buyer = findBuyerName(lines) || chain?.name;
  const taxCodes = [...text.matchAll(/(?:MST|mã\s*số\s*thuế|tax\s*(?:registration\s*)?(?:code|number|no\.?))[^\d]{0,15}(\d[\d\s-]{8,16}\d)/gi)]
    .map(m => digits(m[1])).filter(t => !ownTax.has(t));
  // The header is everything above the first item row (capped, for layouts with no clear rows).
  const firstItem = lines.findIndex(looksLikeItemRow);
  const header = lines.slice(0, firstItem > 0 ? Math.min(firstItem, 40) : 40).join('\n');
  const fingerprint = poFingerprint(header, taxCodes, own);
  const customer = matchCustomer({ name: buyer, taxCode: taxCodes[0], text, chainKey: chain?.key, own, fingerprint, layouts: data.layouts }, data.customers);
  const { poDate, deliveryDate } = findDates(lines);
  const poNumber = findPoNumber(lines);
  const deliveryAddress = findDeliveryAddress(lines);

  const out: PoDraftLine[] = [];
  const seen = new Set<string>();
  for (const row of lines) {
    if (row.trim().length < 4) continue;
    const hit = matchProduct({ name: row }, data.products, data.aliases, customer.matchedId);
    if (hit) {
      if (seen.has(hit.productId)) continue; // same product printed twice (e.g. header + row)
      const p = data.products.find(x => x.id === hit.productId)!;
      // Read figures after the product reference (code / barcode) and after the start of
      // its name, so the line number or the chain's item code isn't taken as the quantity.
      const codeEnd = Math.max(0, ...[p.sku, p.barcode].filter(Boolean).map(c => { const i = row.indexOf(String(c)); return i < 0 ? 0 : i + String(c).length; }));
      const nameStart = row.search(/\p{L}{2,}/u);
      const { quantity, unitPrice } = quantityOf(row, Math.max(codeEnd, nameStart, 0));
      if (!quantity) continue;
      seen.add(hit.productId);
      out.push({ name: rowLabel(row) || p.name, quantity, unitPrice, productId: hit.productId, matchedBy: hit.matchedBy });
    } else if (looksLikeItemRow(row)) {
      const body = row.replace(/^\s*\d{1,3}[\s.)]+/, '');
      const { quantity, unitPrice } = quantityOf(body, Math.max(0, body.search(/\p{L}{2,}/u)));
      // Keep the code printed on the row (barcode / item code) so the user — and the alias memory — can use it.
      const code = body.match(/\b\d{8,14}\b/)?.[0];
      if (quantity) out.push({ name: rowLabel(row), quantity, unitPrice, ...(code ? { code } : {}) });
    }
  }
  const warnings: string[] = [];
  if (!out.length) warnings.push('Không nhận ra dòng sản phẩm nào — hãy thêm sản phẩm thủ công.');
  if (!customer.matchedId) {
    warnings.push(chain
      ? `PO của ${chain.name} — ${customer.candidates.length ? 'có nhiều khách / chi nhánh trùng tên, hãy chọn đúng nơi nhận hàng' : `chưa có khách hàng "${chain.name}" trong danh sách, hãy chọn hoặc tạo khách mới`}.`
      : customer.candidates.length ? 'Chưa chắc chắn khách hàng — hãy chọn đúng khách.' : 'Không tìm thấy khách hàng khớp trong danh sách — hãy chọn khách hoặc tạo khách mới.');
  }
  if (!poNumber) warnings.push('Không đọc được số PO — hãy nhập tay.');
  return { poNumber, poDate, expectedDeliveryDate: deliveryDate, deliveryAddress, buyerHint: chain?.name, fingerprint, customer, lines: out, warnings };
}

/** Text of a PDF as visual rows (items on the same baseline joined left → right). */
export async function pdfLines(buf: Uint8Array): Promise<string[]> {
  const { getDocumentProxy } = await import('unpdf');
  // pdf.js takes ownership of (detaches) the bytes it is given — hand it a copy.
  const pdf = await getDocumentProxy(buf.slice());
  const rows: string[] = [];
  for (let p = 1; p <= Math.min(pdf.numPages, 20); p++) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    const items = (content.items as any[])
      .filter(it => typeof it.str === 'string' && it.str.trim())
      .map(it => ({ s: it.str as string, x: it.transform[4] as number, y: it.transform[5] as number, w: (it.width as number) || 0 }));
    // Group by baseline (tolerance 3pt), top of page first.
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    let cur: typeof items = [];
    const flush = () => {
      if (!cur.length) return;
      cur.sort((a, b) => a.x - b.x);
      let line = '';
      let lastEnd = -Infinity;
      for (const it of cur) {
        line += (line && it.x - lastEnd > 1 ? '  ' : '') + it.s;
        lastEnd = it.x + it.w;
      }
      rows.push(line.replace(/\s{3,}/g, '  ').trim());
      cur = [];
    };
    for (const it of items) {
      if (cur.length && Math.abs(cur[0].y - it.y) > 3) flush();
      cur.push(it);
    }
    flush();
  }
  return rows;
}

// ------------------------------------------------------------------ AI reader

export const aiEnabled = () => process.env.AI_ENABLED === 'true' && !!process.env.GEMINI_API_KEY;

const AI_PROMPT = `Đây là đơn đặt hàng (PO / purchase order) khách hàng gửi cho nhà cung cấp.
Trích xuất và trả về DUY NHẤT một JSON đúng dạng:
{"customerName": string|null, "customerTaxCode": string|null, "poNumber": string|null,
 "poDate": "YYYY-MM-DD"|null, "deliveryDate": "YYYY-MM-DD"|null, "deliveryAddress": string|null,
 "lines": [{"code": string|null, "name": string, "unit": string|null, "quantity": number, "unitPrice": number|null}]}
- customerName: bên MUA / đơn vị đặt hàng — thường là chuỗi nhà thuốc / siêu thị (Pharmacity, Nhà thuốc An Khang, Long Châu…),
  có thể chỉ nằm trong LOGO. KHÔNG lấy nhà cung cấp (mục "Supplier's information", "Tên NCC", "Chi nhánh NCC" — ví dụ Pure, MHK).
  customerTaxCode: MST của bên mua (không lấy MST nằm trong phần nhà cung cấp).
- poNumber: "PO number", "Mã đơn hàng", "Số PO"… (giữ nguyên, ví dụ PO000606361, 11943PO2612363984).
- poDate: ngày đặt hàng / PO date. deliveryDate: ngày giao yêu cầu; nếu là khoảng "14/12 - 24/12" thì lấy ngày CUỐI (hạn giao).
- deliveryAddress: địa chỉ / kho nhận hàng của bên mua ("Delivery address", "Kho NCC giao hàng", "Địa chỉ kho NCC giao").
- code: mã vạch (barcode) nếu có, nếu không thì mã sản phẩm in trên dòng.
- quantity: cột số lượng (Quantity / SL), số nguyên. unitPrice: đơn giá trước VAT (ưu tiên "đơn giá chiết khấu" nếu có).
  Bỏ qua dòng tổng cộng, thuế, chiết khấu.`;

export async function readPoWithAi(buf: Uint8Array): Promise<PoRaw | null> {
  const ai = getAi();
  if (!ai || !aiEnabled()) return null;
  try {
    const r: any = await ai.models.generateContent({
      model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
      contents: [{ role: 'user', parts: [
        { inlineData: { mimeType: 'application/pdf', data: Buffer.from(buf).toString('base64') } },
        { text: AI_PROMPT },
      ] }],
      config: { responseMimeType: 'application/json', temperature: 0 },
    });
    const text: string = typeof r.text === 'function' ? r.text() : r.text;
    const j = JSON.parse(String(text || '{}').replace(/^```(?:json)?|```$/g, ''));
    const lines: PoRawLine[] = (Array.isArray(j.lines) ? j.lines : [])
      .map((l: any) => ({
        code: l.code ? String(l.code).slice(0, 60) : undefined,
        name: String(l.name || '').slice(0, 200),
        unit: l.unit ? String(l.unit).slice(0, 30) : undefined,
        quantity: Math.round(Number(l.quantity) || 0),
        unitPrice: Number(l.unitPrice) > 0 ? Number(l.unitPrice) : undefined,
      }))
      .filter((l: PoRawLine) => l.name && l.quantity > 0);
    const date = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
    return {
      customerName: j.customerName ? String(j.customerName).slice(0, 200) : undefined,
      customerTaxCode: j.customerTaxCode ? digits(j.customerTaxCode) : undefined,
      poNumber: j.poNumber ? String(j.poNumber).trim().slice(0, 60) : undefined,
      poDate: date(j.poDate), deliveryDate: date(j.deliveryDate), lines,
      deliveryAddress: j.deliveryAddress ? String(j.deliveryAddress).slice(0, 300) : undefined,
    };
  } catch (e: any) {
    log.warn('po ai read failed', { error: e.message });
    return null;
  }
}

/** Turn what the AI read into a draft by matching it against master data. */
export function draftFromRaw(raw: PoRaw, data: PoMatchData): Omit<PoDraft, 'source' | 'duplicateOf'> {
  const chain = findKnownBuyer(raw.customerName || '');
  const ownTax = new Set((data.own?.taxCodes || []).map(digits));
  const taxCode = ownTax.has(digits(raw.customerTaxCode || '')) ? undefined : raw.customerTaxCode;
  // What the AI read about the buyer stands in for the header.
  const fingerprint = poFingerprint([raw.customerName, raw.deliveryAddress].filter(Boolean).join('\n'), taxCode ? [digits(taxCode)] : [], data.own);
  const customer = matchCustomer({ name: raw.customerName, taxCode, chainKey: chain?.key, own: data.own, fingerprint, layouts: data.layouts }, data.customers);
  const lines = raw.lines.map(l => {
    const hit = matchProduct(l, data.products, data.aliases, customer.matchedId);
    return { ...l, productId: hit?.productId, matchedBy: hit?.matchedBy };
  });
  const warnings: string[] = [];
  if (!customer.matchedId) warnings.push(customer.candidates.length ? 'Chưa chắc chắn khách hàng — hãy chọn đúng khách.' : 'Không tìm thấy khách hàng khớp — hãy chọn khách hoặc tạo khách mới.');
  if (lines.some(l => !l.productId)) warnings.push(`${lines.filter(l => !l.productId).length} dòng chưa khớp sản phẩm — hãy chọn sản phẩm tương ứng.`);
  if (!raw.poNumber) warnings.push('Không đọc được số PO — hãy nhập tay.');
  return { poNumber: raw.poNumber, poDate: raw.poDate, expectedDeliveryDate: raw.deliveryDate, deliveryAddress: raw.deliveryAddress, buyerHint: chain?.name || raw.customerName, fingerprint, customer, lines, warnings };
}

/** Same customer + same PO number already ordered (and not cancelled)? */
export function findDuplicatePo(orders: OrderRecord[], customerId: string | undefined, poNumber: string | undefined): OrderRecord | undefined {
  if (!customerId || !poNumber) return undefined;
  const n = norm(poNumber);
  return orders.find(o => o.customerId === customerId && o.poNumber && norm(o.poNumber) === n && o.status !== 'Đã huỷ');
}

/** Full pipeline used by the route. */
export async function parsePoPdf(
  buf: Uint8Array,
  data: PoMatchData & { orders: OrderRecord[] },
): Promise<PoDraft> {
  let draft: Omit<PoDraft, 'source' | 'duplicateOf'> | undefined;
  let source: PoDraft['source'] = 'text';
  const raw = await readPoWithAi(buf);
  if (raw && raw.lines.length) { draft = draftFromRaw(raw, data); source = 'ai'; }
  if (!draft) {
    let lines: string[] = [];
    try { lines = await pdfLines(buf); } catch (e: any) { log.warn('po pdf text failed', { error: e.message }); }
    if (lines.join('').replace(/\s/g, '').length < 30) {
      return {
        source: 'text', customer: { candidates: [] }, lines: [],
        warnings: [aiEnabled()
          ? 'Không đọc được nội dung PDF. Hãy thử lại hoặc nhập tay.'
          : 'PDF này là ảnh scan (không có lớp chữ). Cần bật AI (Gemini) trong Kết nối để đọc PO dạng ảnh — tạm thời hãy nhập tay.'],
      };
    }
    draft = parsePoText(lines, data);
  }
  const dup = findDuplicatePo(data.orders, draft.customer.matchedId, draft.poNumber);
  if (dup) draft.warnings.unshift(`PO ${draft.poNumber} của khách này đã lên đơn ${dup.code} — kiểm tra tránh tạo trùng.`);
  return { ...draft, source, duplicateOf: dup ? { orderId: dup.id, code: dup.code } : undefined };
}
