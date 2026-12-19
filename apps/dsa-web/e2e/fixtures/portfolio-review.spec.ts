import { expect, test } from '@playwright/test';

test('review keeps chart and ledger accessible when switching cycles and panels', async ({ page }, testInfo) => {
  const items = ['510300', '159915'].map((code, id) => ({
    id: id + 1, code, account_id: 1, account_name: '模拟账户', opened: '2026-01-05', days: 32,
    closed: id ? '2026-02-06' : null, currency: 'CNY', buy_count: 1, sell_count: id,
    quantity: id ? 0 : 1000, cost: id ? 0 : 3150, dividends: 0, realized: 0, buy_amount: 3150, sell_amount: 0,
  }));
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (!path.startsWith("/api/")) return route.continue();
    const cycle = items[Number(path.split('/').pop()) - 1];
    const json = path.endsWith('/auth/status') ? { authEnabled: false, loggedIn: true, setupState: 'no_password' }
      : path.endsWith('/reviews') ? { items } : path.endsWith('/accounts') ? { accounts: [{ id: 1, name: '模拟账户' }] }
      : cycle ? { ...cycle, period: url.searchParams.get('period'), review: {}, indicators: [], unrealized: 120,
        trades: [{ id: 1, date: cycle.opened, price: 3.15, quantity: 1000, amount: 3150, fee: 1, tax: 0, side: 'buy' }],
        bars: Array.from({ length: 70 }, (_, i) => {
          const open = 3 + Math.sin(i / 6) * .2;
          return { date: new Date(Date.UTC(2025, 11, i + 1)).toISOString().slice(0, 10),
            open, close: open + Math.cos(i) * .1, low: open - .12, high: open + .12, volume: 1000 + i };
        }) } : { items: [] };
    return route.fulfill({ json });
  });
  await page.goto('/portfolio?mode=review');
  const chart = page.getByTestId('index-chart');
  await expect(chart).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('review.png') });
  const plot = chart.locator('canvas').nth(1);
  const bounds = await plot.boundingBox();
  // 35 bars precede the fill, with 70 bars and 15 slots of right padding.
  await plot.click({ position: { x: bounds!.width * 35.5 / 85, y: 100 } });
  await expect(page.locator('tr[aria-selected=true]')).toContainText('2026-01-05', {timeout: 3000});
  await page.getByRole('button', { name: '复位', exact: true }).click();
  await page.getByRole('button', { name: '定位 2026-01-05 买入' }).click();
  await expect(page.locator('tr[aria-selected=true]')).toHaveCount(1);
  await page.getByRole('button', { name: '复位', exact: true }).click();
  await page.getByRole('button', { name: '季K' }).click();
  await expect(page.getByRole('button', { name: '季K' })).toHaveAttribute('aria-pressed', 'true');
  await expect(chart).toBeVisible();
  await page.getByRole('button', { name: '收起轮次' }).click();
  await page.getByRole('button', { name: '展开轮次' }).click();
  const width = await chart.evaluate(node => node.clientWidth);
  await page.getByRole('button', { name: '收起详情' }).click();
  await expect.poll(() => chart.evaluate(node => node.clientWidth)).toBeGreaterThan(width);
  await page.getByRole('button', { name: '笔记', exact: true }).click();
  await expect(page.getByLabel('复盘笔记')).toBeVisible();
  await page.getByRole('button', { name: '下一轮' }).click();
  await expect(page.getByLabel('复盘笔记')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: testInfo.outputPath('mobile.png') });
});
