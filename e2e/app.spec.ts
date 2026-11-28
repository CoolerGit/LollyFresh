import { test, expect, type Page } from '@playwright/test';

const WIDTHS = [390, 768, 1440];
const setRole = async (page: Page, role: 'Driver' | 'Factory' | 'Retailer') => {
  await page.locator('.role:visible').getByRole('button', { name: role }).click();
};

test('overview puts the at-risk lot first and names it in the hero', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'At risk now' })).toBeVisible();
  await expect(page.locator('.ticket').first()).toContainText('Tomato');
  await expect(page.locator('.ticket').first()).toContainText('At risk');
});

test('driver creates a lot, records with the simulator, logs a knock, ends the trip', async ({ page }) => {
  await page.goto('/new');
  await page.getByRole('button', { name: 'Create lot and start trip' }).click();
  await expect(page.getByText('Enter what is in the crate')).toBeVisible();
  await expect(page.locator('#nl-produce')).toBeFocused();

  await page.locator('#nl-produce').fill('Tomatoes');
  await expect(page.getByRole('heading', { name: 'Profile for this lot' })).toBeVisible();
  await page.locator('#nl-quantity').fill('25');
  await page.locator('#nl-origin').fill('Test farm');
  await page.locator('#nl-destination').fill('Test packhouse');
  await page.locator('#nl-driver').fill('Pranav');
  await page.locator('#nl-device_id').fill('E2E-1');
  await page.getByRole('button', { name: 'Create lot and start trip' }).click();

  await expect(page).toHaveURL(/\/trip\/LF-\d{4}$/);
  const code = page.url().split('/').pop()!;
  await page.getByRole('button', { name: 'Run simulator' }).click();
  await expect(page.getByText('Simulator running')).toBeVisible();
  await page.getByRole('button', { name: 'Knock' }).click();
  await expect(page.getByText(/^(?:[4-9]|\d{2,}) readings this session/)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/All uploaded/)).toBeVisible({ timeout: 10_000 });
  const check = page.getByRole('region', { name: 'Sensor check' });
  await expect(check.locator('li', { hasText: 'Produce temperature' })).toContainText('Reporting', { timeout: 10_000 });
  await expect(check).toContainText('LED Amber: event flagged'); // the knock above, within 30 s
  await expect(page.locator('.hero-figure .value')).not.toHaveText('–', { timeout: 15_000 });

  await page.locator('.endbar').getByRole('button', { name: 'End trip' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'End trip' }).click();
  await expect(page).toHaveURL(new RegExp(`/lots/${code}$`));
  await expect(page.getByText(/Arrived at factory\./)).toBeVisible();
  await expect(page.locator('.hero-figure').first()).not.toContainText('No readings yet');
});

test('factory splits and dispatches; retailer receives and sees a sell-by', async ({ page }) => {
  await page.goto('/lots/LF-1907'); // seeded onions, already in storage
  await setRole(page, 'Factory');
  await page.getByRole('button', { name: 'Split lot' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.locator('#sp-d0').fill('Shop North');
  await dlg.locator('#sp-d1').fill('Shop South');
  await dlg.getByRole('button', { name: 'Split lot' }).click();
  await expect(page.getByText(/split from/)).toBeVisible();
  await expect(page.locator('.timeline')).toContainText('Farm to factory');

  await page.getByRole('button', { name: 'Send to retailer' }).click();
  await page.locator('#l2-dest').fill('Shop North');
  await page.locator('#l2-driver').fill('Bo');
  await page.locator('#l2-dev').fill('E2E-2');
  await page.getByRole('dialog').getByRole('button', { name: 'Start retail trip' }).click();
  await expect(page.getByText(/In transit\./)).toBeVisible();

  await setRole(page, 'Retailer');
  await page.getByRole('button', { name: 'Mark received' }).click();
  await expect(page.getByText(/At retailer\./)).toBeVisible();
  await expect(page.getByText(/Sell within \d+ days/)).toBeVisible();
});

test('a lot code that does not exist explains itself', async ({ page }) => {
  await page.goto('/');
  await setRole(page, 'Factory');
  await page.locator('#find-code').fill('9999');
  await page.getByRole('button', { name: 'Open lot' }).click();
  await expect(page.getByText('No lot with code LF-9999')).toBeVisible();
});

test('lots filter and search narrow the list and stay in the URL', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/lots');
  await page.getByRole('button', { name: 'At retailers' }).click();
  await expect(page).toHaveURL(/f=at_retail/);
  const rows = page.locator('tbody tr');
  const before = await rows.count();
  expect(before).toBeGreaterThanOrEqual(2);
  await page.getByLabel('Search by code or produce').fill('LF-5120');
  await expect(rows).toHaveCount(1);
});

test('editing a produce profile saves it', async ({ page }) => {
  await page.goto('/profiles');
  await page.locator('article', { hasText: 'Potato (Folva)' }).getByRole('button', { name: 'Edit' }).click();
  await page.locator('#pe-shelf').fill('11');
  await page.getByRole('button', { name: 'Save profile' }).click();
  await expect(page.getByText(/Potato \(Folva\) saved\./)).toBeVisible();
  await expect(page.locator('article', { hasText: 'Potato (Folva)' })).toContainText('11.0');
});

for (const w of WIDTHS) {
  test(`every screen at ${w}px fits without horizontal scroll`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: w === 390 ? 844 : w === 768 ? 1024 : 900 });
    const screens: [string, string][] = [['overview', '/'], ['lots', '/lots'], ['new', '/new'], ['profiles', '/profiles'], ['detail', '/lots/LF-3315'], ['trip', '/trip/LF-2481']];
    for (const [name, path] of screens) {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(400);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${name} overflows at ${w}px`).toBeLessThanOrEqual(0);
      await page.screenshot({ path: `test-results/shots/${name}-${w}.png`, fullPage: true });
    }
  });
}
