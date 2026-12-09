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
