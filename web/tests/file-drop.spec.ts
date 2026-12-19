import { expect, test, type Page } from "@playwright/test";

const preview = (process.env.RD_PREVIEW_ORIGIN || "http://127.0.0.1:18081") +
  "/app/remote-desktop/tests/session-ui-preview.html?workspace&rdp&files&resumable";

async function open(page: Page, drive = true) {
  await page.goto(preview + (drive ? "&transfer-enabled" : ""));
  await expect(page.getByRole("tab", { selected: true })).toHaveAccessibleName(/已连接/);
}

async function drop(page: Page, selector: string, size: number, directory = false) {
  return page.locator(selector).evaluate((element, { size, directory }) => {
    const data = new DataTransfer();
    // Chromium protects dropEffect outside a native OS drag session.
    Object.defineProperty(data, "dropEffect", { value: "none", writable: true });
    data.setData("text/plain", "WeChatLinux_x86_64.deb");
    data.items.add(new File(["x"], "WeChatLinux_x86_64.deb"));
    const original = DataTransferItem.prototype.webkitGetAsEntry;
    if (directory) {
      Object.defineProperty(DataTransferItem.prototype, "webkitGetAsEntry", { value: () => ({
        isDirectory: true, fullPath: "/folder", createReader: () => ({ readEntries: (done: Function) => done([]) }),
      }) });
    } else if (size !== 1) {
      // Exercise size validation without allocating hundreds of MiB for a rejected upload.
      Object.defineProperty(data.files[0], "size", { value: size });
    }
    const send = (type: string) => !element.dispatchEvent(new DragEvent(type, {
      dataTransfer: data, bubbles: true, cancelable: true,
    }));
    try {
      return send("dragover") && data.dropEffect === "copy" && send("drop");
    } finally {
      if (directory) DataTransferItem.prototype.webkitGetAsEntry = original;
    }
  }, { size, directory });
}

for (const drive of [true, false]) {
  test("canvas uses clipboard with transfer drive " + (drive ? "on" : "off"), async ({ page }) => {
    await open(page, drive);
    if (drive) await page.getByRole("button", { name: "文件传输", exact: true }).click();
    expect(await drop(page, ".remote-canvas", 1)).toBe(true);
    await expect.poll(() => page.evaluate(() => (window as any).__fileTrace))
      .toEqual(["station:WeChatLinux_x86_64.deb", "install", "paste"]);
    await expect(page.locator(".file-transfer")).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).__transferCalls)).toEqual([]);
  });
}

test("panel and canvas share the same station without a redirected drive", async ({ page }) => {
  await open(page);
  const transfer = page.getByRole("button", { name: "文件传输", exact: true });
  await transfer.click();
  expect(await drop(page, ".file-transfer", 2 ** 31 + 1)).toBe(true);
  await expect(page.getByRole("alert")).toContainText("单个文件不能超过 2G");
  expect(await drop(page, ".file-transfer", 1)).toBe(true);
  await expect(page.locator(".station-file")).toBeVisible();
  const trace = () => page.evaluate(() => (window as any).__fileTrace);
  expect(await trace()).toEqual(["station:WeChatLinux_x86_64.deb"]);
  expect(await drop(page, ".remote-canvas", 1)).toBe(true);
  await expect.poll(trace).toEqual(["station:WeChatLinux_x86_64.deb", "install", "paste"]);
  expect(await page.evaluate(() => (window as any).__transferCalls)).toEqual([]);
  await transfer.click();
  await expect(page.getByText(/传输盘/)).toHaveCount(0);
  await expect(page.getByRole("button", {name: "上传文件夹", exact: true})).toBeVisible();
});

test("dropping an empty directory on the canvas uses the clipboard", async ({ page }) => {
  await open(page, false);
  expect(await drop(page, ".remote-canvas", 1, true)).toBe(true);
  await expect.poll(() => page.evaluate(() => (window as any).__fileTrace)).toEqual(["station:folder", "install", "paste"]);
  expect(await page.evaluate(() => (window as any).__transferCalls)).toEqual([]);
});

