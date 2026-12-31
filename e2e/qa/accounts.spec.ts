import { expect, test, type BrowserContext } from '@playwright/test';
import { exerciseCloudCopy } from '../cloud-copy.js';
import { checkDeployment, origin, qaSession } from './session.js';

test.beforeAll(checkDeployment);
test.afterAll(checkDeployment);
const workspaces = origin + '/api/workspaces';
async function status(context: BrowserContext, url = workspaces) {
  return (await context.request.get(url, { maxRedirects: 0 })).status();
}

for (const round of [1, 2] as const) {
  test(
    'guest draft, account isolation and expiry, round ' + round,
    async ({ browser }) => {
      const qa = qaSession(round);
      const contexts: BrowserContext[] = [];
      async function fresh() {
        const context = await browser.newContext({ baseURL: origin });
        contexts.push(context);
        return context;
      }
      try {
        const alice = await fresh();
        const page = await alice.newPage();
        await page.goto('/try');
        const chip = page.locator('#userName');
        await expect(chip).toHaveText('Sign in');
        expect(await status(alice)).toBe(401);
        const title = 'QA guest draft ' + round;
        const field = page.locator('#docTitle');
        await field.fill(title);
        await field.press('Enter');
        const nodes = page.locator('#page-canvas [data-tds-node]');
        const before = await nodes.count();
        await page.locator('.pitem[data-type="ec"]').first().click();
        await expect(nodes).toHaveCount(before + 1);
        await expect(page.locator('#saved')).toHaveText('✓ saved');

        await qa.signIn(alice, 'alice');
        await page.goto('/');
        await expect(chip).toHaveText(/^qa_.*_alice$/);
        await expect(field).toHaveValue(title);
        await expect(nodes).toHaveCount(before + 1);
        await expect(page.locator('#workspaceLabel')).toHaveText('Local only');
        page.once('dialog', (dialog) => void dialog.accept());
        const created = page.waitForResponse(
          (r) => r.url() === workspaces && r.request().method() === 'POST',
        );
        await page.keyboard.press('Control+s');
        const response = await created;
        expect(response.status()).toBe(201);
        await expect(page.locator('#workspaceLabel')).toHaveText('Cloud · r0');
        const { id } = await response.json();
        expect(id).toMatch(/^w_[a-z0-9]+$/);
        const url = workspaces + '/' + id;
        const other = await fresh();
        await qa.signIn(other, 'alice');
        const saved = await other.request.get(url);
        expect(saved.status()).toBe(200);
        const { document } = await saved.json();
        expect(document.title).toBe(title);
        expect(document.pages[0].nodes).toHaveLength(before + 1);

        const bob = await fresh();
        await qa.signIn(bob, 'bob');
        const list = await bob.request.get(workspaces);
        expect(list.status()).toBe(200);
        expect(await list.json()).toEqual([]);
        expect(await status(bob, url)).toBe(404);

        await page.locator('#userChip').click();
        await page
          .locator('.menu-layer [data-command="account.signOut"]')
          .click();
        await expect.poll(() => status(alice)).toBe(401);
        expect(await status(other, url)).toBe(200);
        await qa.signIn(other, 'alice', true);
        expect(await status(other, url)).toBe(200);
        await expect
          .poll(() => status(other, url), { timeout: 15_000 })
          .toBe(401);
        await qa.signIn(other, 'alice');
        expect(await status(other, url)).toBe(200);

        const editor = await other.newPage();
        await editor.goto('/');
        await expect(editor.locator('#userName')).toHaveText(/^qa_.*_alice$/);
        const { original, copy } = await exerciseCloudCopy(editor);
        for (const [workspace, revisions] of [
          [original, [1, 2]],
          [copy, [1]],
        ] as const) {
          const endpoint = workspaces + '/' + workspace;
          const history = await other.request.get(
            endpoint + '/changes?since=0',
          );
          expect(history.status()).toBe(200);
          const { changes } = await history.json();
          expect(
            changes.map((change: { revision: number }) => change.revision),
          ).toEqual(revisions);
          expect(await status(bob, endpoint)).toBe(404);
        }
      } finally {
        await Promise.allSettled(contexts.map((context) => context.close()));
        await qa.cleanup();
      }
    },
  );
}
