import { test, expect } from '@playwright/test';

test.use({ channel: 'chrome' });
const preview = process.env.RD_UI_PREVIEW_URL || 'http://127.0.0.1:18081/app/remote-desktop/tests/session-ui-preview.html';

test('failed sessions keep picture settings clickable and apply them on reconnect', async ({ page }) => {
  await page.goto(preview + '?workspace&failed');
  await expect(page.getByRole('heading', { name: '远程连接未完成' })).toBeVisible();
  await page.getByRole('button', { name: '会话设置', exact: true }).click();
  const pictureMode = page.getByRole('combobox', { name: '画质模式', exact: true });
  // A real click must pass hit testing against the connection progress layer.
  await pictureMode.click();
  await page.getByRole('option', { name: '清晰优先', exact: true }).click();
  await expect(pictureMode).toContainText('清晰优先');
  await page.getByRole('button', { name: '重新连接并应用', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__deletedSessions)).toContain('design-preview-1');
  await page.getByRole('button', { name: '会话设置', exact: true }).click();
  await expect(page.getByRole('combobox', { name: '画质模式', exact: true })).toContainText('清晰优先');
});


test('RDP wallpaper defaults on and changes are applied on reconnect', async ({ page }) => {
  await page.goto(preview + '?workspace&rdp');
  await page.getByRole('button', { name: '会话设置', exact: true }).click();
  const wallpaper = page.getByRole('switch', { name: '桌面壁纸' });
  await expect(wallpaper).toBeChecked();
  await expect.poll(() => page.evaluate(() => (window as any).__createdSessions.at(-1)?.wallpaper)).toBe(true);
  await wallpaper.uncheck();
  await expect(page.getByText('桌面壁纸待应用', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '重新连接并应用', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__createdSessions.at(-1)?.wallpaper)).toBe(false);
  await page.getByRole('button', { name: '会话设置', exact: true }).click();
  await expect(page.getByRole('switch', { name: '桌面壁纸' })).not.toBeChecked();
  await page.getByRole('switch', { name: '桌面壁纸' }).check();
  await page.getByRole('button', { name: '重新连接并应用', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__createdSessions.at(-1)?.wallpaper)).toBe(true);
});

test('clipboard changes are saved per connection and applied on reconnect', async ({ page }) => {
  await page.goto(preview + '?workspace&rdp&files');
  const settings = page.getByRole('button', { name: '会话设置', exact: true });
  await settings.click();
  const files = page.getByRole('switch', { name: '跨会话文件剪贴板' });
  await expect(files).toBeChecked();
  await files.uncheck();
  await page.getByRole('button', { name: '重新连接并应用' }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__createdSessions.length)).toBe(2);
  await settings.click();
  await expect(files).not.toBeChecked();
  await expect(page.getByRole('switch', { name: '文本剪贴板' })).toBeChecked();
  await page.goto(preview + '?workspace');
  await settings.click();
  await expect(files).toHaveCount(0);
  await expect(page.getByRole('switch', { name: '文本剪贴板' })).toBeVisible();
});

test('VNC reconnect applies the selected clipboard encoding', async ({ page }) => {
  await page.goto(preview + '?workspace');
  const settings = page.getByRole('button', { name: '会话设置', exact: true });
  const encoding = page.getByRole('combobox', { name: '剪贴板文本编码' });
  await settings.click();
  await expect(encoding).toHaveText('UTF-8');
  await encoding.click();
  await page.getByRole('option', { name: 'Latin-1（旧服务器）' }).click();
  await page.getByRole('button', { name: '重新连接并应用' }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__createdSessions.length)).toBe(2);
  await settings.click();
  await expect(encoding).toHaveText('Latin-1（旧服务器）');
});
