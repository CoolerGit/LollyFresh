import { test, expect, type Page } from '@playwright/test';

const setRole = async (page: Page, role: 'Driver' | 'Warehouse' | 'Retailer') => {
  await page.locator('.role:visible').getByRole('button', { name: role }).click();
};

test('a clean simulated mission stays connected across Driver, Warehouse and Retailer views', async ({ page }) => {
  // The fresh app deliberately has no operational data. The driver creates the one mission.
  await page.goto('/new');
  await page.locator('#mission-produce').fill('Tomatoes');
  await page.locator('#mission-quantity').fill('120');
  await page.locator('#mission-driver').fill('Aarav');
  await page.getByRole('button', { name: 'Start farm-to-warehouse mission' }).click();

  await expect(page).toHaveURL(/\/trip\/LF-\d{4}$/);
  const code = page.url().split('/').pop()!;
  await expect(page.getByRole('heading', { name: 'Simulated conditions' })).toBeVisible();
  await expect(page.getByText('Simulated stream running')).toBeVisible();
  await expect(page.getByText('All uploaded')).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('.hero-figure .value')).not.toHaveText('–', { timeout: 10_000 });

  // Driver records first arrival. Ending drains the simulator queue before saving a snapshot.
  await page.locator('.endbar').getByRole('button', { name: 'End trip' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'End trip' }).click();
  await expect(page).toHaveURL(/\/$/);

  // Warehouse receives and stores it, but cannot start the driver's retail journey.
  await setRole(page, 'Warehouse');
  await page.goto(`/lots/${code}`);
  await page.getByRole('button', { name: 'Receive and store' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Start storage' }).click();
  await expect(page.getByText('Ready for driver pickup', { exact: true })).toBeVisible();

  // A driver owns the second leg as well.
  await setRole(page, 'Driver');
  await page.goto('/');
  await page.getByRole('button', { name: 'Start retailer delivery' }).click();
  await page.getByRole('dialog').locator('#pickup-driver').fill('Aarav');
  await page.getByRole('dialog').getByRole('button', { name: 'Start retailer journey' }).click();
  await expect(page).toHaveURL(new RegExp(`/trip/${code}$`));
  await expect(page.getByRole('heading', { name: 'Simulated conditions' })).toBeVisible();
  await expect(page.getByText('Simulated stream running')).toBeVisible();
  await expect(page.getByText('All uploaded')).toBeVisible({ timeout: 10_000 });
  await page.locator('.endbar').getByRole('button', { name: 'End trip' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'End trip' }).click();

  // Retailer is read-only for the delivery and can inspect the immutable arrival record.
  await setRole(page, 'Retailer');
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Incoming produce' })).toBeVisible();
  await expect(page.getByText(code)).toBeVisible();
  await expect(page.getByText('In store', { exact: true })).toBeVisible();
  await page.goto(`/lots/${code}`);
  await expect(page.getByText('Recorded at arrival')).toBeVisible();
  await expect(page.getByText('How we know')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Lots' })).toHaveCount(0);
});
