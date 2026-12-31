import { test, expect } from '@playwright/test';
import { bootEditor, menuCommand } from './helpers.js';

/**
 * A visitor who arrives through a public share link has no session. Nothing
 * forces a sign-in, but the account chip offers one, and starting a document
 * of their own opens the prompt.
 */
test('an anonymous visitor is offered sign-in, never forced', async ({
  page,
}) => {
  // The hosted Worker answers 401 for a visitor with no session.
  await page.route(
    (url) => url.pathname === '/api/me',
    (route) =>
      route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: '{}',
      }),
  );
  page.on('dialog', (dialog) => void dialog.accept());
  await bootEditor(page);

  const chip = page.locator('#userChip');
  await expect(chip).toBeVisible();
  await expect(chip).toHaveText(/Sign in/);
  const prompt = page.locator('#signInPrompt');
  await expect(prompt).toBeHidden();

  // Starting a new document opens the prompt, and the editor still works.
  await menuCommand(page, 'file.new');
  await expect(prompt).toBeVisible();
  await expect(prompt).toContainText(
    'Sign in to save to your workspace, share links and connect AI agents.',
  );
  await expect(prompt.locator('#signInGo')).toHaveAttribute(
    'href',
    '/login?go=%2F',
  );
  await page.keyboard.press('Escape');
  await expect(prompt).toBeHidden();
  await page.locator('.pitem').first().click(); // still editable, signed out
  await expect(page.locator('#saved')).toHaveText('✓ saved');

  // The chip reopens it on demand.
  await chip.click();
  await expect(prompt).toBeVisible();
});

test('on a phone the sign-in chip still says Sign in', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route(
    (url) => url.pathname === '/api/me',
    (route) =>
      route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: '{}',
      }),
  );
  await bootEditor(page);
  const chip = page.locator('#userChip');
  await expect(chip).toBeVisible();
  // The words are on screen, not only in the markup.
  expect((await chip.innerText()).trim()).toBe('Sign in');
  const box = (await chip.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(390);
});

test('no sign-in chip without the hosted backend', async ({ page }) => {
  await bootEditor(page);
  await expect(page.locator('#userChip')).toBeHidden();
  page.on('dialog', (dialog) => void dialog.accept());
  await menuCommand(page, 'file.new');
  await expect(page.locator('#signInPrompt')).toHaveCount(0);
});

test('the account button and menu show the Google name or fallback and keep GitHub usernames', async ({
  page,
}) => {
  const google = { provider: 'google', login: 'google_a1B2c3D4e5F6g7H8' };
  const cases = [
    {
      user: { ...google, name: '  Sam Rivera  ' },
      chip: 'Sam Rivera',
      label: 'Sam Rivera (Google)',
    },
    { user: google, chip: 'Google account', label: 'Google account' },
    {
      user: { provider: 'github', login: 'octocat', name: 'The Octocat' },
      chip: 'octocat',
      label: 'octocat',
    },
  ];
  let current = cases[0]!.user;
  await page.route(
    (url) => url.pathname === '/api/me',
    (route) => route.fulfill({ json: current }),
  );
  const button = page.locator('#userChip');
  for (const { user, chip, label } of cases) {
    current = user;
    await page.goto('/');
    await expect(button.locator('#userName')).toHaveText(chip);
    await expect(button).toHaveAccessibleName(chip + ', account menu');
    await expect(button).toHaveAttribute(
      'title',
      'Signed in as ' + (user.provider === 'google' ? label : '@' + label),
    );
    await button.click();
    await expect(page.locator('.menu-layer .menu-heading')).toHaveText(
      'Signed in as ' + label,
    );
    await expect(
      page.getByRole('group', { name: 'Signed in as ' + label, exact: true }),
    ).toBeVisible();
    await page.keyboard.press('Escape');
  }
});
