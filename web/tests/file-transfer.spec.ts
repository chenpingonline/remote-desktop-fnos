import { expect, test } from "@playwright/test";

test.use({ channel: "chrome" });
const preview = "http://127.0.0.1:18081/app/remote-desktop/tests/session-ui-preview.html?workspace&rdp";

test("an incomplete clipboard download cannot be saved", async ({ page }) => {
  await page.goto(preview + "&files&incomplete");
  await page.locator(".remote-canvas:visible").click();
  await page.keyboard.press("Control+c");
  await page.getByRole("button", { name: "文件传输", exact: true }).click();
  await page.getByRole("tab", { name: "下载文件" }).click();
  await page.getByRole("button", { name: "下载到本机 示例.txt" }).click();
  await expect(page.getByText("文件接收不完整，请重新发送")).toBeVisible();
  await expect(page.getByRole("link", { name: "下载 示例.txt" })).toHaveCount(0);
});

test("a copied folder is a single download with its full size", async ({page}) => {
  await page.goto(preview + "&files&copy-folder");
  await page.locator(".remote-canvas:visible").click();
  await page.keyboard.press("Control+c");
  await page.getByRole("button", { name: "文件传输", exact: true }).click();
  await page.getByRole("tab", { name: "下载文件" }).click();
  await expect(page.locator(".copied-files li")).toHaveCount(2);
  await expect(page.locator(".copied-files li").first()).toContainText("3 B");
  await page.getByRole("button", { name: "下载到本机 资料" }).click();
  await expect(page.getByRole("link", {name:"下载 资料.zip"})).toBeVisible();
  expect(await page.evaluate(() => (window as any).__fileTrace)).toEqual(["copy","fetch:0"]);
});

test("file operations share one panel, text stays separate, and tab navigation is keyboard accessible", async ({ page }) => {
  await page.goto(preview + "&files");
  const toolbar = page.getByRole("button", { name: "文件传输", exact: true });
  await toolbar.click();
  const panel = page.getByRole("dialog", { name: "文件传输" });
  const tabs = panel.getByRole("tab");
  await expect(tabs).toHaveText(["上传文件", "下载文件"]);
  await tabs.first().focus();
  await page.keyboard.press("ArrowRight");
  await expect(tabs.nth(1)).toBeFocused();
  await expect(panel.getByRole("tabpanel", { name: "下载文件" })).toBeVisible();
  await page.keyboard.press("End");
  await expect(tabs.last()).toBeFocused();
  await page.keyboard.press("Home");
  await expect(panel.locator(".station")).toBeVisible();
  await expect(tabs.first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(toolbar).toBeFocused();
  await page.getByRole("button", { name: "剪贴板", exact: true }).click();
  const text = page.getByRole("dialog", { name: "文本剪贴板" });
  await expect(text.getByRole("textbox")).toBeVisible();
  await expect(text.getByText("文件中转站")).toHaveCount(0);
  await toolbar.click();
  await expect(text).toHaveCount(0);
  const chooser = page.waitForEvent("filechooser");
  await panel.getByRole("button", { name: "上传文件", exact: true }).click();
  await (await chooser).setFiles({ name: "test.txt", mimeType: "text/plain", buffer: Buffer.from("ok") });
  await expect.poll(() => page.evaluate(() => (window as any).__fileTrace)).toEqual(["station:test.txt"]);
});

test("saving a copied folder preserves empty subdirectories and skips verified files on retry", async ({page}) => {
  await page.addInitScript(() => Object.defineProperty(window, "showDirectoryPicker", { value: () => navigator.storage.getDirectory() }));
  await page.goto(preview + "&files&copy-folder");
  await page.locator(".remote-canvas:visible").click();
  await page.keyboard.press("Control+c");
  await page.getByRole("button", { name: "文件传输", exact: true }).click();
  await page.getByRole("tab", { name: "下载文件" }).click();
  await page.getByRole("button", { name: "保存文件夹 资料" }).click();
  await expect(page.getByText("文件夹已保存")).toBeVisible();
  expect(await page.evaluate(async () => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle("资料");
    const empty = await root.getDirectoryHandle("空目录");
    const file = await (await root.getFileHandle("示例.txt")).getFile();
    return [empty.name, await file.text()];
  })).toEqual(["空目录", "xyz"]);
  await page.getByRole("button", { name: "保存文件夹", exact: true }).click();
  await expect(page.getByText("文件夹已保存")).toBeVisible();
  expect(await page.evaluate(() => (window as any).__transferCalls)).toEqual(["range:0-2"]);
});

