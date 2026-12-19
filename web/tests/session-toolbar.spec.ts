import { expect, test, type Page } from "@playwright/test";

const preview = (process.env.RD_PREVIEW_ORIGIN || "http://127.0.0.1:18081") +
  "/app/remote-desktop/tests/session-ui-preview.html?workspace&rdp&files";
const pin = (page: Page) => page.getByRole("button", { name: "固定工具栏", exact: true });
const handle = (page: Page) => page.getByRole("button", { name: "展开会话工具栏" });
const heights = (page: Page) => page.evaluate(() =>
  (window as any).__displayRequests.map((size: { height: number }) => size.height));
const startHeight = (page: Page) => page.evaluate(() => (window as any).__createdSessions[0].display.height);
const viewport = (page: Page) => page.locator(".remote-canvas").evaluate(canvas =>
  [canvas.getBoundingClientRect().top, canvas.clientHeight]);
const headerHeight = (page: Page) => page.locator(".remote-session-header").evaluate(bar => bar.getBoundingClientRect().height);

test("pinning reserves exactly the toolbar height, hovering never resizes RDP", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto(preview);
  await expect(page.getByRole("tab", { selected: true })).toHaveAccessibleName(/已连接/);
  const header = await headerHeight(page);
  await expect(pin(page)).toHaveAttribute("aria-pressed", "true");
  expect(await startHeight(page)).toBe(800 - header);
  expect(await viewport(page)).toEqual([header, 800 - header]);
  await expect.poll(() => heights(page)).toEqual([800 - header]);
  await pin(page).click();
  await page.mouse.move(220, 240);
  await expect(handle(page)).toBeVisible();
  await expect(page.locator(".keyboard-dock")).toHaveCount(0);
  await expect.poll(() => heights(page)).toEqual([800 - header, 800]);
  for (let i = 0; i < 2; i++) {
    await page.mouse.move(600, 2);
    await expect(pin(page)).toHaveAttribute("aria-pressed", "false");
    expect(await viewport(page)).toEqual([0, 800]);
    await page.mouse.move(120, 220);
    await expect(handle(page)).toBeVisible();
    expect(await viewport(page)).toEqual([0, 800]);
  }
  expect(await heights(page)).toEqual([800 - header, 800]);

  await page.reload();
  await expect(handle(page)).toBeVisible();
  await expect(page.locator(".remote-canvas")).toBeVisible();
  expect(await startHeight(page)).toBe(800);
  await page.waitForFunction(() => document.querySelector('.remote-session-status[data-state="connected"]'));
  await handle(page).press("Enter");
  await expect(page.getByRole("tab", { selected: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator(".remote-canvas")).toBeFocused();
  await handle(page).hover();
  await page.getByRole("button", { name: "会话设置", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "会话设置" });
  await expect(panel).toBeVisible();
  expect((await panel.boundingBox())!.y).toBeGreaterThanOrEqual(header);
  await page.mouse.move(100, 200);
  await expect(handle(page)).toBeVisible();
  await expect(panel).toBeVisible();
  expect(await heights(page)).toEqual([]);
  await handle(page).hover();
  await pin(page).evaluate(button => button.addEventListener("click", () => {
    (window as any).__pinTime = Date.now();
  }, { once: true }));
  await pin(page).click();
  await expect.poll(() => heights(page)).toEqual([800 - header]);
  const latency = await page.evaluate(() => (window as any).__displayRequests[0].time - (window as any).__pinTime);
  expect(latency).toBeLessThan(200);
  expect(await viewport(page)).toEqual([header, 800 - header]);
});

test("rapid pin changes keep only the latest size while waiting for the previous frame", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("remote-desktop.toolbar-pinned", "false"));
  await page.goto(preview + "&resize-delay=850");
  await page.waitForFunction(() => document.querySelector('.remote-session-status[data-state="connected"]'));
  await handle(page).hover();
  const header = await headerHeight(page);
  await pin(page).click();
  await page.waitForFunction(() => (window as any).__displayRequests.length === 1);
  await pin(page).click();
  await pin(page).click();
  await page.waitForTimeout(1200);
  expect(await heights(page)).toEqual([800 - header]);
  expect(await viewport(page)).toEqual([header, 800 - header]);
});

test("a pinned toolbar follows the final window height after a burst of changes", async ({ page }) => {
  await page.goto(preview);
  await expect(page.getByRole("tab", { selected: true })).toHaveAccessibleName(/已连接/);
  const header = await headerHeight(page);
  await expect.poll(() => heights(page)).toEqual([800 - header]);
  for (const height of [780, 750, 720]) {
    await page.setViewportSize({ width: 1280, height });
  }
  await expect.poll(() => heights(page)).toEqual([800 - header, 720 - header]);
  expect(await viewport(page)).toEqual([header, 720 - header]);
});

test("pinning with a fixed resolution only changes the local viewport", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("remote-desktop.resolution.rdp", "1280x720"));
  await page.goto(preview + "&ignore-resize");
  await expect(page.getByRole("tab", { selected: true })).toHaveAccessibleName(/已连接/);
  expect(await startHeight(page)).toBe(720);
  await pin(page).click();
  await page.mouse.move(100, 200);
  await expect(handle(page)).toBeVisible();
  await handle(page).hover();
  await pin(page).click();
  await page.waitForTimeout(750);
  expect(await heights(page)).toEqual([]);
});

test.describe("touch toolbar", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 320, height: 700 } });
  test("tap reveals both rows without changing the remote viewport", async ({ page }) => {
    await page.goto(preview + "&theme=dark");
    await expect(page.getByRole("tab", { selected: true })).toHaveAccessibleName(/已连接/);
    const height = await headerHeight(page);
    expect(height).toBeGreaterThan(60);
    expect(await viewport(page)).toEqual([height, 700 - height]);
    await pin(page).tap();
    await expect(handle(page)).toBeVisible();
    await handle(page).tap();
    await expect(pin(page)).toBeVisible();
    expect(await viewport(page)).toEqual([0, 700]);
    await expect(page.getByRole("button", { name: "断开当前会话" })).toBeInViewport({ ratio: 1 });
    await page.locator(".remote-canvas").tap({ position: { x: 100, y: 300 } });
    await expect(handle(page)).toBeVisible();
    await handle(page).tap();
    await pin(page).tap();
    expect(await viewport(page)).toEqual([height, 700 - height]);
  });
});
