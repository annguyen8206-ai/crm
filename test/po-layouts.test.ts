// Any customer's PO format: once an order is booked from it, the next PO in the same layout
// finds the customer by itself (no chain list / code change needed).
import { describe, it, expect } from 'vitest';
import { parsePoText, poFingerprint, layoutMatch, type PoLayout } from '../server/po-import';

const products: any[] = [
  { id: 'p-lav', sku: 'TD-LAV10', name: 'Tinh dầu Oải hương 10ml', barcode: '8936123450011', status: 'Đang bán' },
  { id: 'p-sc', sku: 'TD-SC10', name: 'Tinh dầu Sả chanh 10ml', barcode: '8936123450028', status: 'Đang bán' },
];
const customers: any[] = [
  { id: 'c-lan', code: 'KH010', name: 'Chị Lan' },               // name not printed on her PO
  { id: 'c-hoa', code: 'KH011', name: 'Anh Hoà' },
  { id: 'c-ak1', code: 'KH020', name: 'Nhà thuốc An Khang - Kho Trà Nóc' },
  { id: 'c-ak2', code: 'KH021', name: 'Nhà thuốc An Khang - Kho Thủ Đức' },
];
const own = { names: ['Công ty Cổ phần Pure Global'], taxCodes: ['0313991052'] };

/** A small spa's own PO template (no known chain, no tax code). */
const spaPo = (no: string, date: string, q1: number, q2: number) => [
  'HƯƠNG SEN WELLNESS & SPA',
  '25 Trần Phú, Phường Lộc Thọ, Nha Trang',
  'PHIẾU ĐẶT HÀNG',
  `Số phiếu: ${no}  Ngày: ${date}`,
  'Gửi: Công ty Cổ phần Pure Global',
  'Người đặt: Quản lý cơ sở  Hotline: 0905 111 222',
  'STT  Mã vạch  Tên hàng  ĐVT  SL  Đơn giá  Thành tiền',
  `1  8936123450011  Tinh dầu Oải hương 10ml  Chai  ${q1}  95.000  ${(q1 * 95000).toLocaleString('de-DE')}`,
  `2  8936123450028  Tinh dầu Sả chanh 10ml  Chai  ${q2}  85.000  ${(q2 * 85000).toLocaleString('de-DE')}`,
];

/** Another customer with a different template. */
const OTHER = [
  'CỬA HÀNG MỸ PHẨM THIÊN NHIÊN MỘC',
  '88 Lý Thường Kiệt, Hội An',
  'ĐƠN MUA HÀNG',
  'Số: DM-0091  Ngày lập: 03/12/2026',
  'STT  Mã vạch  Tên hàng  ĐVT  SL  Đơn giá  Thành tiền',
  '1  8936123450011  Tinh dầu Oải hương 10ml  Chai  10  95.000  950.000',
];

const ak = (warehouse: string, address: string) => [
  'AKP',
  'Mã đơn hàng:  11943PO2612363984  VP: Lầu 5, Lô T2-1.2, Đường D1, Khu Công Nghệ Cao, P.Tân Phú, Quận 9, TP.HCM',
  'Ngày đặt hàng:  14/12/2026 07:06',
  'ĐƠN ĐẶT HÀNG',
  `Kho NCC giao  ${warehouse}  Địa chỉ kho NCC giao:  ${address}`,
  'STT  Layout  Barcode  Mã sản phẩm/  Tên sản phẩm  ĐVT  SL  Đơn giá  Đơn giá chiết  VAT  Thành tiền  Ghi chú',
  '1  8936123450011  TD-LAV10  Tinh dầu Oải hương 10ml  Chai  24  95.000  85.500  8  2.216.160',
];
const AK_TRA_NOC = ak('11943 - AK_CTH - Kho AK Trà Nóc', 'Lô 2.11H, đường số 6, khu công nghiệp Trà Nóc II, Cần Thơ');
const AK_THU_DUC = ak('11001 - AK_HCM - Kho AK Thủ Đức', 'Số 9 đường Song Hành, phường Tân Phú, Thủ Đức, TP.HCM');

