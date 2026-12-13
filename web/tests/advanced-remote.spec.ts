import { expect, test } from "@playwright/test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test.use({ channel: "chrome" });
const preview = "http://127.0.0.1:18081/app/remote-desktop/tests/session-ui-preview.html?workspace&rdp";

test("a folder upload resumes after its first chunk response is lost", async ({ page }) => {
  const root = await mkdtemp(join(tmpdir(), "rdp-folder-"));
  try {
    const folder = join(root, "示例目录");
    await mkdir(join(folder, "子目录"), { recursive: true });
    await writeFile(join(folder, "子目录", "sample.bin"), Buffer.alloc(1024 * 1024 + 12, 7));
    await page.addInitScript(() => Object.defineProperty(window, "showDirectoryPicker", { value: undefined }));
    await page.goto(preview + "&transfer-enabled&resumable");
    await expect(page.getByRole("tab", { selected: true })).toHaveAccessibleName(/已连接/);
    await page.getByRole("button", { name: "文件传输", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "文件传输" });
    const choosing = page.waitForEvent("filechooser");
    await dialog.getByRole("button", { name: "上传文件夹" }).click();
    await (await choosing).setFiles(folder);
    await expect(dialog.getByText(/待续传/)).toBeVisible();
    await dialog.getByRole("button", { name: "继续", exact: true }).click();
    await expect(dialog.getByText(/已上传/)).toBeVisible();
    const calls = await page.evaluate(() => (window as any).__transferCalls);
    expect(calls).toEqual(["manifest:示例目录/子目录/sample.bin", "chunk:0",
      "manifest:示例目录/子目录/sample.bin", "chunk:1048576", "published"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("screen 2 opens an interactive window in the same session", async ({ page }) => {
  await page.goto(preview + "&dual");
  await expect(page.getByRole("tab", { selected: true })).toHaveAccessibleName(/已连接/);
  await page.getByRole("button", { name: "会话设置", exact: true }).click();
  const opening = page.waitForEvent("popup");
  await page.getByRole("button", { name: "打开屏幕 2", exact: true }).click();
  const secondary = await opening;
  const screen = secondary.getByLabel("远程屏幕 2");
  await expect(screen).toBeVisible();
  await expect.poll(() => screen.evaluate((canvas: HTMLCanvasElement) => canvas.getContext("2d")!.getImageData(1918, 1, 1, 1).data[3])).toBe(255);
  await screen.click();
  await screen.press("a");
  const pointer = await page.evaluate(() => (window as any).__mouseRequests.at(-1));
  expect(Number(pointer[0])).toBeGreaterThanOrEqual(1920);
  expect(Number(pointer[0])).toBeLessThan(3840);
  await expect.poll(() => page.evaluate(() => (window as any).__keyRequests.some((event: string[]) => event[0] === "97"))).toBeTruthy();
  await secondary.getByRole("button", { name: "关闭分窗" }).click();
  await expect(page.getByRole("tab", { selected: true })).toHaveAccessibleName(/已连接/);
});

test("frame rate limit persists after reconnect", async ({ page }) => {
  await page.goto(preview);
  await expect(page.getByRole("tab", { selected: true })).toHaveAccessibleName(/已连接/);
  const settings = page.getByRole("button", { name: "会话设置", exact: true });
  await settings.click();
  const frameRate = page.getByRole("combobox", { name: "帧率上限", exact: true });
  await frameRate.click();
  await page.getByRole("option", { name: "30 帧/秒", exact: true }).click();
  await page.getByRole("button", { name: "重新连接并应用", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__createdSessions.length)).toBe(2);
  await expect(page.getByRole("tab", { selected: true })).toHaveAccessibleName(/已连接/);
  await expect(settings).toHaveAttribute("aria-expanded", "false");
  await settings.click();
  await expect(frameRate).toHaveText("30 帧/秒");
});
