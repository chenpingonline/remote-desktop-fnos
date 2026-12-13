import { expect, test } from "@playwright/test";

test("copy in A and paste immediately after switching to B", async ({ page }) => {
  const origin = process.env.RD_PREVIEW_ORIGIN || "http://127.0.0.1:18081";
  await page.goto(origin + "/app/remote-desktop/tests/session-ui-preview.html?workspace&rdp&files");
  const a = page.getByRole("tab", { name: "台式电脑，已连接" });
  const b = page.getByRole("tab", { name: "MacBook Pro，已连接" });
  await expect(a).toBeVisible();
  await page.getByRole("button", { name: "新建连接" }).click();
  await page.getByRole("button", { name: "连接另一台电脑" }).click();
  await expect(b).toBeVisible();
  await a.click();
  await page.locator(".remote-canvas:visible").click();
  await page.keyboard.press("Control+c");
  await b.click();
  await page.keyboard.press("Control+v");
  await expect.poll(() => page.evaluate(() => (window as any).__fileTrace))
    .toEqual(["copy", "install", "paste"]);
});

test("a Mac paste offers files before sending the remote paste key", async ({ page }) => {
  const origin = process.env.RD_PREVIEW_ORIGIN || "http://127.0.0.1:18081";
  await page.addInitScript(() => Object.defineProperty(navigator, "platform", { value: "MacIntel" }));
  await page.goto(origin + "/app/remote-desktop/tests/session-ui-preview.html?workspace&rdp&files&clipboard-upload-delay=450&clipboard-install-delay=650");
  const canvas = page.locator(".remote-canvas:visible");
  await canvas.click();
  const trace = () => page.evaluate(() => (window as any).__fileTrace);
  const paste = () => canvas.evaluate(target => {
    const nativeShortcut = new KeyboardEvent("keydown", { key: "v", metaKey: true, cancelable: true, bubbles: true });
    target.dispatchEvent(nativeShortcut);
    if (nativeShortcut.defaultPrevented) throw new Error("Command+V must reach the browser paste event");

    const data = new DataTransfer();
    data.setData("text/plain", "A file may also have a text representation");
    data.items.add(new File([new Uint8Array(2 * 1024 * 1024 + 4)], "截图.png", { type: "image/png" }));
    return !target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  const clipboard = page.getByRole("button", { name: "剪贴板", exact: true });
  expect(await paste()).toBe(true);
  await expect(clipboard).toContainText("0%");
  await expect(clipboard).toContainText("49%");
  await expect(clipboard).toContainText("99%");
  await expect(clipboard).toHaveAttribute("title", /正在准备粘贴/);
  await expect.poll(trace).toEqual(["upload:截图.png", "install"]);
  await expect(clipboard).toHaveAttribute("title", /已向 Windows 发送文件粘贴/);
  await expect.poll(trace).toEqual(["upload:截图.png", "install", "paste"]);
});

test("file transfer continues after blur while text pastes, then the user places the file", async ({ page }) => {
  const origin = process.env.RD_PREVIEW_ORIGIN || "http://127.0.0.1:18081";
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", {
    value: { readText: async () => { throw new DOMException("Permission denied", "NotAllowedError"); } },
  }));
  await page.goto(origin + "/app/remote-desktop/tests/session-ui-preview.html?workspace&rdp&files&text-clipboard&clipboard-upload-delay=1000");
  const canvas = page.locator(".remote-canvas:visible");
  const clipboard = page.getByRole("button", { name: "剪贴板", exact: true });
  await canvas.click();
  await canvas.evaluate(target => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(1024 * 1024 + 4)], "待放置.png"));
    target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await page.waitForFunction(() => (window as any).__clipboardUploadsStarted === 1);
  await canvas.evaluate(target => (target as HTMLElement).blur());
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.waitForFunction(() => (window as any).__clipboardUploadsStarted === 2);
  await canvas.click();
  await canvas.evaluate(target => {
    const data = new DataTransfer();
    data.setData("text/plain", "返回后直接粘贴文字");
    target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  const traces = () => page.evaluate(() => ({ files: (window as any).__fileTrace, text: (window as any).__textTrace }));
  await expect.poll(traces).toEqual({ files: ["upload:待放置.png"], text: ["offer:返回后直接粘贴文字", "paste"] });
  await expect(clipboard).toContainText("99%");
  await expect(clipboard).toHaveAttribute("title", /1 个文件已传完，待粘贴/);
  await expect.poll(traces).toEqual({ files: ["upload:待放置.png"], text: ["offer:返回后直接粘贴文字", "paste"] });
  await clipboard.click();
  await page.getByRole("button", { name: "粘贴已传文件（1）" }).click();
  await expect.poll(traces).toEqual({ files: ["upload:待放置.png", "install"], text: ["offer:返回后直接粘贴文字", "paste", "paste"] });
  await expect(clipboard).toHaveAttribute("title", /已向 Windows 发送文件粘贴/);
});