test("station file drag focuses the drop point and reuses the upload", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "文件传输", exact: true }).click();
  expect(await drop(page, ".station", 1)).toBe(true);
  await expect(page.locator(".station-file")).toBeVisible();
  const trace = () => page.evaluate(() => (window as any).__fileTrace);
  expect(await trace()).toEqual(["station:WeChatLinux_x86_64.deb"]);
  await expect(page.locator(".station summary")).toHaveText("单文件最大 2G");
  const file = page.locator(".station-file");
  await file.click();
  expect(await trace()).toEqual(["station:WeChatLinux_x86_64.deb"]);
  // Browser pixels and remote pixels can differ. Use a click at the same
  // screen location as the reference for the scaled drop coordinates.
  const desktop = page.locator(".remote-surface");
  const position = { x: 178, y: 125 };
  await file.dragTo(desktop, { targetPosition: position });
  await expect.poll(trace).toEqual(["station:WeChatLinux_x86_64.deb", "install", "paste"]);
  const clicks = () => page.evaluate(() => (window as any).__mouseRequests.filter((r: string[]) => r[2] === "1"));
  const dropClick = await clicks();
  expect(dropClick).toHaveLength(1);
  await desktop.click({ position });
  await expect.poll(clicks).toEqual([dropClick[0], dropClick[0]]);
  expect(await page.evaluate(() => (window as any).__transferCalls)).toEqual([]);
});

async function openStation(page: Page, params = "") {
  await page.goto(preview + params);
  await expect(page.getByRole("tab", { selected: true })).toHaveAccessibleName(/已连接/);
  await page.getByRole("button", { name: "文件传输", exact: true }).click();
  await drop(page, ".station", 1);
  const file = page.locator(".station-file");
  await expect(file).toBeVisible();
  return file;
}

test("station drag keeps the file under the pointer, including at viewport edges", async ({ page }) => {
  const file = await openStation(page);
  await file.hover();
  await page.mouse.down();
  await page.mouse.move(500, 250);
  const preview = page.locator(".station-preview");
  const icon = (await preview.locator("svg").boundingBox())!;
  expect(icon.x + icon.width / 2).toBeCloseTo(500, 0);
  expect(icon.y + icon.height / 2).toBeCloseTo(250, 0);

  const { width, height } = page.viewportSize()!;
  for (const [x, y] of [[2, 2], [width - 2, height - 2]]) {
    await page.mouse.move(x, y);
    await expect.poll(() => preview.evaluate((element, point) => {
      const r = element.getBoundingClientRect();
      return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight &&
        r.left <= point.x && point.x <= r.right && r.top <= point.y && point.y <= r.bottom;
    }, { x, y })).toBe(true);
  }
  await page.keyboard.press("Escape");
  await page.mouse.up();
});

test("cancel, toolbar and panel drops do not send a file or a remote click", async ({ page }) => {
  const file = await openStation(page);
  await file.dragTo(page.locator(".station summary"));
  await file.dragTo(page.getByRole("button", { name: "新建连接" }));
  await file.hover();
  await page.mouse.down();
  await page.mouse.move(200, 200);
  await expect(page.locator(".station-preview")).toContainText("松开发送");
  await page.keyboard.press("Escape");
  await expect(page.locator(".station-preview")).toHaveCount(0);
  await page.mouse.up();
  await expect(file).toBeVisible();
  expect(await page.evaluate(() => (window as any).__fileTrace)).toEqual(["station:WeChatLinux_x86_64.deb"]);
  expect(await page.evaluate(() => (window as any).__mouseRequests.some((r: string[]) => r[2] === "1"))).toBe(false);
});

test("a second click cancels a pending station placement", async ({ page }) => {
  const file = await openStation(page, "&clipboard-install-delay=750");
  const desktop = page.locator(".remote-surface");
  await file.dragTo(desktop, { targetPosition: { x: 100, y: 130 } });
  const trace = () => page.evaluate(() => (window as any).__fileTrace);
  await expect.poll(trace).toEqual(["station:WeChatLinux_x86_64.deb", "install"]);
  await desktop.click({ position: { x: 220, y: 160 } });
  await expect(page.getByRole("button", { name: "文件传输", exact: true })).toHaveAttribute("title", /重试/);
  expect(await trace()).toEqual(["station:WeChatLinux_x86_64.deb", "install"]);
});

test.describe("touch station", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test("drag from the file row on a narrow screen", async ({ page, context }) => {
    const file = await openStation(page);
    const box = (await file.boundingBox())!;
    const target = (await page.locator(".remote-surface").boundingBox())!;
    const cdp = await context.newCDPSession(page);
    const point = { x: target.x + target.width / 2, y: target.y + target.height / 4 };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + 25, y: box.y + 20 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [point] });
    await expect(page.locator(".station-preview")).toContainText("松开发送");
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect.poll(() => page.evaluate(() => (window as any).__fileTrace))
      .toEqual(["station:WeChatLinux_x86_64.deb", "install", "paste"]);
  });
});
