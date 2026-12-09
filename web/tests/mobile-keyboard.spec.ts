import { devices, expect, test } from '@playwright/test';

test.use({
  channel: 'chrome',
  userAgent: devices['iPhone SE'].userAgent,
  hasTouch: true,
  isMobile: true,
  viewport: { width: 320, height: 700 },
});

for (const protocol of ['rdp', 'vnc']) {
  test(`${protocol.toUpperCase()} toolbar focuses mobile input and sends text and editing keys`, async ({ page, context }) => {
    const query = protocol === 'rdp' ? 'workspace&rdp&ignore-resize' : 'workspace';
    await page.goto(`http://127.0.0.1:18081/app/remote-desktop/tests/session-ui-preview.html?${query}`);
    await expect(page.getByRole('tab', { selected: true })).toHaveAccessibleName(/已连接/);
    const button = page.getByRole('button', { name: '键盘', exact: true });
    const input = page.getByRole('textbox', { name: '远程键盘输入' });
    await expect(button).toBeInViewport();
    await button.tap();
    await expect(input).toBeFocused();

    const keys = () => page.evaluate(() => (window as Window & {
      __keyRequests: string[][];
    }).__keyRequests.map(packet => packet.map(Number)));
    const cdp = await context.newCDPSession(page);
    await cdp.send('Input.insertText', { text: 'A' });
    await cdp.send('Input.imeSetComposition', { text: 'zhong', selectionStart: 5, selectionEnd: 5 });
    expect(await keys()).toEqual([[65, 1], [65, 0]]);
    await cdp.send('Input.insertText', { text: '中' });
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Enter');
    await expect.poll(keys).toEqual([65, 0x01004e2d, 0xff08, 0xff0d].flatMap(key => [[key, 1], [key, 0]]));

    await page.locator('.remote-surface > div').tap({ position: { x: 90, y: 90 } });
    await expect(input).toBeFocused();
    await page.getByRole('button', { name: '会话设置', exact: true }).tap();
    await expect(input).not.toBeFocused();
  });

  test(`${protocol.toUpperCase()} keyboard viewport changes clip the existing picture without resizing it`, async ({ page }) => {
    const query = protocol === 'rdp' ? 'workspace&rdp' : 'workspace';
    await page.goto(`http://127.0.0.1:18081/app/remote-desktop/tests/session-ui-preview.html?${query}`);
    await expect(page.getByRole('tab', { selected: true })).toHaveAccessibleName(/已连接/);
    const sizeRequests = () => page.evaluate(() => (window as Window & {
      __displayRequests: { width: number; height: number }[];
    }).__displayRequests.map(({ height }) => height));
    const expectedRequests = protocol === 'rdp' ? 1 : 0;
    await expect.poll(async () => (await sizeRequests()).length).toBe(expectedRequests);
    const canvas = page.locator('.remote-canvas');
    const picture = canvas.locator('.remote-surface > div');
    if (protocol === 'rdp') {
      const [requestedHeight] = await sizeRequests();
      await expect.poll(() => picture.evaluate((el: HTMLElement) => parseInt(el.style.height)))
        .toBe(requestedHeight);
    }
    await expect.poll(async () => (await picture.boundingBox())?.height).toBeGreaterThan(0);
    const originalPicture = await picture.boundingBox();
    const originalCanvas = await canvas.boundingBox();
    expect(originalPicture).not.toBeNull();
    expect(originalCanvas).not.toBeNull();
    await page.getByRole('button', { name: '键盘', exact: true }).tap();
    await expect(page.getByRole('textbox', { name: '远程键盘输入' })).toBeFocused();

    // Some embedded Android WebViews resize the layout viewport for the IME.
    await page.setViewportSize({ width: 320, height: 420 });
    await expect.poll(() => canvas.boundingBox()).toEqual({ ...originalCanvas!, height: originalCanvas!.height - 280 });
    await expect.poll(() => picture.boundingBox()).toEqual(originalPicture);
    await page.waitForTimeout(750); // Allow any debounced RDP resize to be sent.
    expect(await sizeRequests()).toHaveLength(expectedRequests);

    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 320, height: 520 });
    await expect.poll(() => picture.boundingBox()).toEqual(originalPicture);
    await page.setViewportSize({ width: 320, height: 700 });
    await expect.poll(() => canvas.boundingBox()).toEqual(originalCanvas);
    await expect.poll(() => picture.boundingBox()).toEqual(originalPicture);

    await page.setViewportSize({ width: 320, height: 530 });
    await expect.poll(async () => (await picture.boundingBox())?.height).toBeLessThan(originalPicture!.height);
    await expect.poll(async () => (await sizeRequests()).length).toBe(protocol === 'rdp' ? expectedRequests + 1 : 0);
  });
}
