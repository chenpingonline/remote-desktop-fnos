import { expect, test, type Page } from '@playwright/test';

test.use({ channel: 'chrome' });
const preview = process.env.RD_UI_PREVIEW_URL || 'http://127.0.0.1:18081/app/remote-desktop/tests/session-ui-preview.html';

async function checkSwitch(page: Page, text: string, name = text) {
  const control = page.getByRole('switch', { name, exact: true });
  const elementSwitch = await control.evaluate(el => el.classList.contains('el-switch__input'));
  const track = elementSwitch ? control.locator('..').locator('.el-switch__core') : control;
  const checked = await control.isChecked();
  async function expectState(value: boolean) {
    if (elementSwitch) {
      await expect(control).toHaveAttribute('aria-checked', String(value));
      await expect(control.locator('..')).toHaveClass(value ? /is-checked/ : /^(?!.*is-checked)/);
    } else {
      await expect(control).toBeChecked({ checked: value });
    }
  }
  const scope = await page.getByRole('dialog').isVisible() ? page.getByRole('dialog') : page;
  await scope.getByText(text, { exact: true }).click();
  await expectState(checked);
  await track.scrollIntoViewIfNeeded();
  const box = (await track.boundingBox())!;
  await page.mouse.click(box.x - 4, box.y + box.height / 2);
  await expectState(checked);
  await page.mouse.click(box.x + box.width / 2, box.y - 3);
  await expectState(checked);
  await track.click();
  await expectState(!checked);
  await control.press('Space');
  await expectState(checked);
}

test('session switch labels and gaps stay inert', async ({ page }) => {
  await page.goto(preview + '?workspace&rdp&files');
  await page.getByRole('button', { name: '会话设置', exact: true }).click();
  await checkSwitch(page, '文本剪贴板');
  await checkSwitch(page, '文件剪贴板');
  await page.getByRole('tab', { name: '画质' }).click();
  await checkSwitch(page, '桌面壁纸');
  await page.getByRole('tab', { name: '操控' }).click();
  await checkSwitch(page, '使用键盘粘贴');
});

test('management switch labels and gaps stay inert', async ({ page }) => {
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname;
    const json = path.endsWith('/me') ? { uid: 'switch-qa', name: '界面验收', admin: true, csrfToken: 'qa' }
      : path.endsWith('/remote-login') ? { enabled: false, port: 9000, username: '' }
      : path.endsWith('/settings') ? { perUserLimit: 2, totalLimit: 4, idleTimeoutMinutes: 30, maxDurationHours: 8 }
      : { items: [] };
    return route.fulfill({ json });
  });
  const app = new URL('../', preview);
  await page.goto(app + '#/settings');
  await checkSwitch(page, '断开前确认');
  await page.getByRole('tab', { name: '远程登录' }).click();
  await checkSwitch(page, '启用远程登录');
  await page.getByRole('tab', { name: '外观' }).click();
  await checkSwitch(page, '减少动态效果');
  await page.goto(app + '#/connections');
  await page.getByRole('button', { name: '新建连接', exact: true }).first().click();
  await checkSwitch(page, '网络唤醒', '启用网络唤醒');
  await checkSwitch(page, '桌面壁纸', '显示桌面壁纸');
  await page.getByRole('button', { name: '高级设置', exact: true }).click();
  await checkSwitch(page, '兼容 TLS 1.0');
  await checkSwitch(page, '旧式文本兼容');
});
