import { expect, test } from '@playwright/test';
import { landingPage } from '../worker/landing.js';

test.beforeEach(async ({ page }) => {
  // Supply the Worker entry point under Vite. Assets use their real public paths.
  await page.route('**/landing-test', async (route) => {
    const pageResponse = landingPage({
      mode: 'front',
      providers: [{ label: 'GitHub', href: '/auth/github?go=%2F' }],
      tryHref: '/try',
    });
    await route.fulfill({
      body: await pageResponse.text(),
      headers: Object.fromEntries(pageResponse.headers),
    });
  });
});

test('a guest can explore a path and opt into Atlas playback', async ({
  page,
}) => {
  const loops: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/showcase/')) loops.push(path);
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/landing-test');
  const second = page.getByRole('button', { name: 'Via Spine 02' });
  await second.click();
  await expect(second).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.route.path2')).toHaveCSS('display', 'inline');
  await expect(page.locator('.route.path1')).toHaveCSS('display', 'none');
  await page.getByRole('button', { name: 'Next examples' }).click();
  await expect(
    page.getByRole('button', { name: 'Previous examples' }),
  ).toBeEnabled();
  await page.setViewportSize({ width: 375, height: 812 });
  await page.getByRole('button', { name: 'View all 10' }).click();
  const card = page.getByRole('link', { name: 'Preview 1.6 Tb/s dark fiber' });
  await card.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  expect(loops).toEqual([]);
  await expect(
    dialog.getByRole('link', { name: 'Download JSON' }),
  ).toHaveAttribute('href', /\/landing\/atlas\/02-dark-fiber\.json$/);
  await dialog.getByRole('button', { name: 'Play paths' }).click();
  await expect.poll(() => loops).toEqual(['/showcase/02-dark-fiber.webp']);
  await page.keyboard.press('ArrowRight');
  await expect(dialog.getByRole('heading')).toHaveText('Seattle design studio');
  await expect(
    dialog.getByRole('button', { name: 'Play paths' }),
  ).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  await expect(card).toBeFocused();
});

test('review is local and only the chosen uplinks are shown', async ({
  page,
}) => {
  const calls: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/') || path.startsWith('/mcp')) calls.push(path);
  });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/landing-test');
  const mode = (name: string) =>
    page.getByRole('button', { name, exact: true });
  await expect(mode('Human')).toHaveAttribute('aria-pressed', 'true');
  await mode('Human + Agent Collab').click();
  const change = page.getByRole('checkbox');
  await expect(change).toHaveCount(2);
  await change.first().uncheck();
  await change.last().uncheck();
  await expect(mode('Accept selected')).toBeDisabled();
  await change.first().check();
  await expect(page.locator('[data-add="leaf2-app1"]')).toBeVisible();
  await expect(page.locator('[data-add="leaf3-db2"]')).toHaveCSS(
    'display',
    'none',
  );
  await mode('Accept selected').click();
  await expect(
    page.getByRole('link', { name: 'Download revised Kansas City JSON' }),
  ).toHaveAttribute('href', '/landing/review/kansas-city-1.json');
  await mode('Reset sample').click();
  await expect(change.last()).toBeChecked();
  await mode('Agent via MCP').click();
  await expect(mode('Copy MCP URL')).toBeVisible();
  await expect(mode('Copy example prompt')).toBeVisible();
  await expect(page.locator('#prompt')).toContainText('App 01 to DB 02');
  await mode('Human').click();
  await expect(mode('Via Spine 01')).toBeVisible();
  expect(calls).toEqual([]);
});

test('the sign-in page offers each configured provider and guest entry on desktop and mobile', async ({
  page,
}) => {
  const providers = ['GitHub', 'Google', 'Apple', 'Microsoft'].map((label) => ({
    label,
    href: '/auth/' + label.toLowerCase() + '?go=%2Fkeys',
  }));
  await page.route('**/login-test', async (route) => {
    const response = landingPage({ mode: 'login', providers, tryHref: '/try' });
    await route.fulfill({
      body: await response.text(),
      headers: Object.fromEntries(response.headers),
    });
  });
  await page.goto('/login-test');
  await expect(
    page.getByRole('main').getByRole('link', { name: 'Privacy Policy' }),
  ).toHaveAttribute('href', '/privacy/');
  await expect(
    page.getByRole('heading', { name: 'Sign in', exact: true }),
  ).toBeVisible();
  for (const width of [1280, 375, 320]) {
    await page.setViewportSize({ width, height: 800 });
    for (const { label, href } of providers) {
      const link = page.getByRole('link', {
        name: 'Sign in with ' + label,
        exact: true,
      });
      await expect(link).toBeVisible();
      await expect(link).toHaveAttribute('href', href);
      expect(await link.evaluate((a) => a.scrollWidth <= a.clientWidth)).toBe(
        true,
      );
    }
    await expect(
      page.getByRole('link', { name: 'Continue without an account' }),
    ).toHaveAttribute('href', '/try');
  }
  expect(
    await page
      .locator('.providers img')
      .evaluateAll((imgs) =>
        imgs.every((img) => (img as HTMLImageElement).naturalWidth > 0),
      ),
  ).toBe(true);
});

test('guests can read the privacy policy and find the deletion contact without signing in', async ({
  page,
}) => {
  await page.goto('/landing-test');
  await page
    .getByRole('contentinfo')
    .getByRole('link', { name: 'Privacy Policy' })
    .click();
  await expect(page).toHaveURL(/\/privacy\/$/);
  await expect(page.getByText('Draft for review')).toHaveCount(0);
  await expect(
    page.getByRole('heading', { name: 'Privacy Policy', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Signing in with Google' }),
  ).toBeVisible();
  await expect(
    page.getByRole('link', { name: 'dojo@harnessed.cloud' }),
  ).toHaveAttribute('href', 'mailto:dojo@harnessed.cloud');
  await page.setViewportSize({ width: 320, height: 700 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});
