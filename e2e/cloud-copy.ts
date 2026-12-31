import { expect, type Page } from '@playwright/test';
import { menuCommand } from './helpers.js';

export async function nameDiagram(page: Page, value: string) {
  const input = page.getByRole('textbox', { name: 'Diagram name' });
  await expect(input).toBeFocused();
  await input.fill(value);
  await input.press('Enter');
  await expect(input).toBeHidden();
}

// I04 runs both with the browser API fixture and with a disposable account.
export async function exerciseCloudCopy(page: Page) {
  const title = page.locator('#docTitle');
  const nodes = page.locator('#page-canvas [data-tds-node]');
  const status = page.locator('#workspaceLabel');
  async function create(command: string, name: string) {
    await menuCommand(page, command);
    const response = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === '/api/workspaces' &&
        r.request().method() === 'POST',
    );
    await nameDiagram(page, name);
    const snapshot = await (await response).json();
    await expect(title).toHaveValue(name);
    await expect(status).toHaveText('Cloud · r0');
    expect(snapshot.id).toBeTruthy();
    return snapshot.id as string;
  }
  async function open(name: string, revision: number) {
    await menuCommand(page, 'file.diagrams');
    const row = page
      .getByRole('article')
      .filter({ has: page.getByText(name, { exact: true }) });
    await row.getByRole('button', { name: 'Open', exact: true }).click();
    await expect(title).toHaveValue(name);
    await expect(status).toHaveText('Cloud · r' + revision);
    await expect(nodes).toHaveCount(1);
  }
  async function save(revision: number) {
    await page.keyboard.press('Control+s');
    await expect(status).toHaveText('Cloud · r' + revision);
  }
  const original = await create('file.newCloud', 'Original fabric');
  await expect(nodes).toHaveCount(0);
  await page.locator('.pitem[data-type="ec"]').first().click();
  await expect(nodes).toHaveCount(1);
  await save(1);
  const copy = await create('file.saveAs', 'Copied fabric');
  expect(copy).not.toBe(original);
  await expect(nodes).toHaveCount(1);
  await title.fill('Edited copy');
  await title.press('Enter');
  await save(1);
  await open('Original fabric', 1);
  await title.fill('Edited original');
  await title.press('Enter');
  await save(2);
  await open('Edited copy', 1);
  await open('Edited original', 2);
  return { original, copy };
}
