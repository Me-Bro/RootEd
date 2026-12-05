import { changesPrice } from '../utils/priceFreeze.js';

const before = {
  components: [
    { label: 'Tuition', amount: 20000 },
    { label: 'Material', amount: 10000 },
  ],
  installments: [
    { label: 'I', amount: 15000, dueDate: new Date('2026-01-10') },
    { label: 'II', amount: 15000, dueDate: new Date('2026-04-10') },
  ],
};

describe('changesPrice', () => {
  test('changing a component amount is a price change', () => {
    expect(
      changesPrice(before, {
        components: [
          { label: 'Tuition', amount: 22000 },
          { label: 'Material', amount: 10000 },
        ],
      })
    ).toBe(true);
  });

  test('adding a component is a price change', () => {
    expect(
      changesPrice(before, { components: [...before.components, { label: 'Lab', amount: 1 }] })
    ).toBe(true);
  });

  test('changing installment amounts or dates is a price change', () => {
    expect(
      changesPrice(before, {
        installments: [
          { label: 'I', amount: 10000, dueDate: new Date('2026-01-10') },
          { label: 'II', amount: 20000, dueDate: new Date('2026-04-10') },
        ],
      })
    ).toBe(true);
    expect(
      changesPrice(before, {
        installments: [
          { label: 'I', amount: 15000, dueDate: new Date('2026-01-10') },
          { label: 'II', amount: 15000, dueDate: new Date('2026-05-10') },
        ],
      })
    ).toBe(true);
  });

  test('resending the same price (even as ISO strings) is not a change', () => {
    expect(
      changesPrice(before, {
        components: before.components.map((c) => ({ ...c, isOptional: false })),
        installments: before.installments.map((i) => ({
          ...i,
          dueDate: i.dueDate.toISOString(),
        })),
      })
    ).toBe(false);
  });

  test('a rename, an active toggle or a late fee change is not a price change', () => {
    expect(changesPrice(before, { name: 'New name', lateFeeEnabled: true })).toBe(false);
    expect(changesPrice(before, {})).toBe(false);
  });
});
