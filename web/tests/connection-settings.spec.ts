import { test, expect } from '@playwright/test';

test.use({ channel: 'chrome' });
const preview = process.env.RD_UI_PREVIEW_URL || 'http://127.0.0.1:18081/app/remote-desktop/tests/session-ui-preview.html';

test('VNC stats count drawn frames, skip empty syncs and stop probing when closed', async ({ page }) => {
  await page.goto(preview + '?workspace');
  await page.getByRole('button', { name: '会话设置', exact: true }).click();
  await page.getByRole('tab', { name: '画质' }).click();
  const stats = page.locator('.session-stats');
  await stats.locator('summary').click();
  const values = stats.locator('dd');
  await expect(values.nth(2)).toHaveText(/^\d+ ms$/);
  await page.evaluate(() => {
    for (let i = 0; i < 12; i++) (window as any).__previewSync(false);
  });
  await expect.poll(() => page.evaluate(() => (window as any).__latencyProbes)).toBeGreaterThanOrEqual(3);
  await expect(values.nth(1)).toHaveText('0 帧/秒');
  await page.evaluate(() => {
    for (let i = 0; i < 4; i++) (window as any).__previewSync(true);
  });
  await expect(values.nth(1)).toHaveText('1 帧/秒');
  await stats.locator('summary').click();
  await expect(values).toHaveCount(0);
  const probes = await page.evaluate(() => (window as any).__latencyProbes);
  await page.waitForTimeout(1100);
  expect(await page.evaluate(() => (window as any).__latencyProbes)).toBe(probes);
});

