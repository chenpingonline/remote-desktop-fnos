import { devices, expect, test } from '@playwright/test';

test.use({
  channel: 'chrome',
  userAgent: devices['iPhone SE'].userAgent,
  hasTouch: true,
  isMobile: true,
  viewport: { width: 320, height: 700 },
});

test('Tablet in a fixed iframe reopens on the first tap after system dismissal', async ({ page }) => {
  const origin = 'http://127.0.0.1:18081/app/remote-desktop';
  await page.setViewportSize({ width: 800, height: 1128 });
  await page.route(origin + '/tablet-host', route => route.fulfill({
    contentType: 'text/html',
    body: `<meta name="viewport" content="width=device-width,initial-scale=1">
      <style>body{margin:0}iframe{border:none}</style>
      <script>localStorage.setItem('remote-desktop.toolbar-pinned','false')</script>
      <iframe width="800" height="1128" src="${origin}/tests/session-ui-preview.html?workspace"></iframe>`,
  }));
  await page.goto(origin + '/tablet-host');
  const frame = page.frameLocator('iframe');
  const dock = frame.locator('.keyboard-dock');
  const input = frame.getByRole('textbox', { name: '远程键盘输入' });
  await dock.tap();
  await expect(input).toBeFocused();
  await page.setViewportSize({ width: 800, height: 792 });
  await expect.poll(async () => (await dock.boundingBox())!.y).toBeLessThan(748);
  await expect(input).toBeFocused();
  await page.setViewportSize({ width: 800, height: 1128 });
  await expect(input).not.toBeFocused();
  await expect(dock).toHaveAttribute('aria-pressed', 'false');
  await dock.tap();
  await expect(input).toBeFocused();
});

