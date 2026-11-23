import { describe, it, expect } from 'vitest';
import { amountInWords, renderOrderHtml } from '../src/fmcg/printOrder';

describe('amountInWords', () => {
  it('reads VND amounts the Vietnamese way', () => {
    expect(amountInWords(0)).toBe('Không đồng');
    expect(amountInWords(15)).toBe('Mười lăm đồng');
    expect(amountInWords(21)).toBe('Hai mươi mốt đồng');
    expect(amountInWords(105)).toBe('Một trăm lẻ năm đồng');
    expect(amountInWords(1_200_000)).toBe('Một triệu hai trăm nghìn đồng');
    expect(amountInWords(1_005_000)).toBe('Một triệu không trăm lẻ năm nghìn đồng');
    expect(amountInWords(2_024_000_000)).toBe('Hai tỷ không trăm hai mươi tư triệu đồng');
  });
});

describe('renderOrderHtml', () => {
  it('escapes customer text and shows lots on the delivery note', () => {
    const html = renderOrderHtml({
      order: {
        id: 'o', code: 'DH-261123-0001', customerId: 'c', customerName: '<script>x</script>', customerPhone: '0900', customerType: 'B2B',
        branchId: 'ALL', channel: 'Zalo', priceTier: 'GT', subtotal: 200_000, discountAmount: 0, shippingFee: 0, total: 200_000,
        paidAmount: 0, paymentStatus: 'Chưa thanh toán', payments: [], status: 'Đã xác nhận', createdAt: '2026-11-23T02:00:00Z',
        items: [{ productId: 'p', sku: 'SKU1', name: 'Tinh dầu', unit: 'Chai', quantity: 2, unitPrice: 100_000, discountPercent: 0, lineTotal: 200_000 }],
        lotAllocations: [{ productId: 'p', lotId: 'l', lotNo: 'L99', expiryDate: '2027-01-01', qty: 2 }],
      },
      seller: { name: 'Pure', taxCode: '', address: '', phone: '', bankAccount: '' }, vatRates: { p: 10 },
    } as any, 'delivery');
    expect(html).not.toContain('<script>x');
    expect(html).toContain('L99');
    expect(html).toContain('Hai trăm nghìn đồng');
  });
});