test('settings tabs keep pending changes and expose controls without scrolling through other groups', async ({ page }) => {
  await page.goto(preview + '?workspace&rdp&files');
  await page.getByRole('button', { name: '会话设置', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '会话设置' });
  const common = dialog.getByRole('tab', { name: '显示' });
  const quality = dialog.getByRole('tab', { name: '画质' });
  const input = dialog.getByRole('tab', { name: '操控' });
  await expect(common).toHaveAttribute('aria-selected', 'true');
  await expect(dialog.getByRole('switch', { name: '文件剪贴板' })).toBeInViewport();
  const scale = dialog.getByRole('combobox', { name: '显示缩放' });
  await scale.click();
  await page.getByRole('option', { name: '125%' }).click();
  await common.press('ArrowRight');
  await expect(quality).toBeFocused();
  await dialog.getByRole('switch', { name: '桌面壁纸' }).uncheck();
  await dialog.getByText('传输统计').click();
  await expect(dialog.getByText('接收流量')).toBeVisible();
  await quality.press('End');
  await expect(input).toBeFocused();
  await expect(dialog.getByRole('button', { name: 'Ctrl+Alt+Del' })).toBeVisible();
  await dialog.getByRole('button', { name: '键盘粘贴说明' }).click();
  await expect(dialog.getByText(/仅适用于 Linux/)).toBeVisible();
  await common.click();
  await input.click();
  await expect(dialog.getByText(/仅适用于 Linux/)).toBeHidden();
  await expect(dialog.locator('.session-settings-footer')).toContainText('桌面壁纸、内容大小待应用');
  await input.press('Home');
  await expect(common).toBeFocused();
  await expect(scale).toHaveText('125%');
  await quality.click();
  await expect(dialog.getByRole('switch', { name: '桌面壁纸' })).not.toBeChecked();
  await expect(dialog.getByText('接收流量')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('an interrupted desktop reconnects in the same tab position without leaving fullscreen', async ({ page }) => {
  await page.goto(preview + '?workspace&rdp');
  const workspace = page.getByRole('region', { name: '远程会话工作区' });
  const tabs = workspace.getByRole('tab');
  await expect(tabs.first()).toHaveAccessibleName('台式电脑，已连接');
  await workspace.getByRole('button', { name: '返回管理', exact: true }).click();
  await page.getByRole('button', { name: '连接另一台电脑' }).click();
  await expect(tabs.last()).toHaveAccessibleName('MacBook Pro，已连接');
  await tabs.first().click();
  await workspace.getByRole('button', { name: '全屏', exact: true }).click();
  await page.evaluate(() => (window as any).__interruptSession('design-preview-1'));

  const reconnect = workspace.getByRole('button', { name: '重连', exact: true });
  await expect(reconnect).toBeEnabled();
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  await reconnect.click();

  await expect(tabs.first()).toHaveAccessibleName('台式电脑，已连接');
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  await expect(tabs.last()).toHaveAccessibleName('MacBook Pro，已连接');
  await expect(tabs).toHaveCount(2);
  await expect(workspace.getByRole('button', { name: '退出全屏', exact: true })).toBeVisible();
  await expect(reconnect).toHaveCount(0);
  expect(await page.evaluate(() => [...new Set((window as any).__deletedSessions)])).toEqual(['design-preview-1']);
  expect(await page.evaluate(() => (window as any).__createdSessions.map((s: any) => s.connectionId))).toEqual(['preview-0', 'preview-1', 'preview-0']);
});

test('fullscreen reconnect accepts temporary credentials inside the workspace', async ({ page }) => {
  await page.goto(preview + '?workspace&rdp&temporary-login');
  const workspace = page.getByRole('region', { name: '远程会话工作区' });
  const login = workspace.getByRole('dialog', { name: '远程登录' });
  const connect = async () => {
    await login.getByRole('textbox', { name: '远程用户名' }).fill('preview-user');
    await login.getByRole('button', { name: '连接', exact: true }).click();
    await expect(workspace.getByRole('tab', { selected: true })).toHaveAccessibleName('台式电脑，已连接');
  };
  await connect();
  await workspace.getByRole('button', { name: '全屏', exact: true }).click();
  await page.evaluate(() => (window as any).__interruptSession('design-preview-1'));
  await workspace.getByRole('button', { name: '重连', exact: true }).click();
  await expect(login).toBeVisible();
  await connect();
  await expect(workspace.getByRole('button', { name: '退出全屏', exact: true })).toBeVisible();
});

test('failed sessions keep picture settings clickable and apply them on reconnect', async ({ page }) => {
  await page.goto(preview + '?workspace&failed');
  await expect(page.getByRole('heading', { name: '远程连接未完成' })).toBeVisible();
  await page.getByRole('button', { name: '会话设置', exact: true }).click();
  await page.getByRole('tab', { name: '画质', exact: true }).click();
  const pictureMode = page.getByRole('combobox', { name: '画质模式', exact: true });
  // A real click must pass hit testing against the connection progress layer.
  await pictureMode.click();
  await page.getByRole('option', { name: '清晰优先', exact: true }).click();
  await expect(pictureMode).toContainText('清晰优先');
  await page.getByRole('button', { name: '重新连接并应用', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__deletedSessions)).toContain('design-preview-1');
  await page.getByRole('button', { name: '会话设置', exact: true }).click();
  await page.getByRole('tab', { name: '画质', exact: true }).click();
  await expect(page.getByRole('combobox', { name: '画质模式', exact: true })).toContainText('清晰优先');
});


test('RDP wallpaper defaults on and changes are applied on reconnect', async ({ page }) => {
  await page.goto(preview + '?workspace&rdp');
  await page.getByRole('button', { name: '会话设置', exact: true }).click();
  await page.getByRole('tab', { name: '画质', exact: true }).click();
  const wallpaper = page.getByRole('switch', { name: '桌面壁纸' });
  await expect(wallpaper).toBeChecked();
  await expect.poll(() => page.evaluate(() => (window as any).__createdSessions.at(-1)?.wallpaper)).toBe(true);
  await wallpaper.uncheck();
  await expect(page.getByText('桌面壁纸待应用', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '重新连接并应用', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__createdSessions.at(-1)?.wallpaper)).toBe(false);
  await page.getByRole('button', { name: '会话设置', exact: true }).click();
  await page.getByRole('tab', { name: '画质', exact: true }).click();
  await expect(page.getByRole('switch', { name: '桌面壁纸' })).not.toBeChecked();
  await page.getByRole('switch', { name: '桌面壁纸' }).check();
  await page.getByRole('button', { name: '重新连接并应用', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__createdSessions.at(-1)?.wallpaper)).toBe(true);
});

test('clipboard changes are saved per connection and applied on reconnect', async ({ page }) => {
  await page.goto(preview + '?workspace&rdp&files');
  const settings = page.getByRole('button', { name: '会话设置', exact: true });
  await settings.click();
  const files = page.getByRole('switch', { name: '文件剪贴板' });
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
