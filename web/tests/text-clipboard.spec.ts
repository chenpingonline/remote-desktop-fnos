import { expect, test } from "@playwright/test";

test("paste within a focused RDP desktop preserves the remote clipboard", async ({ page }) => {
  const origin = process.env.RD_PREVIEW_ORIGIN || "http://127.0.0.1:18081";
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { value: "MacIntel" });
    (window as any).localText = "本机旧文字";
    Object.defineProperty(navigator, "clipboard", { value: {
      readText: async () => (window as any).localText,
      writeText: async () => { throw new DOMException("Permission denied", "NotAllowedError"); },
    } });
  });
  await page.goto(origin + "/app/remote-desktop/tests/session-ui-preview.html?text-clipboard");
  const canvas = page.locator(".remote-canvas");
  const trace = () => page.evaluate(() => (window as any).__textTrace);
  await canvas.click();
  await expect.poll(trace).toEqual(["offer:本机旧文字"]);
  await page.keyboard.press("Control+c");
  await canvas.click();
  await page.keyboard.press("Control+v"); // Before any copy response.
  await page.evaluate(() => {
    (window as any).__beginRemoteText();
    (window as any).__finishRemoteText("远端内容𠀀🚀");
  });
  await canvas.click();
  await page.keyboard.press("Shift+Insert"); // After writing to the browser was denied.
  await expect.poll(trace).toEqual(["offer:本机旧文字", "copy", "paste", "paste"]);

  // Remote menu copy has no Ctrl+C event. Paste as soon as the remote
  // clipboard is announced, and drop its delayed text after leaving.
  await canvas.evaluate(el => el.blur());
  await canvas.click();
  await page.evaluate(() => (window as any).__beginRemoteText());
  const beforeMenuPaste = await trace();
  await page.keyboard.press("Control+v");
  await expect.poll(trace).toEqual([...beforeMenuPaste, "paste"]);

  // A copy outside this canvas must still be pasteable on return.
  await canvas.evaluate(el => el.blur());
  await page.evaluate(() => { (window as any).localText = "新的本机文字"; });
  await canvas.click();
  await expect.poll(trace).toContain("offer:新的本机文字");
  await page.evaluate(() => (window as any).__finishRemoteText("切换前复制的内容"));
  await page.keyboard.press("Control+v");
  await expect.poll(trace).toEqual([
    ...beforeMenuPaste, "paste", "offer:新的本机文字", "offer:新的本机文字", "paste",
  ]);
});

test("copy in RDP A then paste its synced text in RDP B", async ({ page }) => {
  const origin = process.env.RD_PREVIEW_ORIGIN || "http://127.0.0.1:18081";
  await page.addInitScript(() => {
    let local = "本机原文字";
    Object.defineProperty(navigator, "platform", { value: "MacIntel" });
    Object.defineProperty(navigator, "clipboard", { value: {
      readText: async () => local,
      writeText: async (value: string) => { local = value; },
    } });
  });
  await page.goto(origin + "/app/remote-desktop/tests/session-ui-preview.html?workspace&rdp&text-clipboard");
  const canvas = page.locator(".remote-canvas:visible");
  const trace = () => page.evaluate(() => (window as any).__textTrace);
  await expect(page.getByRole("tab", { name: "台式电脑，已连接" })).toBeVisible();
  await canvas.click();
  await expect.poll(trace).toContain("offer:本机原文字");
  await page.keyboard.press("Control+c");
  await page.evaluate(() => {
    (window as any).__beginRemoteText();
    (window as any).__finishRemoteText("桌面 A 的中文");
  });
  await page.getByRole("button", { name: "新建连接" }).click();
  await page.getByRole("button", { name: "连接另一台电脑" }).click();
  await expect(page.getByRole("tab", { name: "MacBook Pro，已连接" })).toBeVisible();
  await canvas.click();
  await expect.poll(trace).toContain("offer:桌面 A 的中文");
  await page.keyboard.press("Control+v");
  await expect.poll(trace).toEqual(["offer:本机原文字", "copy", "offer:桌面 A 的中文", "offer:桌面 A 的中文", "paste"]);
});

test("an RDP clipboard timeout remains visible after copying locally and can recover in the same session", async ({ page }) => {
  const origin = process.env.RD_PREVIEW_ORIGIN || "http://127.0.0.1:18081";
  await page.clock.install();
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: {
      readText: async () => { throw new DOMException("Permission denied", "NotAllowedError"); },
      writeText: async (value: string) => { (window as any).__copiedText = value; },
    } });
  });
  await page.goto(origin + "/app/remote-desktop/tests/session-ui-preview.html?workspace&rdp&text-clipboard&hold-text-acks");
  await expect(page.getByRole("tab", { name: "台式电脑，已连接" })).toBeVisible();
  const clipboard = page.getByRole("button", { name: "剪贴板", exact: true });
  await clipboard.click();
  const panel = page.getByRole("dialog", { name: "文本剪贴板", exact: true });
  const input = panel.getByRole("textbox", { name: "剪贴板文本" });
  const send = panel.getByRole("button", { name: "发送到远端" });
  const status = panel.getByRole("status");
  const trace = () => page.evaluate(() => (window as any).__textTrace);
  await input.fill("中文🚀");
  await send.click();
  await expect.poll(trace).toEqual(["offer:中文🚀"]);
  await page.clock.fastForward(10001);
  await expect(status).toHaveText("远端剪贴板未确认，请重试");

  await panel.getByRole("button", { name: "复制到本机" }).click();
  await expect(status).toHaveText("已复制到本机，远端剪贴板仍未确认");
  await expect(clipboard.locator(".clipboard-attention")).toBeVisible();
  expect(await page.evaluate(() => (window as any).__copiedText)).toBe("中文🚀");

  await page.locator(".remote-canvas:visible").click();
  await page.evaluate(() => {
    (window as any).__beginRemoteText();
    (window as any).__finishRemoteText("中文🚀");
  });
  await expect(clipboard).toHaveAccessibleDescription("远端文字已复制到本机，远端剪贴板仍未确认");
  await expect(clipboard.locator(".clipboard-attention")).toBeVisible();
  if (!(await panel.isVisible())) await clipboard.click();

  await panel.getByRole("button", { name: "直接输入到远端" }).click();
  await expect(status).toHaveText("已通过键盘发送 3 个字符");
  expect(await page.evaluate(() => (window as any).__keyRequests
    .filter((packet: string[]) => packet[1] === "1").map((packet: string[]) => Number(packet[0]))))
    .toEqual([0x1004e2d, 0x1006587, 0x100d83d, 0x100de80]);

  await input.fill("第二段");
  await send.click();
  await expect.poll(trace).toEqual(["offer:中文🚀", "offer:第二段"]);
  await page.evaluate(() => (window as any).__acknowledgeText(0));
  await expect(status).not.toHaveText("文字已同步");
  await expect(clipboard.locator(".clipboard-attention")).toBeVisible();
  await page.evaluate(() => (window as any).__acknowledgeText(1));
  await expect(status).toHaveText("文字已同步");
  await expect(clipboard.locator(".clipboard-attention")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__createdSessions.length)).toBe(1);
});
