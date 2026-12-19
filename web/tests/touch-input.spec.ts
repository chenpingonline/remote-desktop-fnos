import { expect, test, type Page } from '@playwright/test';

test.use({
  channel: 'chrome',
  hasTouch: true,
  isMobile: true,
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
});

async function openDesktop(page: Page, protocol: string) {
  const query = protocol === 'rdp' ? 'workspace&rdp&ignore-resize' : 'workspace';
  await page.goto(`http://127.0.0.1:18081/app/remote-desktop/tests/session-ui-preview.html?${query}`);
  await expect(page.getByRole('tab', { selected: true })).toHaveAccessibleName(/已连接/);
}

function mouseRequests(page: Page) {
  return page.evaluate(() => (window as Window & {
    __mouseRequests: string[][];
  }).__mouseRequests);
}

for (const protocol of ['rdp', 'vnc']) {
  test(`${protocol.toUpperCase()} single tap sends one left click at the same remote position`, async ({ page }) => {
    await openDesktop(page, protocol);
    await page.locator('.remote-surface > div').tap({ timeout: 5000 });
    await expect.poll(async () => (await mouseRequests(page)).map(([, , buttons]) => buttons))
      .toEqual(['0', '1', '0']);
    const [move, down, up] = await mouseRequests(page);
    expect(down.slice(0, 2)).toEqual(move.slice(0, 2));
    expect(up.slice(0, 2)).toEqual(move.slice(0, 2));
  });

  test(`${protocol.toUpperCase()} swipes send wheel ticks in all four directions without clicks`, async ({ page, context }) => {
    await openDesktop(page, protocol);
    const { x, y } = (await page.locator('.remote-surface > div').boundingBox())!;
    const origin = { x: x + 120, y: y + 90 };
    const cdp = await context.newCDPSession(page);
    await page.touchscreen.tap(origin.x, origin.y);
    await expect.poll(async () => (await mouseRequests(page)).length).toBe(3);
    let previousCount = 3;
    for (const { dx, dy, mask } of [
      { dx: 5, dy: 60, mask: '8' },
      { dx: 5, dy: -60, mask: '16' },
      { dx: 60, dy: 5, mask: '32' },
      { dx: -60, dy: 5, mask: '64' },
    ]) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [origin] });
      for (const fraction of [0.5, 1]) {
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove', touchPoints: [{ x: origin.x + dx * fraction, y: origin.y + dy * fraction }],
        });
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect.poll(async () => (await mouseRequests(page)).length).toBe(previousCount + 7);
      const newPackets = (await mouseRequests(page)).slice(previousCount);
      expect(newPackets.map(([, , buttons]) => buttons)).toEqual(['0', mask, '0', mask, '0', mask, '0']);
      const anchor = newPackets[0].slice(0, 2);
      expect(newPackets.every(packet => packet[0] === anchor[0] && packet[1] === anchor[1])).toBe(true);
      previousCount += newPackets.length;
    }
  });

  for (const [action, packets] of [
    ['右键', ['0', '4', '0']],
    ['双击', ['0', '1', '0', '0', '1', '0']],
  ] as const) {
    test(protocol + ' long press ' + action + ' fires once and survives reload', async ({ page, context }) => {
      await openDesktop(page, protocol);
      const openInput = async () => {
        await page.getByRole('button', { name: '会话设置', exact: true }).tap();
        await page.getByRole('tab', { name: '操控' }).tap();
      };
      await openInput();
      const group = page.getByRole('radiogroup', { name: '单指长按' });
      await expect(group.getByRole('radio', { name: '拖动' })).toBeChecked();
      const choice = group.getByRole('radio', { name: action });
      await choice.tap();
      await expect(choice).toBeChecked();
      await page.getByRole('button', { name: '关闭会话设置' }).tap();
      const { x, y } = (await page.locator('.remote-surface > div').boundingBox())!;
      const origin = { x: x + 100, y: y + 100 };
      const cdp = await context.newCDPSession(page);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [origin] });
      const buttons = async () => (await mouseRequests(page)).map(([, , mask]) => mask);
      await expect.poll(buttons).toEqual(packets);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...origin, x: origin.x + 40 }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.touchscreen.tap(origin.x, origin.y);
      await expect.poll(buttons).toEqual([...packets, '0', '1', '0']);
      const events = await mouseRequests(page);
      expect(events.every(([px, py]) => px === events[0][0] && py === events[0][1])).toBe(true);
      await page.reload();
      await expect(page.getByRole('tab', { selected: true })).toHaveAccessibleName(/已连接/);
      await openInput();
      await expect(choice).toBeChecked();
      await choice.press('ArrowLeft');
      await expect(group.getByRole('radio', { name: action === '双击' ? '右键' : '拖动' })).toBeChecked();
    });
  }

  for (const endEvent of ['touchEnd', 'touchCancel'] as const) {
    test(`${protocol.toUpperCase()} a held touch drags and releases on ${endEvent}`, async ({ page, context }) => {
      await openDesktop(page, protocol);
      const { x, y } = (await page.locator('.remote-surface > div').boundingBox())!;
      const origin = { x: x + 100, y: y + 100 };
      const cdp = await context.newCDPSession(page);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [origin] });
      await expect.poll(async () => (await mouseRequests(page)).map(([, , buttons]) => buttons))
        .toEqual(['0', '1']);
      for (const offset of [5, 60]) {
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove', touchPoints: [{ x: origin.x + offset, y: origin.y }],
        });
      }
      await cdp.send('Input.dispatchTouchEvent', { type: endEvent, touchPoints: [] });
      await expect.poll(async () => (await mouseRequests(page)).map(([, , buttons]) => buttons))
        .toEqual(['0', '1', '1', '1', '0']);
      const [move, down, firstDrag, lastDrag, up] = await mouseRequests(page);
      expect(down.slice(0, 2)).toEqual(move.slice(0, 2));
      expect(firstDrag.slice(0, 2)).not.toEqual(down.slice(0, 2));
      expect(up.slice(0, 2)).toEqual(lastDrag.slice(0, 2));
    });
  }

  test(`${protocol.toUpperCase()} a stationary long press releases the left button without a menu`, async ({ page, context }) => {
    await openDesktop(page, protocol);
    const { x, y } = (await page.locator('.remote-surface > div').boundingBox())!;
    const origin = { x: x + 100, y: y + 100 };
    const cdp = await context.newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [origin] });
    await page.waitForTimeout(550);
    expect((await mouseRequests(page)).map(([, , buttons]) => buttons)).toEqual(['0', '1']);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(async () => (await mouseRequests(page)).map(([, , buttons]) => buttons))
      .toEqual(['0', '1', '0']);
  });

  test(`${protocol.toUpperCase()} two-finger tap right-clicks at the first finger`, async ({ page, context }) => {
    await openDesktop(page, protocol);
    const { x, y } = (await page.locator('.remote-surface > div').boundingBox())!;
    const first = { x: x + 100, y: y + 100, id: 1 };
    const second = { x: x + 160, y: y + 100, id: 2 };
    const cdp = await context.newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [first] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [first, second] });
    expect(await mouseRequests(page)).toEqual([]);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(async () => (await mouseRequests(page)).map(([, , buttons]) => buttons))
      .toEqual(['0', '4', '0']);
    await page.touchscreen.tap(first.x, first.y);
    const packets = await mouseRequests(page);
    expect(packets[1].slice(0, 2)).toEqual(packets[4].slice(0, 2));
  });

  test(`${protocol.toUpperCase()} two-finger movement cancels both the hold and the right click`, async ({ page, context }) => {
    await openDesktop(page, protocol);
    const { x, y } = (await page.locator('.remote-surface > div').boundingBox())!;
    const first = { x: x + 100, y: y + 100, id: 1 };
    const second = { x: x + 160, y: y + 100, id: 2 };
    const cdp = await context.newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [first, second] });
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove', touchPoints: [first, { ...second, x: second.x + 50 }],
    });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(400);
    expect(await mouseRequests(page)).toEqual([]);
  });

  for (const { scenario, offset, delay, snap } of [
    { scenario: 'quick nearby taps', offset: 5, delay: 0, snap: true },
    { scenario: 'quick separated taps', offset: 20, delay: 0, snap: false },
    { scenario: 'slow nearby taps', offset: 5, delay: 350, snap: false },
  ]) {
    test(`${protocol.toUpperCase()} ${scenario} send ${snap ? 'matching' : 'distinct'} click positions`, async ({ page }) => {
      await openDesktop(page, protocol);
      const { x, y } = (await page.locator('.remote-surface > div').boundingBox())!;
      await page.touchscreen.tap(x + 100, y + 100);
      if (delay) await page.waitForTimeout(delay);
      await page.touchscreen.tap(x + 100 + offset, y + 100);

      await expect.poll(async () => (await mouseRequests(page)).map(([, , buttons]) => buttons))
        .toEqual(['0', '1', '0', '0', '1', '0']);
      const [, first, firstUp, , second, secondUp] = await mouseRequests(page);
      expect(firstUp.slice(0, 2)).toEqual(first.slice(0, 2));
      expect(secondUp.slice(0, 2)).toEqual(second.slice(0, 2));
      if (snap) expect(second).toEqual(first);
      else expect(second).not.toEqual(first);
    });
  }
}
