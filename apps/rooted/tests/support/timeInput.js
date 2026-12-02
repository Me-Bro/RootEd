/**
 * Fill the app's TimeInput (apps/rooted/src/components/ui/TimeInput.jsx): a typed `hh:mm`
 * box plus an AM/PM select, not a native <input type="time">. Callers pass the same 24-hour
 * `HH:mm` string the field's value uses, e.g. setTime(page, 'Closes at', '21:30').
 */
export async function setTime(page, label, hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const text = `${String((h % 12) + (h % 12 === 0 ? 12 : 0)).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  const box = page.getByLabel(label, { exact: true });
  await box.fill(text);
  // Input -> div.relative -> div.flex, which also holds the AM/PM select.
  await box
    .locator('xpath=../..')
    .getByRole('combobox', { name: 'AM or PM' })
    .selectOption(h >= 12 ? 'PM' : 'AM');
}
