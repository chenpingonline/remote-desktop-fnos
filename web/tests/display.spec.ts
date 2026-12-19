// Local mock verifies browser negotiation and request ordering, not Windows rendering.
import { test, expect, type Page } from '@playwright/test';
test.use({ channel: 'chrome', deviceScaleFactor: 2, viewport: { width: 1200, height: 800 } });
const preview = 'http://127.0.0.1:18081/app/remote-desktop/tests/session-ui-preview.html';
async function settings(page: Page) {
  await page.getByRole('button', { name: '显示桌面工具栏', exact: true }).click();
  await page.getByRole('button', { name: '会话设置', exact: true }).click();
}
async function selectResolution(page: Page, label: string) {
  await page.getByRole('combobox', { name: '分辨率', exact: true }).click();
  await page.getByRole('option', { name: label, exact: true }).click();
}

test('session dropdowns work without Popover support on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 600 });
  await page.addInitScript(() => Reflect.deleteProperty(HTMLElement.prototype, 'showPopover'));
  await page.goto(preview + '?workspace&rdp&theme=dark');
  await page.getByRole('button', { name: '会话设置', exact: true }).click();
  // Emulate CSS parsing on browsers that discard selector lists containing :popover-open.
  await page.evaluate(() => {
    for (const sheet of document.styleSheets) {
      for (let index = sheet.cssRules.length - 1; index >= 0; index--) {
        const rule = sheet.cssRules[index];
        if (rule instanceof CSSStyleRule && rule.selectorText.includes(':popover-open')) sheet.deleteRule(index);
      }
    }
  });
  for (const [tab, name] of [['画质', '画质预设'], ['画质', '画质模式'], ['显示', '画面缩放'], ['显示', '分辨率'], ['操控', '键盘映射']]) {
    await page.getByRole('tab', { name: tab, exact: true }).click();
    const trigger = page.getByRole('combobox', { name, exact: true });
    const menu = page.getByRole('listbox', { name, exact: true });
    await trigger.click();
    const selected = menu.getByRole('option', { selected: true });
    await selected.click();
    await expect(menu).toBeHidden();
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  }
  const mapping = page.getByRole('combobox', { name: '键盘映射', exact: true });
  await mapping.press('Enter');
  await mapping.press('Home');
  await mapping.press('Enter');
  await expect(mapping).toHaveText('沿用本机设置');
  await mapping.press('Enter');
  await mapping.press('Escape');
  await expect(page.getByRole('listbox', { name: '键盘映射', exact: true })).toBeHidden();
  await expect(page.getByRole('dialog', { name: '会话设置', exact: true })).toBeVisible();
});

test('a narrow desktop browser hides the software keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto(preview + '?workspace&rdp');
  await expect(page.getByRole('tab', { selected: true })).toHaveAccessibleName(/已连接/);
  await expect(page.getByRole('button', { name: '键盘', exact: true })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: '远程键盘输入' })).toHaveCount(0);
});

test('HiDPI ignores a saved opt-out on connect, resize and reconnect', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('remote-desktop.hidpi.rdp', 'false'));
  await page.goto(preview + '?workspace&rdp');
  const display = () => page.evaluate(() => (window as any).__createdSessions.at(-1)?.display);
  const lastWidth = () => page.evaluate(() => (window as any).__displayRequests.at(-1)?.width);
  await expect.poll(display).toMatchObject({ width: 2400, dpi: 192 });
  await page.getByRole('button', { name: '会话设置', exact: true }).click();
  await page.getByRole('tab', { name: '画质', exact: true }).click();
  await expect(page.getByText('HiDPI', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '重新连接并应用' })).toHaveCount(0);
  await page.setViewportSize({ width: 1100, height: 800 });
  await expect.poll(lastWidth).toBe(2200);
  await page.getByRole('switch', { name: '桌面壁纸' }).click();
  await page.getByRole('button', { name: '重新连接并应用' }).click();
  await expect.poll(display).toMatchObject({ width: 2200, dpi: 192 });
  await page.reload();
  await expect.poll(display).toMatchObject({ width: 2200, dpi: 192 });
});

