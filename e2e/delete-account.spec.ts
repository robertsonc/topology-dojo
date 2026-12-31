import { expect, test } from '@playwright/test';
import { signSession } from '../src/server/session.js';
import {
  buildWorkerBundle,
  startMiniflare,
} from '../src/testing/worker-harness.js';
import { bootEditor } from './helpers.js';

// Serve the actual Worker form and its security headers inside the editor
// test. Only the storage RPC is stubbed here. The Worker tests exercise it
// against disposable KV and Durable Objects.
test('account deletion requires confirmation and browser clearing is opt-in', async ({
  page,
}) => {
  const secret = 'local-session-test';
  const cookie =
    'tdg_session=' +
    (await signSession({ uid: '456', login: 'test-owner' }, secret));
  const h = await startMiniflare({
    bundle: await buildWorkerBundle(`
      import { defaultHandler } from './worker/default-handler.ts';
      export default {
        fetch(request,env,ctx){
          const registry = { accountVersion:async()=>'', purgeAccount:async uid=>uid==='456'?'deleted':'stale' };
          return defaultHandler.fetch(request,{ ...env, TOPOLOGY_REGISTRY:{getByName:()=>registry} },ctx);
        }
      };
    `),
    vars: { GITHUB_CLIENT_SECRET: secret },
  });
  let submissions = 0;
  try {
    await page.route('**/api/me*', (route) =>
      route.fulfill({ json: { login: 'test-owner', uid: '456' } }),
    );
    await page.route('**/account/delete', async (route) => {
      const request = route.request();
      if (request.method() === 'POST') submissions++;
      const res = await h.fetch(request.url(), {
        headers: { ...request.headers(), cookie },
        method: request.method(),
        body: request.postData() ?? undefined,
      });
      await route.fulfill({
        status: res.status,
        headers: Object.fromEntries(res.headers.entries()),
        body: await res.text(),
      });
    });
    await bootEditor(page);
    await page.evaluate(() => localStorage.setItem('local-copy', 'keep'));
    async function open() {
      await page.locator('#userChip').click();
      await page
        .locator('.menu-layer [data-command="account.deleteData"]')
        .click();
      await expect(
        page.getByRole('heading', { name: 'Delete all my data' }),
      ).toBeVisible();
      await expect(
        page.getByText('@test-owner', { exact: true }),
      ).toBeVisible();
    }
    await open();
    await page.getByRole('link', { name: 'Cancel' }).click();
    await expect(page.locator('#userChip')).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('local-copy'))).toBe(
      'keep',
    );
    await open();
    await page.setViewportSize({ width: 320, height: 640 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(320);
    const clear = page.getByRole('checkbox');
    await expect(clear).not.toBeChecked();
    const confirm = page.getByRole('textbox', { name: /Type DELETE/ });
    const submit = page.getByRole('button', { name: 'Delete all my data' });
    await confirm.fill('delete');
    await submit.click();
    await expect(confirm).toBeFocused();
    expect(submissions).toBe(0);
    await clear.check();
    await confirm.fill('DELETE');
    await submit.click();
    await expect(
      page.getByRole('heading', { name: 'Account data deleted' }),
    ).toBeVisible();
    await expect(page.locator('#local-status')).toContainText('were cleared');
    expect(submissions).toBe(1);
    expect(
      await page.evaluate(() => localStorage.getItem('local-copy')),
    ).toBeNull();
  } finally {
    await h.dispose();
  }
});