for (const width of [1280, 390]) {
  test("old fnOS only disables disk mapping at width " + width, async ({page}) => {
    await page.setViewportSize({width, height: 844});
    await page.goto(preview + "&files&legacy-fnos");
    await expect(page.getByRole("tab", { selected: true })).toHaveAccessibleName(/已连接/);
    await page.getByRole("button", {name:"会话设置", exact:true}).click();
    await page.getByRole("tab", {name:"磁盘映射"}).click();
    const notice = page.getByText(/磁盘映射需要 fnOS 1\.2\.0401/);
    await expect(notice).toBeInViewport({ratio:1});
    await expect(page.getByRole("button", {name:"授权飞牛文件夹"})).toHaveCount(0);
    await expect(page.getByRole("combobox", {name:"飞牛目录"})).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).__fileTrace)).not.toContain("unexpected-disk-request");
    await page.getByRole("button", {name:"文件传输", exact:true}).click();
    await expect(page.getByRole("tab", {name:"上传文件"})).toBeVisible();
  });

  test("disk mapping starts off and new folders are read-only at width " + width, async ({page}) => {
    await page.setViewportSize({width, height: 844});
    await page.emulateMedia({colorScheme: width === 390 ? "dark" : "light"});
    await page.goto(preview + "&files&transfer-enabled");
    const open = async () => {
      await expect(page.getByRole("tablist", { name: "桌面会话" }).getByRole("tab", { selected: true })).toHaveAccessibleName(/已连接/);
      await page.getByRole("button", { name: "会话设置", exact: true }).click();
      await page.getByRole("tab", { name: "磁盘映射" }).click();
    };
    await open();
    const dropdown = page.getByRole("combobox", {name: "飞牛目录"});
    await expect(dropdown).toHaveText("关闭");
    await dropdown.click();
    await expect(page.getByRole("option", {name: /工作资料/})).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(dropdown).toContainText("工作资料");
    const toggle = page.getByRole("switch", {name: "允许写入和删除"});
    await expect(toggle).not.toBeChecked();
    const label = page.locator("label").filter({hasText:"允许写入和删除"});
    await label.click();
    await expect(toggle).toBeChecked();
    const box = (await toggle.boundingBox())!;
    await page.mouse.click(box.x - 4, box.y + box.height/2);
    await expect(toggle).toBeChecked();
    await page.mouse.click(box.x + box.width/2, box.y + box.height/2);
    await expect(toggle).not.toBeChecked();
    await toggle.press("Space");
    await expect(toggle).toBeChecked();
    await dropdown.click();
    await page.getByRole("option", {name:/文档/}).click();
    await expect(toggle).not.toBeChecked();
    expect(await dropdown.evaluate(node => node.closest(".session-card")!.scrollWidth <= node.closest(".session-card")!.clientWidth)).toBeTruthy();
    await page.getByRole("button", {name:"重新连接并应用"}).click();
    await open();
    await expect(dropdown).toContainText("文档");
    await dropdown.click();
    await page.getByRole("option", {name:"关闭"}).click();
    await expect(toggle).toHaveCount(0);
  });
}

test("the standalone fnOS directory picker returns to the same connection in read-only mode", async ({page, context}) => {
  await context.route("**/app-auth/**", route => route.fulfill({contentType: "text/html", body: "授权"}));
  await page.goto(preview + "&files");
  await page.getByRole("button", { name: "会话设置", exact: true }).click();
  await page.getByRole("tab", { name: "磁盘映射" }).click();
  const popup = page.waitForEvent("popup");
  await page.getByRole("button", { name: "授权飞牛文件夹" }).click();
  const auth = await popup;
  await auth.waitForURL("**/app-auth/**", {timeout: 4000});
  const params = new URL(auth.url()).searchParams;
  expect(new URL(auth.url()).pathname).toBe("/app-auth/pick-shared-file");
  expect(params.has("directory")).toBe(false);
  expect(params.get("appName")).toBe("remote-desktop");
  const callback = new URL(params.get("redirectUri")!, page.url());
  callback.search = new URLSearchParams({
    state: params.get("state")!, method: "pickSharedFile", appName: "remote-desktop",
    status: "success", path: JSON.stringify(["/vol1/1000/文档"]),
  }).toString();
  await auth.goto(callback.href, {waitUntil:"commit"});
  await expect(page.getByRole("combobox", {name:"飞牛目录"})).toContainText("文档");
  await expect(page.getByRole("switch", {name:"允许写入和删除"})).not.toBeChecked();
});

test("ordinary users can select readable shared folders but cannot grant access or override read-only ACLs", async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  for (const query of ["&ordinary&no-disks", "&ordinary"]) {
    await page.goto(preview + "&files" + query);
    await page.getByRole("button", {name:"会话设置", exact:true}).click();
    await page.getByRole("tab", {name:"磁盘映射"}).click();
    await expect(page.getByRole("button", {name:"授权飞牛文件夹"})).toHaveCount(0);
    const dropdown = page.getByRole("combobox", {name:"飞牛目录"});
    await expect(dropdown).toHaveText("关闭");
    if (query.includes("no-disks")) {
      await expect(page.getByText("暂无可用目录，请联系管理员授权。")).toBeVisible();
      continue;
    }
    await dropdown.click();
    await page.getByRole("option", {name:/文档/}).click();
    await expect(page.getByText("当前账号仅可读取此目录。")).toBeVisible();
    await expect(page.getByRole("switch", {name:"允许写入和删除"})).toHaveCount(0);
    await expect(page.getByRole("button", {name:"重新连接并应用"})).toBeEnabled();
  }
});
