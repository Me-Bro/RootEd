import { buildReceiptView } from '../utils/receiptLines.js';

const base = {
  tenantName: 'Quiet Corner',
  receiptNumber: 'RCP-1',
  paymentDate: new Date('2026-05-11T05:00:00Z'),
  amount: 1200,
  paymentMethod: 'cash',
};

describe('receipt registration number (R18)', () => {
  test('the centre setting is printed when set', () => {
    const v = buildReceiptView({ ...base, registrationNo: 'REG/9', profile: {} });
    expect(v.registrationNumber).toBe('REG/9');
  });

  test('the organization profile number is the fallback, never both', () => {
    const fallback = buildReceiptView({ ...base, profile: { registrationNumber: 'PROF-1' } });
    expect(fallback.registrationNumber).toBe('PROF-1');
    const both = buildReceiptView({
      ...base,
      registrationNo: 'REG/9',
      profile: { registrationNumber: 'PROF-1' },
    });
    expect(both.registrationNumber).toBe('REG/9');
  });

  test('nothing is printed when neither is set', () => {
    expect(buildReceiptView({ ...base, profile: {} }).registrationNumber).toBeNull();
  });
});