test('HiDPI keeps the fixed resolution and is absent in dual-screen and VNC sessions', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('remote-desktop.hidpi.rdp', 'false');
    localStorage.setItem('remote-desktop.resolution.rdp', '1920x1080');
  });
  const open = page.getByRole('button', { name: '会话设置', exact: true });
  const toggle = page.getByRole('switch', { name: 'HiDPI' });
  const display = () => page.evaluate(() => (window as any).__createdSessions.at(-1)?.display);
  await page.goto(preview + '?workspace&rdp&ignore-resize');
  await open.click();
  await page.getByRole('tab', { name: '画质', exact: true }).click();
  await expect(toggle).toHaveCount(0);
  await expect.poll(display).toEqual({ width: 1920, height: 1080, dpi: 192 });
  for (const query of ['?workspace&rdp&dual', '?workspace']) {
    await page.goto(preview + query);
    await open.click();
    await page.getByRole('tab', { name: '画质', exact: true }).click();
    await expect(toggle).toHaveCount(0);
  }
});

test('automatic RDP resolution hides fill and native size and preserves manual zoom', async ({ page }) => {
  await page.goto(preview + '?workspace&rdp');
  await page.getByRole('button', { name: '会话设置', exact: true }).click();
  const zoom = page.getByRole('combobox', { name: '画面缩放' });
  const native = page.getByRole('option', { name: '像素原始尺寸' });
  const fill = page.getByRole('option', { name: '铺满窗口（拉伸）' });
  await selectResolution(page, '3840 × 2160');
  await zoom.click();
  await native.click();
  await expect(page.locator('.remote-surface')).toHaveCSS('width', '1920px');
  await selectResolution(page, '自动跟随窗口');
  await expect(zoom).toHaveText('适应窗口（保持比例）');
  await expect(page.locator('.remote-canvas')).toHaveClass(/remote-canvas-fit/);
  await expect.poll(() => page.locator('.remote-canvas').evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  await zoom.click();
  await expect(native).toHaveCount(0);
  await expect(fill).toHaveCount(0);
  await zoom.press('Escape');
  await selectResolution(page, '1920 × 1080');
  await zoom.click();
  await fill.click();
  await expect(zoom).toHaveText('铺满窗口（拉伸）');
  await selectResolution(page, '自动跟随窗口');
  await expect(zoom).toHaveText('适应窗口（保持比例）');
  await zoom.click();
  await expect(fill).toHaveCount(0);
  await page.getByRole('option', { name: '放大 125%' }).click();
  await selectResolution(page, '1920 × 1080');
  await zoom.click();
  await expect(native).toBeVisible();
  await zoom.press('Escape');
  await selectResolution(page, '自动跟随窗口');
  await expect(zoom).toHaveText('放大 125%');
});

test('VNC and dual screen RDP keep fill and native size', async ({ page }) => {
  for (const query of ['?workspace', '?workspace&rdp&dual']) {
    await page.goto(preview + query);
    await page.getByRole('button', { name: '会话设置', exact: true }).click();
    const zoom = page.getByRole('combobox', { name: '画面缩放' });
    await zoom.click();
    await expect(page.getByRole('option', { name: '铺满窗口（拉伸）' })).toBeVisible();
    await page.getByRole('option', { name: '像素原始尺寸' }).click();
    await expect(zoom).toHaveText('像素原始尺寸');
  }
});

test('Retina renders native pixels and stages content DPI until explicit reconnect', async ({ page }) => {
  await page.goto(preview);
  await expect.poll(() => page.evaluate(() => (window as any).__displayRequests.length)).toBe(1);
  await expect.poll(() => page.evaluate(() => (window as any).__displayRequests[0].width)).toBe(2400);
  await settings(page);
  await page.getByRole('combobox', { name: '画面缩放', exact: true }).click();
  await expect(page.getByRole('option', { name: '像素原始尺寸', exact: true })).toHaveCount(0);
  await expect(page.getByRole('option', { name: '铺满窗口（拉伸）', exact: true })).toHaveCount(0);
  await page.getByRole('option', { name: '适应窗口（保持比例）', exact: true }).click();
  await expect.poll(() => page.locator('.remote-canvas > div').evaluate((el) => el.getBoundingClientRect().width)).toBe(1200);
  await page.getByRole('radio', { name: '大', exact: true }).click();
  await expect(page.getByRole('button', { name: '重新连接并应用', exact: true })).toBeEnabled();
  await page.getByRole('tab', { name: '画质', exact: true }).click();
  await page.getByRole('combobox', { name: '画质模式', exact: true }).click();
  await page.getByRole('option', { name: '清晰优先', exact: true }).click();
  await expect(page.locator('.session-settings-footer')).toContainText('画质模式、内容大小待应用');
  await expect(page.getByRole('button', { name: '重新连接并应用', exact: true })).toHaveCount(1);
  await page.waitForTimeout(1700);
  expect(await page.evaluate(() => (window as any).__displayRequests.length)).toBe(1);
  expect(await page.evaluate(() => localStorage.getItem('remote-desktop.display-scale.rdp'))).toBe('1.5');
  await page.screenshot({ path: '../build/display-retina-settings.png' });
});
test('rapid resolution changes wait for acknowledgement and retain only latest selection', async ({ page }) => {
  await page.goto(preview + '?resize-delay=2500');
  await expect.poll(() => page.evaluate(() => (window as any).__displayRequests.length)).toBe(1);
  await settings(page);
  await selectResolution(page, '1920 × 1080');
  await page.waitForTimeout(700);
  await selectResolution(page, '2560 × 1440');
  await page.waitForTimeout(700);
  expect(await page.evaluate(() => (window as any).__displayRequests.length)).toBe(1);
  await expect.poll(() => page.evaluate(() => (window as any).__displayRequests.length)).toBe(2);
  expect(await page.evaluate(() => (window as any).__displayRequests.map((r: any) => r.width))).toEqual([2400, 2560]);
  await expect(page.getByLabel('实际分辨率')).toHaveText('2560 × 1440');
});
test('unacknowledged automatic resize stops and offers manual reconnect', async ({ page }) => {
  await page.goto(preview + '?ignore-resize');
  await settings(page);
  await expect(page.getByLabel('实际分辨率')).toContainText('远端未确认', { timeout: 12000 });
  await expect(page.getByRole('button', { name: '重新连接并应用', exact: true })).toBeEnabled();
  expect(await page.evaluate(() => (window as any).__displayRequests.length)).toBe(1);
});

test('a manually selected resolution reconnects once if the remote ignores the online update', async ({ page }) => {
  await page.goto(preview + '?workspace&rdp&ignore-resize');
  await page.getByRole('button', { name: '会话设置', exact: true }).click();
  await selectResolution(page, '1280 × 720');
  await expect(page.getByLabel('实际分辨率')).toContainText('正在调整分辨率');
  await expect.poll(() => page.evaluate(() => (window as any).__createdSessions.length), { timeout: 12000 }).toBe(2);
  expect(await page.evaluate(() => (window as any).__createdSessions.at(-1).display)).toMatchObject({ width: 1280, height: 720 });
  expect(await page.evaluate(() => [...new Set((window as any).__deletedSessions)])).toEqual(['design-preview-1']);
  await page.getByRole('button', { name: '会话设置', exact: true }).click();
  await expect(page.getByLabel('实际分辨率')).toHaveText('1280 × 720');
  expect(await page.evaluate(() => (window as any).__displayRequests.map((request: any) => request.width))).toEqual([1280]);
});

test('an acknowledged manual resolution applies without reconnecting', async ({ page }) => {
  await page.goto(preview + '?workspace&rdp');
  await page.getByRole('button', { name: '会话设置', exact: true }).click();
  await selectResolution(page, '1280 × 720');
  await expect(page.getByLabel('实际分辨率')).toHaveText('1280 × 720');
  expect(await page.evaluate(() => (window as any).__createdSessions.length)).toBe(1);
  expect(await page.evaluate(() => (window as any).__deletedSessions)).toEqual([]);
});

test('overlay fit has no unscaled overflow and fill covers both dimensions with correct pointer mapping', async ({ page }) => {
  const failures: string[] = [];
  page.on('pageerror', error => failures.push(error.message));
  await page.goto(preview + '?overlay');
  await expect.poll(() => page.evaluate(() => (window as any).__displayRequests.length)).toBe(1);
  await settings(page);
  await selectResolution(page, '1920 × 1080');
  await expect(page.getByLabel('实际分辨率')).toHaveText('1920 × 1080');
  const metrics = () => page.locator('.remote-canvas').evaluate(el => {
    const frame = el.querySelector('.remote-surface')!.getBoundingClientRect();
    return { width: el.clientWidth, height: el.clientHeight, scrollWidth: el.scrollWidth, scrollHeight: el.scrollHeight, frameWidth: frame.width, frameHeight: frame.height };
  });
  let m = await metrics();
  expect(m.width).toBe(1200);
  expect(m.height).toBe(756);
  expect(m.scrollWidth).toBe(m.width);
  expect(m.scrollHeight).toBe(m.height);
  expect(m.frameWidth).toBe(1200);
  expect(m.frameHeight).toBe(675);
  await page.getByRole('combobox', { name: '画面缩放', exact: true }).click();
  await page.getByRole('option', { name: '铺满窗口（拉伸）', exact: true }).click();
  await expect.poll(async () => (await metrics()).frameHeight).toBe(756);
  m = await metrics();
  expect(m.frameWidth).toBe(m.width);
  expect(m.frameHeight).toBe(m.height);
  expect(m.scrollWidth).toBe(m.width);
  expect(m.scrollHeight).toBe(m.height);
  await page.getByRole('button', { name: '关闭会话设置' }).click();
  await page.locator('.remote-surface').click({ position: { x: 600, y: 378 } });
  await expect.poll(() => page.evaluate(() => (window as any).__mouseRequests.at(-1)?.slice(0, 2))).toEqual(['960', '540']);
  await page.getByRole('button', { name: '显示桌面工具栏', exact: true }).click();
  await page.getByRole('button', { name: '全屏', exact: true }).click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.className)).toBe('desktop-panel');
  await expect.poll(async () => { const v = await metrics(); return Math.abs(v.frameHeight - v.height); }).toBe(0);
  m = await metrics();
  expect(m.frameWidth).toBe(m.width);
  expect(m.frameHeight).toBe(m.height);
  await page.evaluate(() => document.exitFullscreen());
  expect(failures).toEqual([]);
});

