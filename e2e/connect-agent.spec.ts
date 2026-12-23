import { test, expect } from '@playwright/test';
import { bootEditor, menuCommand } from './helpers.js';

test('File opens client setup with no automatic sharing or approval', async ({
  page,
}) => {
  await bootEditor(page);
  const requests: string[] = [];
  page.on('request', (request) => {
    if (
      request.method() !== 'GET' ||
      new URL(request.url()).origin !== new URL(page.url()).origin
    )
      requests.push(request.url());
  });
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', { value: undefined }),
  );
  await menuCommand(page, 'file.connect');
  const panel = page.getByRole('dialog', { name: 'Connect an agent' });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Codex CLI' })).toBeFocused();
  await expect(
    panel.getByRole('button', { name: 'Copy verification prompt' }),
  ).toBeHidden();
  await expect(
    panel.getByRole('link', { name: 'Connected apps' }),
  ).toHaveAttribute(
    'href',
    'https://topology-dojo.harnessed.cloud/connections',
  );

  await panel.getByRole('button', { name: 'Claude Code' }).click();
  await panel.getByRole('button', { name: 'Copy command' }).click();
  await expect(panel.getByRole('status')).toContainText('Choose Copy');
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(
    'claude mcp add --transport http topology-dojo https://topology-dojo.harnessed.cloud/mcp',
  );
  // Exercise all the remaining choices together without waiting through a
  // fresh auto-animation check for every button in the same group.
  const clients = await panel.evaluate((root) => {
    const choices = root.querySelectorAll<HTMLButtonElement>(
      '[role="group"] button',
    );
    return [...choices].map((choice) => {
      choice.click();
      const safe = [...root.querySelectorAll('a')].every(
        (a) =>
          a.relList.contains('noreferrer') && a.relList.contains('noopener'),
      );
      return safe && choice.getAttribute('aria-pressed') === 'true'
        ? choice.textContent
        : null;
    });
  });
  expect(clients).toEqual([
    'Codex CLI',
    'Claude Code',
    'VS Code',
    'Cursor',
    'ChatGPT web',
    'Claude web',
    'Other client',
  ]);
  await panel.getByRole('link', { name: 'Connected apps' }).focus();
  await page.keyboard.press('Tab');
  await expect(panel.getByRole('button', { name: 'Close' })).toBeFocused();
  await page.setViewportSize({ width: 360, height: 640 });
  await panel.getByRole('button', { name: 'Codex CLI' }).click();
  expect(
    await panel
      .locator('.dialog-body')
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  expect(requests).toEqual([]);
});

test('a changed hosted revision must be reviewed before copying the prompt', async ({
  page,
  baseURL,
}) => {
  // Serve the component on an intercepted staging origin. Every module comes
  // from local Vite. The test never talks to a remote Worker or MCP client.
  const staging = 'https://topology-dojo-staging.robertson-corey.workers.dev';
  await page.route('**/*', async (route) => {
    const { pathname, search } = new URL(route.request().url());
    if (pathname === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><title>Fixture</title><body></body>',
      });
    if (!pathname.startsWith('/src/')) return route.abort();
    const response = await page.request.get(
      new URL(pathname + search, baseURL).href,
    );
    return route.fulfill({ response });
  });
  await page.goto(staging);
  await page.evaluate(async (path) => {
    const { openConnectAgent } = (await import(
      /* @vite-ignore */ path
    )) as typeof import('../src/ui/connect-agent.js');
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: (text: string) => {
          document.body.dataset.copied = text;
        },
      },
    });
    document.body.dataset.revision = '12';
    openConnectAgent(() => ({
      workspaceId: 'w_123',
      pageId: 'p7',
      revision: Number(document.body.dataset.revision),
    }));
  }, '/src/ui/connect-agent.ts');
  const prompt = page.getByRole('textbox', { name: 'Verification prompt' });
  await expect(prompt).toHaveValue(/w_123.*p7.*revision 12/);
  await expect(
    page.getByRole('link', { name: 'Connected apps' }),
  ).toHaveAttribute('href', staging + '/connections');
  await page.evaluate(() => {
    document.body.dataset.revision = '13';
  });
  const copy = page.getByRole('button', { name: 'Copy verification prompt' });
  await copy.click();
  await expect(prompt).toHaveValue(/revision 13/);
  expect(
    await page.evaluate(() => document.body.dataset.copied),
  ).toBeUndefined();
  await copy.click();
  expect(await page.evaluate(() => document.body.dataset.copied)).toBe(
    await prompt.inputValue(),
  );
});

test('the thumbnail draws paths from coordinates and falls back for invalid data', async ({
  page,
}) => {
  await bootEditor(page);
  const result = await page.evaluate(async (path) => {
    const { drawThumbnail } = (await import(
      /* @vite-ignore */ path
    )) as typeof import('../src/workspace/thumbnail.js');
    const thumb = drawThumbnail('5,32 107,32|5,32,107,32');
    document.body.append(thumb);
    return {
      paths: [...thumb.querySelectorAll('path')].map((el) =>
        el.getAttribute('d'),
      ),
      shape: thumb.getAttribute('viewBox'),
      neutral:
        drawThumbnail('<script>alert(1)</script>').outerHTML ===
        drawThumbnail().outerHTML,
    };
  }, '/src/workspace/thumbnail.ts');
  expect(result).toEqual({
    paths: ['M5 32L107 32', 'M5 32h0M107 32h0'],
    shape: '0 0 112 64',
    neutral: true,
  });
});
