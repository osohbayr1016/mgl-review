export async function openAssigneePicker(page) {
  const menu = page.locator('#assigneeMenu');
  if (await menu.isHidden()) await page.getByRole('button', {name:/^(Add people|Assign to)$/}).click();
  await menu.waitFor();
  return menu.getByRole('option');
}

export async function pickAssignee(page, id) {
  await openAssigneePicker(page);
  await page.locator(`#assigneeSuggestions [data-assignee-id="${id}"]`).click();
}