const previewOrigin = process.env.RD_PREVIEW_ORIGIN || "http://127.0.0.1:18081";
const filesPage = previewOrigin + "/app/remote-desktop/tests/session-ui-preview.html?workspace&rdp&files";

async function pasteDeb(page: import("@playwright/test").Page, value = 1) {
  await page.locator(".remote-canvas:visible").evaluate((canvas, byte) => {
    const data = new DataTransfer();
    data.setData("text/plain", "WeChatLinux_x86_64.deb");
    data.items.add(new File([new Uint8Array([byte])], "WeChatLinux_x86_64.deb"));
    canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "v", metaKey: true, bubbles: true }));
    canvas.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, value);
}

test("desktop clicks and navigation during upload preserve automatic file paste", async ({ page }) => {
  await page.goto(filesPage + "&clipboard-upload-delay=900");
  const canvas = page.locator(".remote-canvas:visible");
  await canvas.click();
  await pasteDeb(page);
  await page.waitForFunction(() => (window as any).__clipboardUploadsStarted === 1);
  await canvas.dblclick();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect.poll(() => page.evaluate(() => (window as any).__fileTrace))
    .toEqual(["upload:WeChatLinux_x86_64.deb", "install", "paste"]);
});

test("after losing focus only identical files reuse the completed upload", async ({ page }) => {
  await page.goto(filesPage + "&clipboard-upload-delay=650");
  const canvas = page.locator(".remote-canvas:visible");
  const clipboard = page.getByRole("button", { name: "剪贴板", exact: true });
  await canvas.click();
  await pasteDeb(page);
  await page.waitForFunction(() => (window as any).__clipboardUploadsStarted === 1);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await canvas.click();
  await expect(clipboard).toHaveAttribute("title", /已传完，待粘贴/);
  await pasteDeb(page, 2);
  await expect(clipboard).toHaveAttribute("title", /已传完，待粘贴/);
  await clipboard.click();
  await expect(page.getByText(/文件内容不同/)).toBeVisible();
  await canvas.click({ position: { x: 50, y: 50 } });
  await pasteDeb(page);
  await expect.poll(() => page.evaluate(() => (window as any).__fileTrace))
    .toEqual(["upload:WeChatLinux_x86_64.deb", "install", "paste"]);
});

test("one station upload can be pasted into two RDP sessions and removed", async ({ page }) => {
  await page.goto(filesPage);
  const clipboard = page.getByRole("button", { name: "剪贴板", exact: true });
  const station = page.getByRole("button", { name: "文件中转站" });
  const file = page.getByRole("button", { name: /拖动 sample.deb/ });
  const trace = () => page.evaluate(() => (window as any).__fileTrace);
  await expect(page.getByRole("tab", { name: "台式电脑，已连接" })).toBeVisible();
  await clipboard.click();
  await station.click();
  await page.getByLabel("选择中转文件").setInputFiles({
    name: "sample.deb", mimeType: "application/octet-stream", buffer: Buffer.alloc(1024*1024+7),
  });
  await expect(page.getByText("sample.deb")).toBeVisible();
  await expect(file).toHaveAccessibleName(/台式电脑/);
  await file.dragTo(page.locator(".remote-surface:visible"), { targetPosition: { x: 200, y: 150 } });
  await expect.poll(trace).toEqual(["station:sample.deb", "install", "paste"]);
  await page.getByRole("button", { name: "新建连接" }).click();
  await page.getByRole("button", { name: "连接另一台电脑" }).click();
  await expect(page.getByRole("tab", { name: "MacBook Pro，已连接" })).toBeVisible();
  await clipboard.click();
  await station.click();
  await expect(file).toHaveAccessibleName(/MacBook Pro/);
  await file.press("Enter");
  await expect.poll(trace).toEqual(["station:sample.deb", "install", "paste", "install", "paste"]);
  await clipboard.click();
  await page.getByRole("button", { name: "移除 sample.deb" }).click();
  await page.getByRole("button", { name: "确认移除" }).click();
  await expect(page.getByText("中转站暂无文件")).toBeVisible();
});
