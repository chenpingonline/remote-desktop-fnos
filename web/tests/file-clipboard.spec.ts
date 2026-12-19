import { createServer, get } from "node:http";
import type { AddressInfo } from "node:net";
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
    .toEqual(["copy", "fetch:all", "station:报告.pdf,示例.txt", "install", "paste"]);
  await page.keyboard.press("Control+v");
  await expect.poll(() => page.evaluate(() => (window as any).__fileTrace))
    .toEqual(["copy", "fetch:all", "station:报告.pdf,示例.txt", "install", "paste", "install", "paste"]);
  await page.getByRole("button", { name: "文件传输", exact: true }).click();
  await expect(page.locator(".station-file")).toContainText("报告.pdf 等 2 个文件");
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
  const transfer = page.getByRole("button", { name: "文件传输", exact: true });
  expect(await paste()).toBe(true);
  await expect(transfer).toContainText("0%");
  await expect(transfer).toContainText("49%");
  await expect(transfer).toContainText("99%");
  await expect(transfer).toHaveAttribute("title", /正在准备粘贴/);
  await expect.poll(trace).toEqual(["station:截图.png", "install"]);
  await expect(transfer).toHaveAttribute("title", /已向 Windows 发送文件粘贴/);
  await expect.poll(trace).toEqual(["station:截图.png", "install", "paste"]);
});

test("file transfer continues after blur while text pastes, then the user places the file", async ({ page }) => {
  const origin = process.env.RD_PREVIEW_ORIGIN || "http://127.0.0.1:18081";
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", {
    value: { readText: async () => { throw new DOMException("Permission denied", "NotAllowedError"); } },
  }));
  await page.goto(origin + "/app/remote-desktop/tests/session-ui-preview.html?workspace&rdp&files&text-clipboard&clipboard-upload-delay=1000");
  const canvas = page.locator(".remote-canvas:visible");
  const transfer = page.getByRole("button", { name: "文件传输", exact: true });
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
  await expect.poll(traces).toEqual({ files: ["station:待放置.png"], text: ["offer:返回后直接粘贴文字", "paste"] });
  await expect(transfer).toContainText("99%");
  await expect(transfer).toHaveAttribute("title", /1 个文件已传完，待粘贴/);
  await expect.poll(traces).toEqual({ files: ["station:待放置.png"], text: ["offer:返回后直接粘贴文字", "paste"] });
  await transfer.click();
  await page.getByRole("button", { name: "粘贴已传文件（1）" }).click();
  await expect.poll(traces).toEqual({ files: ["station:待放置.png", "install"], text: ["offer:返回后直接粘贴文字", "paste", "paste"] });
  await expect(transfer).toHaveAttribute("title", /已向 Windows 发送文件粘贴/);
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
    .toEqual(["station:WeChatLinux_x86_64.deb", "install", "paste"]);
});

test("after losing focus only identical files reuse the completed upload", async ({ page }) => {
  await page.goto(filesPage + "&clipboard-upload-delay=650");
  const canvas = page.locator(".remote-canvas:visible");
  const transfer = page.getByRole("button", { name: "文件传输", exact: true });
  await canvas.click();
  await pasteDeb(page);
  await page.waitForFunction(() => (window as any).__clipboardUploadsStarted === 1);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await canvas.click();
  await expect(transfer).toHaveAttribute("title", /已传完，待粘贴/);
  const arrow = transfer.locator(".transfer-arrow");
  await expect(arrow).toHaveClass(/is-ready/);
  await pasteDeb(page);
  const trace = () => page.evaluate(() => (window as any).__fileTrace);
  const upload = "station:WeChatLinux_x86_64.deb";
  await expect.poll(trace).toEqual([upload, "install", "paste"]);
  await pasteDeb(page);
  await expect.poll(trace).toEqual([upload, "install", "paste", "install", "paste"]);
  await pasteDeb(page, 2);
  await expect.poll(trace).toEqual([upload, "install", "paste", "install", "paste", upload, "install", "paste"]);
  await transfer.click();
  await expect(page.locator(".station-file")).toHaveCount(2);
});

test("one station upload can be pasted into two RDP sessions and removed", async ({ page }) => {
  await page.goto(filesPage);
  const transfer = page.getByRole("button", { name: "文件传输", exact: true });
  const file = page.getByRole("button", { name: /拖动 sample.deb/ });
  const trace = () => page.evaluate(() => (window as any).__fileTrace);
  await expect(page.getByRole("tab", { name: "台式电脑，已连接" })).toBeVisible();
  await transfer.click();
  await page.getByLabel("选择上传文件", {exact:true}).setInputFiles({
    name: "sample.deb", mimeType: "application/octet-stream", buffer: Buffer.alloc(1024*1024+7),
  });
  await expect(page.getByText("sample.deb")).toBeVisible();
  await expect(file).toHaveAccessibleName(/台式电脑/);
  await file.dragTo(page.locator(".remote-surface:visible"), { targetPosition: { x: 200, y: 150 } });
  await expect.poll(trace).toEqual(["station:sample.deb", "install", "paste"]);
  await page.getByRole("button", { name: "新建连接" }).click();
  await page.getByRole("button", { name: "连接另一台电脑" }).click();
  await expect(page.getByRole("tab", { name: "MacBook Pro，已连接" })).toBeVisible();
  await transfer.click();
  await expect(file).toHaveAccessibleName(/MacBook Pro/);
  await file.press("Enter");
  await expect.poll(trace).toEqual(["station:sample.deb", "install", "paste", "install", "paste"]);
  await transfer.click();
  await page.getByRole("button", { name: "移除 sample.deb" }).click();
  await page.getByRole("button", { name: "确认移除" }).click();
  await expect(page.getByText("暂无文件")).toBeVisible();
});