const learn = (customerId: string, fingerprint?: string[]): PoLayout => ({ customerId, tokens: fingerprint || [], count: 1, updatedAt: '2026-12-01T00:00:00Z' });

describe('learning a new customer PO layout', () => {
  const first = parsePoText(spaPo('HS-0001', '01/12/2026', 6, 4), { customers, products, own });

  it('first PO: customer unknown, but products and the fingerprint are read', () => {
    expect(first.customer.matchedId).toBeUndefined();
    expect(first.lines.map(l => [l.productId, l.quantity])).toEqual([['p-lav', 6], ['p-sc', 4]]);
    expect(first.fingerprint).toContain('wellness');
    // Our own name, PO numbers and dates are not part of the layout.
    expect(first.fingerprint).not.toContain('pure');
    expect(first.fingerprint!.some(t => /\d/.test(t))).toBe(false);
  });

  it('next PO from the same customer (new number, date, quantities) picks her automatically', () => {
    const layouts = [learn('c-lan', first.fingerprint)];
    const next = parsePoText(spaPo('HS-0002', '15/12/2026', 12, 1), { customers, products, own, layouts });
    expect(next.customer.matchedId).toBe('c-lan');
    expect(next.warnings.join(' ')).not.toMatch(/khách/);
  });

  it("another customer's PO is not booked under her", () => {
    const layouts = [learn('c-lan', first.fingerprint)];
    expect(parsePoText(OTHER, { customers, products, own, layouts }).customer.matchedId).toBeUndefined();
  });

  it('a tax code printed on the PO still wins over a learned layout', () => {
    const withTax = [...spaPo('HS-0003', '20/12/2026', 1, 1)];
    withTax.splice(2, 0, 'MST: 4201234567');
    const taxed = [...customers, { id: 'c-tax', code: 'KH030', name: 'Hộ KD Hương Sen', taxCode: '4201234567' }];
    const d = parsePoText(withTax, { customers: taxed, products, own, layouts: [learn('c-lan', first.fingerprint)] });
    expect(d.customer.matchedId).toBe('c-tax');
  });
});

describe('a chain with several branches on one template', () => {
  const tn = parsePoText(AK_TRA_NOC, { customers, products, own });
  const td = parsePoText(AK_THU_DUC, { customers, products, own });

  it('without history: asks which branch', () => {
    expect(tn.customer.matchedId).toBeUndefined();
  });

  it('after one order per branch, the receiving warehouse tells them apart', () => {
    const layouts = [learn('c-ak1', tn.fingerprint), learn('c-ak2', td.fingerprint)];
    expect(parsePoText(AK_TRA_NOC, { customers, products, own, layouts }).customer.matchedId).toBe('c-ak1');
    expect(parsePoText(AK_THU_DUC, { customers, products, own, layouts }).customer.matchedId).toBe('c-ak2');
  });
});

describe('helpers', () => {
  it('poFingerprint keeps buyer tax codes, drops short words and our name', () => {
    const fp = poFingerprint('Công ty Pure Global\nNhà thuốc Minh Châu - MST 0301234567', ['0301234567'], own);
    expect(fp).toEqual(expect.arrayContaining(['nha', 'thuoc', 'minh', 'chau', 'mst0301234567']));
    expect(fp).not.toContain('pure');
    expect(fp).not.toContain('ty');
  });
  it('layoutMatch: ties between customers are not decided', () => {
    const tokens = ['alpha', 'beta', 'gamma', 'delta'];
    const r = layoutMatch(tokens, [learn('a', tokens), learn('b', tokens)]);
    expect(r.learnedId).toBeUndefined();
    expect(r.scores.get('a')).toBe(60);
  });
});
