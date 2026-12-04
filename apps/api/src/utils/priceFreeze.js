// Is an edit to a fee structure a change of price? (TICKET-012 R15). Only the amounts the
// learner is charged count: components and installments. A rename, a late-fee tweak or an
// active toggle does not. `update` is the patch body; a field it leaves out is unchanged.

const isoDay = (d) => new Date(d).toISOString().slice(0, 10);

const componentKey = (c) => `${c.label}|${Number(c.amount)}|${Boolean(c.isOptional)}`;
const installmentKey = (i) => `${i.label}|${Number(i.amount)}|${isoDay(i.dueDate)}`;

const differs = (a = [], b = [], key) => {
  if (a.length !== b.length) return true;
  return a.some((item, idx) => key(item) !== key(b[idx]));
};

export function changesPrice(before, update) {
  if (update.components && differs(before.components, update.components, componentKey)) {
    return true;
  }
  if (update.installments && differs(before.installments, update.installments, installmentKey)) {
    return true;
  }
  return false;
}