for (const protocol of ['rdp', 'vnc']) {
  test(`${protocol.toUpperCase()} toolbar focuses mobile input and sends text and editing keys`, async ({ page, context }) => {
    const query = protocol === 'rdp' ? 'workspace&rdp&ignore-resize' : 'workspace';
    await page.goto(`http://127.0.0.1:18081/app/remote-desktop/tests/session-ui-preview.html?${query}`);
    await expect(page.getByRole('tab', { selected: true })).toHaveAccessibleName(/已连接/);
    const button = page.getByRole('button', { name: '键盘', exact: true });
    const input = page.getByRole('textbox', { name: '远程键盘输入' });
    await expect(button).toBeInViewport();
    await expect(input).not.toBeEditable();
    await button.tap();
    await expect(input).toBeFocused();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await button.tap();
    await expect(input).not.toBeFocused();
    await expect(button).toHaveAttribute('aria-pressed', 'false');
    await button.tap();
    await expect(input).toBeFocused();

    const keys = () => page.evaluate(() => (window as Window & {
      __keyRequests: string[][];
    }).__keyRequests.map(packet => packet.map(Number)));
    const cdp = await context.newCDPSession(page);
    await cdp.send('Input.insertText', { text: 'A' });
    await cdp.send('Input.imeSetComposition', { text: 'zhong', selectionStart: 5, selectionEnd: 5 });
    await expect.poll(keys).toEqual([[65, 1], [65, 0]]);
    await cdp.send('Input.insertText', { text: '中' });
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Enter');
    await expect.poll(keys).toEqual([65, 0x01004e2d, 0xff08, 0xff0d].flatMap(key => [[key, 1], [key, 0]]));

    const picture = page.locator('.remote-surface > div');
    await picture.tap({ position: { x: 90, y: 90 } });
    await expect(input).toBeFocused();
    await picture.click({ position: { x: 100, y: 100 } });
    await expect(input).toBeFocused();

    await page.keyboard.press('Escape');
    await picture.tap({ position: { x: 90, y: 90 } });
    await expect(input).not.toBeFocused();
    await expect(input).not.toBeEditable();
    await expect(page.locator('.remote-canvas')).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect.poll(async () => (await keys()).slice(-2)).toEqual([[0xff51, 1], [0xff51, 0]]);

    await button.tap();
    await expect(input).toBeFocused();
    await page.getByRole('button', { name: '会话设置', exact: true }).tap();
    await expect(input).not.toBeFocused();
  });

  test(`${protocol.toUpperCase()} unpinned keyboard toggles, docks and remembers its position`, async ({ page, context }) => {
    const query = protocol === 'rdp' ? 'workspace&rdp&ignore-resize' : 'workspace';
    await page.goto(`http://127.0.0.1:18081/app/remote-desktop/tests/session-ui-preview.html?${query}`);
    await expect(page.getByRole('tab', { selected: true })).toHaveAccessibleName(/已连接/);
    const pin = page.getByRole('button', { name: '固定工具栏', exact: true });
    const handle = page.getByRole('button', { name: '展开会话工具栏' });
    const dock = page.locator('.keyboard-dock');
    const input = page.getByRole('textbox', { name: '远程键盘输入' });
    await expect(dock).toHaveCount(0);
    await pin.tap();
    await expect(handle).toBeVisible();
    await expect(page.locator('.mobile-keyboard-button')).toHaveCount(0);
    await expect(dock).toHaveAttribute('data-side', 'right');
    const icon = dock.locator('span');
    await expect.poll(() => icon.evaluate(el => el.getBoundingClientRect().right)).toBe(320);
    await dock.tap();
    await expect(input).toBeFocused();
    await expect(dock).toHaveAttribute('aria-pressed', 'true');
    // Some Android versions report a zero click count for a physical tap.
    await dock.evaluate(el => el.dispatchEvent(new PointerEvent('click', { pointerType: 'touch', detail: 0 })));
    await expect(input).toBeFocused();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Input.insertText', { text: '中' });
    await expect.poll(() => page.evaluate(() => (window as any).__keyRequests.map(
      (packet: string[]) => packet.map(Number)))).toEqual([[0x01004e2d, 1], [0x01004e2d, 0]]);
    await page.setViewportSize({ width: 320, height: 410 });
    await expect(dock).toBeInViewport({ ratio: 1 });
    const box = (await dock.boundingBox())!;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + 25, y: box.y + 22 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 44, y: 140 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(dock).toHaveAttribute('data-side', 'left');
    await expect.poll(() => icon.evaluate(el => el.getBoundingClientRect().left)).toBe(0);
    await expect(input).toBeFocused();
    // Safari blocks keyboard dismissal with a Paste prompt if restoring focus reads the clipboard.
    await page.evaluate(() => {
      (window as any).__clipboardReads = 0;
      Object.defineProperty(navigator, 'clipboard', { value: {
        readText: async () => { (window as any).__clipboardReads++; return ''; },
      } });
    });
    await dock.tap();
    await expect(input).not.toBeFocused();
    await expect(input).not.toBeEditable();
    await expect(page.locator('.remote-canvas')).toBeFocused();
    expect(await page.evaluate(() => (window as any).__clipboardReads)).toBe(0);
    await dock.tap();
    await expect(input).toBeFocused();
    await dock.tap();
    await expect(input).not.toBeFocused();
    expect(await page.evaluate(() => (window as any).__mouseRequests)).toEqual([]);
    await page.setViewportSize({ width: 320, height: 700 });
    await expect.poll(async () => (await dock.boundingBox())!.y).toBeGreaterThan(160);
    const saved = await dock.boundingBox();
    expect(saved!.x).toBe(0);
    await page.reload();
    await expect(dock).toHaveAttribute('data-side', 'left');
    await expect.poll(() => dock.boundingBox()).toEqual(saved);
    await dock.press('Enter');
    await expect(input).toBeFocused();
    await page.keyboard.press('Escape');
    await handle.tap();
    await pin.tap();
    await expect(dock).toHaveCount(0);
    await expect(page.locator('.mobile-keyboard-button')).toBeVisible();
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
    await page.waitForTimeout(750); // The host can stay partially resized after the input blurs.
    await expect.poll(() => picture.boundingBox()).toEqual(originalPicture);
    await expect.poll(sizeRequests).toHaveLength(expectedRequests);
    await page.setViewportSize({ width: 320, height: 700 });
    await expect.poll(() => canvas.boundingBox()).toEqual(originalCanvas);
    await expect.poll(() => picture.boundingBox()).toEqual(originalPicture);

    const input = page.getByRole('textbox', { name: '远程键盘输入' });
    await page.getByRole('button', { name: '键盘', exact: true }).tap();
    const commitViewport = () => page.evaluate(() => new Promise<void>(resolve => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    }));
    await page.setViewportSize({ width: 320, height: 668 });
    await commitViewport();
    await expect.poll(() => canvas.boundingBox()).toEqual({ ...originalCanvas!, height: originalCanvas!.height - 32 });
    await page.setViewportSize({ width: 320, height: 700 });
    await commitViewport();
    await expect.poll(() => canvas.boundingBox()).toEqual(originalCanvas);
    await expect(input).toBeFocused();
    await page.setViewportSize({ width: 320, height: 430 });
    await commitViewport();
    await expect.poll(() => canvas.boundingBox()).toEqual({ ...originalCanvas!, height: originalCanvas!.height - 270 });
    await expect(input).toBeFocused();
    await expect.poll(() => picture.boundingBox()).toEqual(originalPicture);
    // Browser chrome can briefly change the viewport again after it reaches full height.
    await page.setViewportSize({ width: 320, height: 700 });
    await commitViewport();
    await expect(input).toBeFocused();
    await page.setViewportSize({ width: 320, height: 668 });
    await commitViewport();
    await expect(input).toBeFocused();
    await expect.poll(() => picture.boundingBox()).toEqual(originalPicture);
    await expect.poll(sizeRequests).toHaveLength(expectedRequests);

    // Once the viewport settles, the system keyboard can disappear while its input still has focus.
    await page.setViewportSize({ width: 320, height: 700 });
    await expect(input).not.toBeFocused();
    await expect(input).not.toBeEditable();
    await picture.tap({ position: { x: 90, y: 90 } });
    await expect(input).not.toBeFocused();
    await expect(canvas).toBeFocused();
    await page.getByRole('button', { name: '键盘', exact: true }).tap();
    await expect(input).toBeFocused();
    await page.keyboard.press('Escape');

    await page.setViewportSize({ width: 320, height: 530 });
    await expect.poll(async () => (await picture.boundingBox())?.height).toBeLessThan(originalPicture!.height);
    await expect.poll(async () => (await sizeRequests()).length).toBe(protocol === 'rdp' ? expectedRequests + 1 : 0);
  });
}
