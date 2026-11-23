import { describe, it, expect } from 'vitest';
import { dayOf, addDaysYmd, daysBetweenYmd, codeDay } from '../server/dates';
import { commerceDashboard } from '../server/commerce';

describe('business calendar (Asia/Ho_Chi_Minh)', () => {
  it('maps an early-morning Vietnam timestamp to the Vietnam day, not the UTC day', () => {
    // 06:30 on 17/11 in Hà Nội = 23:30 UTC on 16/11
    expect(dayOf('2026-11-16T23:30:00.000Z')).toBe('2026-11-17');
    expect(dayOf('2026-11-16T16:59:59.000Z')).toBe('2026-11-16');
    expect(codeDay(new Date('2026-11-16T23:30:00.000Z'))).toBe('261117');
  });

  it('passes bare dates through and does plain calendar arithmetic', () => {
    expect(dayOf('2026-02-28')).toBe('2026-02-28');
    expect(addDaysYmd('2026-02-28', 1)).toBe('2026-03-01');
    expect(daysBetweenYmd('2026-11-10', '2026-11-17')).toBe(7);
    expect(daysBetweenYmd('2026-11-16', new Date('2026-11-16T23:30:00Z'))).toBe(1);
  });

  it('puts an early-morning order in that day\'s revenue', () => {
    const order: any = {
      id: 'o1', code: 'DH', customerId: 'c', customerName: 'A', customerPhone: '', customerType: 'B2C', branchId: 'ALL',
      channel: 'Zalo', priceTier: 'LE', items: [], subtotal: 100, discountAmount: 0, shippingFee: 0, total: 100,
      paidAmount: 100, paymentStatus: 'Đã thanh toán', payments: [], status: 'Đã xác nhận', createdAt: '2026-11-16T23:30:00.000Z',
    };
    const d = commerceDashboard([], [order], [], '2026-11-17', '2026-11-17', new Date('2026-11-17T05:00:00Z'));
    expect(d.revenue).toBe(100);
  });
});
