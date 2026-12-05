/**
 * Open a learner's profile from the students page by name. The page lists nothing until a class
 * is picked or something is typed, so search first (the e2e fixtures know no student ids), then
 * click the exact match. The search matches the first name or the last name on its own, never the
 * two together, so type only the first word.
 */
export async function openStudentByName(page, name) {
  await page.goto('/academic/students');
  await page.getByPlaceholder(/search name/i).fill(name.split(' ')[0]);
  await page.getByText(name, { exact: true }).first().click();
}
