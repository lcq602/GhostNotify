import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.route('https://www.okx.com/**', route => route.fulfill({
    json: { code: '0', data: [{ last: '123.45', open24h: '127', high24h: '130', low24h: '110' }] },
  }));
});

test('search, create a pinned message, clear read, undo and reload', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.message-item')).toHaveCount(4);
  await page.keyboard.press('Control+f');
  const search = page.getByRole('textbox', { name: '搜索消息' });
  await expect(search).toBeFocused();
  await search.fill('不存在的标题');
  await page.getByRole('button', { name: '清除筛选' }).click();
  await page.keyboard.press('Escape');
  await page.getByTitle('新建本地消息').click();
  await page.getByPlaceholder('消息标题...').fill('周五计划');
  await page.locator('.composer-select').selectOption('critical');
  await page.getByRole('button', { name: '发布' }).click();
  await page.getByTitle('只看置顶').click();
  await expect(page.locator('.message-item')).toHaveCount(1);
  await page.locator('.message-item').press('Enter');
  await expect(page.locator('.detail-title')).toHaveText('周五计划');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '清理已读' }).click();
  await expect(page.locator('.message-item')).toHaveCount(1);
  await page.getByRole('button', { name: '撤销' }).click();
  await page.reload();
  await expect(page.locator('.message-item')).toHaveCount(5);
  await expect(page.locator('.message-title').first()).toHaveText('周五计划');
});

test('load more, then reset the page size on filter change', async ({ page }) => {
  await page.goto('/');
  const demo = page.getByTitle('发送一条模拟消息');
  for (let n = 0; n < 10; n++) await demo.click();
  await expect(page.locator('.message-item')).toHaveCount(12);
  await page.getByText(/加载更多/).click();
  await expect(page.locator('.message-item')).toHaveCount(14);
  await page.getByTitle('只看置顶').click();
  await page.getByTitle('全部消息').click();
  await expect(page.locator('.message-item')).toHaveCount(12);
});

test('minimum window keeps the toolbar and editor reachable', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 420 });
  await page.goto('/');
  await expect(page.locator('.daybreak')).toBeVisible();
  await page.getByTitle('新建本地消息').click();
  await expect(page.getByRole('button', { name: '发布' })).toBeInViewport();
  await page.getByRole('button', { name: '取消' }).click();
  for (const selector of ['.micro-header', '.inbox-tabs', '.panel-header', '.panel-footer', '.message-panel']) {
    expect(await page.locator(selector).evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  }
});

test('preferences autosave and survive reload', async ({ page }) => {
  await page.setViewportSize({ width: 880, height: 640 });
  await page.goto('/?view=settings');
  await page.getByRole('button', { name: '系统与外部接入' }).click();
  await page.getByPlaceholder('ws://127.0.0.1:8765/events').fill('ws://localhost:9123/events');
  await expect(page.getByRole('status')).toHaveText('已保存到浏览器');
  await page.reload();
  await page.getByRole('button', { name: '系统与外部接入' }).click();
  await expect(page.getByPlaceholder('ws://127.0.0.1:8765/events')).toHaveValue('ws://localhost:9123/events');
});

test('scheduled reminders survive reload and return to the inbox when due', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-13T02:00:00Z') });
  await page.goto('/');
  await page.getByTitle('新建本地消息').click();
  await page.getByPlaceholder('消息标题...').fill('出门带伞');
  await page.getByLabel('提醒时间').selectOption({ label: '5 分钟后' });
  await page.getByRole('button', { name: '定时提醒' }).click();
  await expect(page.locator('.message-title')).toHaveText(['出门带伞']);
  await page.getByRole('button', { name: '清理已读' }).click();
  await page.reload();
  await expect(page.locator('.message-item')).toHaveCount(2);
  await page.clock.fastForward(301000);
  await expect(page.locator('.message-title').first()).toHaveText('出门带伞');
  await expect(page.locator('.message-item.unread')).toHaveCount(3);
  await page.locator('.due-banner').click();
  await expect(page.locator('.detail-title')).toHaveText('出门带伞');
});

test('change dashboard in a second window and check compact mode', async ({ page, context }) => {
  await page.goto('/');
  await expect(page.locator('.daybreak')).toBeVisible();
  const prefs = await context.newPage();
  await prefs.setViewportSize({ width: 720, height: 520 });
  await prefs.goto('/?view=settings');
  await prefs.getByRole('button', { name: '仅消息' }).click();
  await prefs.getByRole('checkbox', { name: '紧凑列表' }).check();
  await expect(page.locator('.daybreak')).toHaveCount(0);
  await expect(page.locator('.message-preview')).toHaveCount(0);
  await prefs.getByRole('button', { name: '实时行情' }).click();
  await expect(page.locator('.ticker-card')).toHaveCount(3);
  await prefs.getByRole('button', { name: '系统监控' }).click();
  await expect(page.locator('.metric-cell')).toHaveCount(2);
  for (const button of await prefs.locator('.prefs-nav button').all()) {
    await button.click();
    await expect(prefs.locator('.prefs-heading h1')).toBeVisible();
    expect(await prefs.locator('.prefs-scroll').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  }
});

test('focus mode persists and can be turned off from the dashboard', async ({ page }) => {
  await page.goto('/');
  await page.getByTitle('免打扰', { exact: true }).click();
  await page.getByRole('button', { name: '30 分钟', exact: true }).click();
  await expect(page.getByTitle('结束免打扰')).toBeVisible();
  await page.reload();
  await page.getByTitle('结束免打扰').click();
  await expect(page.getByTitle('结束免打扰')).toHaveCount(0);
});

test('keyboard composer, source search and rescheduling from details', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTitle('新建本地消息')).toBeVisible();
  await page.keyboard.press('Control+n');
  await page.getByPlaceholder('消息标题...').fill('明天开会');
  await page.getByRole('button', { name: '发布' }).click();
  await page.getByTitle('搜索消息 (Ctrl+F)').click();
  await page.getByRole('textbox', { name: '搜索消息' }).fill('个人提醒');
  await expect(page.locator('.message-title')).toHaveText(['明天开会']);
  await page.locator('.message-item').click();
  await page.getByLabel('稍后再提醒我').selectOption({ label: '15 分钟后' });
  await expect(page.locator('time.due')).toHaveCount(1);
  await page.locator('.message-item').first().click();
  await page.getByRole('button', { name: '移回收件箱' }).click();
  await expect(page.locator('.message-title')).toHaveText(['明天开会']);
});

test('a simulated event sent from preferences reaches the main window', async ({ page, context }) => {
  await page.goto('/');
  await expect(page.locator('.message-item')).toHaveCount(4);
  const prefs = await context.newPage();
  await prefs.setViewportSize({ width: 880, height: 640 });
  await prefs.goto('/?view=settings');
  await prefs.getByRole('button', { name: '发送模拟消息' }).click();
  await expect(page.locator('.message-item')).toHaveCount(5);
});