// Chromium can route <a download> outside Playwright's request interception.
// Serve the attachment and preview on the same temporary loopback origin.
const downloads = test.extend<{ downloadOrigin: string }>({
  downloadOrigin: async ({}, use) => {
    const server = createServer((req, res) => {
      if (req.url?.endsWith("/downloads/" + "c".repeat(64))) {
        res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Disposition": "attachment" });
        res.end("xyz");
        return;
      }
      get(previewOrigin + req.url, upstream => {
        res.writeHead(upstream.statusCode!, upstream.headers);
        upstream.pipe(res);
      }).on("error", () => res.writeHead(502).end());
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    try { await use("http://127.0.0.1:" + (server.address() as AddressInfo).port); }
    finally { server.closeAllConnections(); server.close(); }
  }
});

for (const drive of [false, true]) {
  downloads("copy only advertises files, download reads only the chosen file, drive " + drive, async ({ page, downloadOrigin }) => {
    await page.goto(filesPage.replace(previewOrigin, downloadOrigin) + (drive ? "&transfer-enabled&resumable" : ""));
    await page.locator(".remote-canvas:visible").click();
    await page.keyboard.press("Control+c");
    const trace = () => page.evaluate(() => (window as any).__fileTrace);
    const toolbar = page.getByRole("button", { name: "文件传输", exact: true });
    await expect(toolbar).toHaveAttribute("aria-description", "2 个文件可下载");
    const arrow = toolbar.locator(".transfer-arrow");
    const folderStroke = () => toolbar.locator("svg").evaluate(icon => getComputedStyle(icon).stroke);
    await expect(toolbar.locator(".clipboard-attention")).toHaveCount(0);
    await expect(arrow).not.toHaveCSS("stroke", await folderStroke());
    await toolbar.click();
    const panel = page.getByRole("dialog", { name: "文件传输" });
    await expect(panel.getByRole("button", { name: "下载到本机 报告.pdf" })).toBeVisible();
    expect(await trace()).toEqual(["copy"]);
    const downloading = page.waitForEvent("download");
    await panel.getByRole("button", { name: "下载到本机 示例.txt" }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe("示例.txt");
    const chunks: Buffer[] = [];
    for await (const bytes of await download.createReadStream()) chunks.push(bytes);
    expect(Buffer.concat(chunks).toString()).toBe("xyz");
    expect(await trace()).toEqual(["copy", "fetch:1"]);
    await page.evaluate(() => (window as any).__clearCopiedFiles());
    await expect(panel.getByText("报告.pdf")).toHaveCount(0);
    await expect(toolbar).not.toHaveAttribute("aria-description", "2 个文件可下载");
    await expect(panel.getByRole("link", {name:"下载 示例.txt"})).toBeVisible();
    await panel.getByRole("button", {name:"清除暂存 示例.txt"}).click();
    await expect(arrow).toHaveCSS("stroke", await folderStroke());
  });
}

test("ordinary paste in the source desktop never fetches files", async ({ page }) => {
  await page.goto(filesPage);
  await page.locator(".remote-canvas:visible").click();
  await page.keyboard.press("Control+c");
  await expect(page.getByRole("button", {name: "文件传输", exact: true})).toHaveAttribute("aria-description", "2 个文件可下载");
  await page.keyboard.press("Control+v");
  await expect.poll(() => page.evaluate(() => (window as any).__fileTrace))
    .toEqual(["copy", "local-paste"]);
});

test("picker, Ctrl+V and external drop share a batch until it is removed", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "platform", { value: "Win32" }));
  await page.goto(filesPage);
  const canvas = page.locator(".remote-canvas:visible");
  const transfer = page.getByRole("button", { name: "文件传输", exact: true });
  const trace = () => page.evaluate(() => (window as any).__fileTrace);
  const place = (action: "paste" | "drop") => canvas.evaluate((target, action) => {
    const data = new DataTransfer();
    data.items.add(new File(["abc"], "a.txt"));
    data.items.add(new File(["def"], "b.txt"));
    const options = { bubbles: true, cancelable: true };
    if (action === "drop") return target.dispatchEvent(new DragEvent("drop", { ...options, dataTransfer: data }));
    const key = new KeyboardEvent("keydown", { ...options, key: "v", ctrlKey: true });
    if (!target.dispatchEvent(key)) throw new Error("Ctrl+V didn't reach native paste");
    return target.dispatchEvent(new ClipboardEvent("paste", { ...options, clipboardData: data }));
  }, action);
  await transfer.click();
  await page.getByLabel("选择上传文件", {exact:true}).setInputFiles([
    { name: "a.txt", mimeType: "text/plain", buffer: Buffer.from("abc") },
    { name: "b.txt", mimeType: "text/plain", buffer: Buffer.from("def") },
  ]);
  const batch = "station:a.txt,b.txt";
  await expect(page.locator(".station-file")).toContainText("a.txt 等 2 个文件");
  expect(await trace()).toEqual([batch]);
  await page.getByRole("button", { name: "关闭传输面板" }).click();
  await canvas.click();
  expect(await place("paste")).toBe(false);
  await expect.poll(trace).toEqual([batch, "install", "paste"]);
  expect(await place("drop")).toBe(false);
  await expect.poll(trace).toEqual([batch, "install", "paste", "install", "paste"]);
  await transfer.click();
  await page.getByRole("button", { name: /移除 a.txt/ }).click();
  await page.getByRole("button", { name: "确认移除" }).click();
  await expect(page.locator(".station-file")).toHaveCount(0);
  await place("drop");
  await expect.poll(trace).toEqual([batch, "install", "paste", "install", "paste", batch, "install", "paste"]);
});
