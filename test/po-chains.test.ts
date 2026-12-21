// Real customer PO layouts (Pharmacity, Nhà thuốc An Khang) — the rows below are what
// pdfLines() rebuilds from those PDFs (two-column headers share a row).
import { describe, it, expect } from 'vitest';
import { parsePoText, findKnownBuyer, findDeliveryAddress, quantityOf } from '../server/po-import';

const products: any[] = [
  { id: 'p-lav', sku: 'TD-LAV10', name: 'Tinh dầu Oải hương 10ml', barcode: '8936123450011', status: 'Đang bán' },
  { id: 'p-sc', sku: 'TD-SC10', name: 'Tinh dầu Sả chanh 10ml', barcode: '8936123450028', status: 'Đang bán' },
  { id: 'p-bh', sku: 'TD-BH30', name: 'Tinh dầu Bạc hà 30ml', barcode: '8936123450035', status: 'Đang bán' },
];
const customers: any[] = [
  { id: 'c-pmc', code: 'KH001', name: 'Công ty Cổ phần Dược phẩm Pharmacity', taxCode: '0311770883' },
  { id: 'c-ak', code: 'KH002', name: 'Nhà thuốc An Khang - Kho Trà Nóc' },
  { id: 'c-mhk', code: 'KH003', name: 'Công ty CP Đầu tư và Thương mại MHK Group', taxCode: '0316000001' },
  // Ourselves, wrongly also in the customer list — must never be picked from the supplier block.
  { id: 'c-own', code: 'KH999', name: 'Công ty Cổ phần Pure Global' },
];
const own = { names: ['Công ty Cổ phần Pure Global', 'Công ty TNHH Sản xuất Thương mại Pure'], taxCodes: ['0313991052'] };

const PHARMACITY = [
  'NHÀ THUỐC  PURCHASE ORDER',
  'Công ty Cổ phần Dược Phẩm Pharmacity',
  '248A Nơ Trang Long, Phường Bình  PO date  02/12/2026',
  'Thạnh, TP. Hồ Chí Minh  PO number  PO000606361',
  'Pages  1/2',
  'Phone: 02873003350',
  'Website: www.pharmacity.vn',
  'Tax registration number: 0311770883',
  "SUPPLIER'S INFORMATION  Delivery address  Lô CN1-7, Khu Công Nghiệp Minh",
  'CÔNG TY CỔ PHẦN ĐẦU TƯ VÀ THƯƠNG MẠI MHK  Quang, Phường Thượng Hồng, Tỉnh',
  'GROUP  Hưng Yên VNM',
  '3395/2/6 Phạm Thế Hiển, Phường Bình Đông, TP Hồ Chí  Delivery terms',
  'Minh, Việt Nam  Latest delivery date  11/12/2026',
  'VNM  Payment terms  60D',
  'Nhà cung cấp bắt buộc gửi e-invoice tới:  Currency  VND',
  'invoicepmcauto@gmail.com',
  'Line  Item  Print  Product name  Expected  Quantity  Unit  Unit price  Sales amount  Discount  Discount  Sale tax  Amount',
  'number  number  code  delivery date  percent  amount  percent',
  '1  1052233  8936123450011  Tinh dầu Oải hương Pure 10ml  11/12/2026  24  Chai  95.000  2.280.000  0  0  8  2.462.400',
  '2  1052234  8936123450028  Tinh dầu Sả chanh Pure 10ml  11/12/2026  12  Chai  85.000  1.020.000  0  0  8  1.101.600',
  '3  1052299  Khăn giấy ướt ABC  11/12/2026  6  Gói  20.000  120.000  0  0  8  129.600',
];

const AN_KHANG = [
  'AKP',
  'Mã đơn hàng:  11943PO2612363984  VP: Lầu 5, Lô T2-1.2, Đường D1, Khu Công Nghệ Cao, P.Tân Phú, Quận 9, TP.HCM',
  'Ngày đặt hàng:  14/12/2026 07:06  ĐT: (+848) 812 5960  Fax: (+848) 812 5961',
  'ĐƠN ĐẶT HÀNG',
  'Tên chi nhánh  18007 - AK <> CÔNG TY TNHH SẢN XUẤT  Tên NCC:  35785 - CÔNG TY CỔ PHẦN PURE GLOBAL',
  'NCC:  THƯƠNG MẠI PURE',
  'Kho NCC giao  11943 - AK_CTH - Kho AK Trà Nóc  Địa chỉ kho NCC giao:  Lô 2.11H, đường số 6, khu công nghiệp Trà Nóc II, Phường Phước Thới, Thành phố Cần Thơ,',
  'hàng:  Việt Nam',
  'Mã số thuế:  0313991052  Ngày NCC giao hàng:  14/12/2026 - 24/12/2026',
  'Căn cứ vào hợp đồng mua bán đã được hai bên thỏa thuận, chúng tôi đặt mua sản phẩm theo chi tiết bên dưới.',
  'STT  Layout  Barcode  Mã sản phẩm/  Tên sản phẩm  ĐVT  SL  Đơn giá  Đơn giá chiết  VAT  Thành tiền  Ghi chú',
  '1  8936123450011  TD-LAV10  Tinh dầu Oải hương 10ml  Chai  24  95.000  85.500  8  2.216.160',
  '2  8936123450028  TD-SC10  Tinh dầu Sả chanh 10ml  Chai  12  85.000  76.500  8  991.440',
];