test('Retina PNG detail retains alternating one-physical-pixel lines in the actual browser screenshot', async ({ page }) => {
  await page.goto(preview + '?overlay');
  await expect.poll(() => page.locator('.remote-surface > div').evaluate(el => el.style.width)).toBe('2400px');
  // Wait for PNG decoding and drawing, independently of the size notification.
  await expect.poll(() => page.locator('.remote-surface canvas').first().evaluate((el: HTMLCanvasElement) => el.getContext('2d')!.getImageData(32, 180, 1, 1).data[3])).toBe(255);
  const screenshot = await page.screenshot({ path: '../build/display-pixel-fidelity.png' });
  const row = await page.evaluate(async encoded => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + encoded;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width; canvas.height = image.height;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(image, 0, 0);
    // The production-shaped overlay has a 44 CSS-pixel header, at DPR 2.
    const rgba = ctx.getImageData(32, 44 * 2 + 180, 256, 1).data;
    return Array.from({ length: 256 }, (_, i) => rgba[i * 4]);
  }, screenshot.toString('base64'));
  expect(row).toEqual(Array.from({ length: 256 }, (_, i) => i % 2 ? 255 : 0));
});

test('every fixed resolution fits inside the production-shaped overlay without scrollbars', async ({ page }) => {
  await page.goto(preview + '?overlay');
  await settings(page);
  for (const [width, height] of [[1280, 720], [1600, 900], [1920, 1080], [1920, 1200], [2560, 1440], [3840, 2160]]) {
    await selectResolution(page, `${width} × ${height}`);
    await expect(page.getByLabel('实际分辨率')).toHaveText(`${width} × ${height}`);
    const m = await page.locator('.remote-canvas').evaluate(el => {
      const frame = el.querySelector('.remote-surface')!.getBoundingClientRect();
      return [el.clientWidth, el.clientHeight, el.scrollWidth, el.scrollHeight, frame.width, frame.height];
    });
    expect(m[2]).toBe(m[0]); expect(m[3]).toBe(m[1]);
    expect(m[4]).toBeLessThanOrEqual(m[0] + 0.01);
    expect(m[5]).toBeLessThanOrEqual(m[1] + 0.01);
    expect(Math.abs(m[4] / m[5] - width / height)).toBeLessThan(0.001);
  }
  await page.getByRole('combobox', { name: '画面缩放', exact: true }).click();
  await page.getByRole('option', { name: '像素原始尺寸', exact: true }).click();
  await expect.poll(() => page.locator('.remote-surface').evaluate(el => el.clientWidth)).toBe(1920);
  expect(await page.locator('.remote-canvas').evaluate(el => el.scrollWidth)).toBe(1920);
});
