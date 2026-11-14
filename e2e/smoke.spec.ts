import { test, expect } from './fixtures/extension';

test('extension surfaces load without CSP errors and expose live progress semantics', async ({ context, extensionId }) => {
  for (const pagePath of ['popup.html', 'sidebar.html', 'welcome.html']) {
    const errors: string[] = [];
    const cspErrors: string[] = [];
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      const text = message.text();
      if (/content security policy|refused to (?:execute|load).*(?:script|style)/i.test(text)) {
        cspErrors.push(text);
      }
    });
    await page.goto(`chrome-extension://${extensionId}/${pagePath}`, { waitUntil: 'domcontentloaded' });

    if (pagePath !== 'welcome.html') {
      await expect(page.locator('#connectionStatus')).toHaveAttribute('role', 'status');
      await expect(page.locator('#connectionStatus')).toHaveAttribute('aria-live', 'polite');
      await expect(page.locator('#progressDetails')).toHaveAttribute('aria-atomic', 'true');
      await expect(page.locator('#progressFill')).toHaveJSProperty('value', 0);
      await expect(page.locator('#progressFill')).toHaveAttribute('min', '0');
      await expect(page.locator('#progressFill')).toHaveAttribute('max', '100');
      await expect(page.locator('#progressFill')).toHaveAttribute('aria-labelledby', 'progressDetails');

      const settingsButton = page.locator('#settingsBtn');
      await settingsButton.focus();
      await expect(settingsButton).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(settingsButton).toHaveAttribute('aria-expanded', 'true');
    }

    expect(errors).toEqual([]);
    expect(cspErrors).toEqual([]);
    await page.close();
  }
});