describe('Pharmacity PO', () => {
  const d = parsePoText(PHARMACITY, { customers, products, own });
  it('reads PO number, PO date, latest delivery date and delivery address', () => {
    expect(d.poNumber).toBe('PO000606361');
    expect(d.poDate).toBe('2026-12-02');
    expect(d.expectedDeliveryDate).toBe('2026-12-11');
    expect(d.deliveryAddress).toBe('Lô CN1-7, Khu Công Nghiệp Minh');
  });
  it('the buyer is Pharmacity (by tax code), not the supplier MHK', () => {
    expect(d.customer.matchedId).toBe('c-pmc');
    expect(d.buyerHint).toBe('Pharmacity');
  });
  it('lines: barcode match, quantity not taken from the delivery date or "10ml"', () => {
    expect(d.lines.map(l => [l.productId, l.quantity, l.unitPrice, l.matchedBy])).toEqual([
      ['p-lav', 24, 95_000, 'barcode'],
      ['p-sc', 12, 85_000, 'barcode'],
      [undefined, 6, 20_000, undefined],
    ]);
  });
});

describe('Nhà thuốc An Khang PO (name only in the logo)', () => {
  const d = parsePoText(AN_KHANG, { customers, products, own });
  it('reads "Mã đơn hàng", order date and the end of the delivery window', () => {
    expect(d.poNumber).toBe('11943PO2612363984');
    expect(d.poDate).toBe('2026-12-14');
    expect(d.expectedDeliveryDate).toBe('2026-12-24');
  });
  it('recognises An Khang from AKP / AK_ marks and never picks Pure (the supplier)', () => {
    expect(d.buyerHint).toBe('Nhà thuốc An Khang');
    expect(d.customer.matchedId).toBe('c-ak');
    expect(d.customer.candidates.map(c => c.id)).not.toContain('c-own');
  });
  it('delivery: the receiving warehouse and its address', () => {
    expect(d.deliveryAddress).toBe('11943 - AK_CTH - Kho AK Trà Nóc — Lô 2.11H, đường số 6, khu công nghiệp Trà Nóc II, Phường Phước Thới, Thành phố Cần Thơ,');
  });
  it('lines: quantity × discounted price × VAT = amount', () => {
    expect(d.lines.map(l => [l.productId, l.quantity, l.unitPrice])).toEqual([['p-lav', 24, 85_500], ['p-sc', 12, 76_500]]);
  });
  it('with two An Khang branches, asks which one receives the goods', () => {
    const two = parsePoText(AN_KHANG, { customers: [...customers, { id: 'c-ak2', code: 'KH004', name: 'Nhà thuốc An Khang - Kho Thủ Đức' }], products, own });
    expect(two.customer.matchedId).toBeUndefined();
    expect(two.warnings.join(' ')).toMatch(/PO của Nhà thuốc An Khang — có nhiều khách/);
  });
});

describe('helpers', () => {
  it('known chains', () => {
    expect(findKnownBuyer('AKP\nMã đơn hàng: 1')?.name).toBe('Nhà thuốc An Khang');
    expect(findKnownBuyer('Nhà thuốc FPT Long Châu')?.name).toBe('Nhà thuốc Long Châu');
    expect(findKnownBuyer('Công ty Pure Global')).toBeUndefined();
  });
  it('figures glued to units are not quantities', () => {
    expect(quantityOf('Tinh dầu Bạc hà 30ml  Chai  5  120.000  600.000')).toEqual({ quantity: 5, unitPrice: 120_000 });
    expect(quantityOf('Tinh dầu 10ml 11/12/2026 7')).toEqual({ quantity: 7 });
  });
  it('delivery address stops at the next label on the row', () => {
    expect(findDeliveryAddress(['Địa chỉ giao hàng: 12 Lê Lợi, Q1  Người nhận: Lan'])).toBe('12 Lê Lợi, Q1');
  });
});
