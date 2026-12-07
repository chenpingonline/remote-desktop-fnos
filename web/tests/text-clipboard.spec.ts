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
