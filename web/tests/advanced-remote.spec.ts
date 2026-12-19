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
    await page.goto(preview + "&files&interrupt-upload");
    await expect(page.getByRole("tablist", { name: "桌面会话" }).getByRole("tab", { selected: true })).toHaveAccessibleName(/已连接/);
    await page.getByRole("button", { name: "文件传输", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "文件传输" });
    const choosing = page.waitForEvent("filechooser");
    await dialog.getByRole("button", { name: "上传文件夹" }).click();
    await (await choosing).setFiles(folder);
    await expect(dialog.getByText(/待续传/)).toBeVisible();
    const retry = page.waitForEvent("filechooser");
    await dialog.getByRole("button", { name: "继续", exact: true }).click();
    await (await retry).setFiles(folder);
    await expect(dialog.locator(".station-file strong")).toHaveText("示例目录");
    expect(await page.evaluate(() => (window as any).__transferCalls)).toEqual(["chunk:0", "chunk:1048576"]);
    expect(await page.evaluate(() => (window as any).__fileTrace))
      .toEqual(["station:示例目录,示例目录/子目录,示例目录/子目录/sample.bin"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("screen 2 opens an interactive window in the same session", async ({ page }) => {
  await page.goto(preview + "&dual");
  await expect(page.getByRole("tablist", { name: "桌面会话" }).getByRole("tab", { selected: true })).toHaveAccessibleName(/已连接/);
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
  await expect(page.getByRole("tablist", { name: "桌面会话" }).getByRole("tab", { selected: true })).toHaveAccessibleName(/已连接/);
});

for (const protocol of ["rdp", "vnc"]) {
  test(`${protocol} frame rate limits persist on reconnect and can return to automatic`, async ({ page }) => {
    await page.goto(protocol === "rdp" ? preview : preview.replace("&rdp", ""));
    const settings = page.getByRole("button", { name: "会话设置", exact: true });
    const frameRate = page.getByRole("combobox", { name: "帧率上限", exact: true });
    const open = async () => {
      await expect(page.getByRole("tablist", { name: "桌面会话" }).getByRole("tab", { selected: true })).toHaveAccessibleName(/已连接/);
      await expect(settings).toHaveAttribute("aria-expanded", "false");
      await settings.click();
      await page.getByRole("tab", { name: "画质", exact: true }).click();
    };
    await open();
    await expect(frameRate).toHaveText("自动");
    const sessions = () => page.evaluate(() => (window as any).__createdSessions.length);
    for (const label of ["30 帧/秒", "120 帧/秒", "不限制", "自动"]) {
      const before = await sessions();
      await frameRate.click();
      await page.getByRole("option", { name: label, exact: true }).click();
      expect(await sessions()).toBe(before);
      await page.getByRole("button", { name: "重新连接并应用", exact: true }).click();
      await expect.poll(sessions).toBe(before + 1);
      await open();
      await expect(frameRate).toHaveText(label);
    }
  });
}

test("single-screen RDP presets stage the entire profile until reconnect and return to automatic", async ({ page }) => {
  await page.goto(preview + "&ignore-resize");
  const open = async () => {
    await page.getByRole("button", { name: "会话设置", exact: true }).click();
    await page.getByRole("tab", { name: "画质", exact: true }).click();
  };
  const sessions = () => page.evaluate(() => (window as any).__createdSessions);
  const apply = page.getByRole("button", { name: "重新连接并应用" });
  await open();
  const presets = page.getByRole("combobox", { name: "画质预设" });
  await expect(presets).toHaveText("自动 · 推荐");
  for (const name of ["分辨率", "画质模式", "帧率上限", "色彩质量", "画面传输方式"]) {
    await expect(page.getByRole("combobox", { name, exact: true })).toBeVisible();
  }
  await presets.click();
  await expect(page.getByRole("listbox", { name: "画质预设" }).getByRole("option")).toHaveCount(6);
  await presets.press("Escape");
  const initial = (await sessions())[0].display;
  for (const [name, width, height, fps] of [
    ["流畅", 1280, 720, 30], ["高清", 1920, 1080, 30],
    ["超清", 2560, 1440, 60], ["极清", 3840, 2160, 60], ["自动", initial.width, initial.height, 0],
  ] as const) {
    await presets.click();
    const option = page.getByRole("option", { name: new RegExp(name) });
    const count = (await sessions()).length;
    await option.click();
    await expect(presets).toContainText(name);
    await expect(apply).toBeVisible();
    expect((await sessions()).length).toBe(count);
    await apply.click();
    await expect.poll(async () => (await sessions()).length).toBe(count + 1);
    expect((await sessions()).at(-1).display).toMatchObject({ width, height });
    await open();
    await expect(presets).toContainText(name);
    await expect(apply).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: "帧率上限" })).toHaveText(fps ? fps + " 帧/秒" : "自动");
  }
  expect(await page.evaluate(() => (window as any).__displayRequests)).toEqual([]);
});

test("switching back to auto discards unapplied custom values", async ({ page }) => {
  await page.goto(preview + "&quality-preview");
  const presets = page.getByRole("combobox", { name: "画质预设" });
  for (const [name, option] of [["分辨率", "1920 × 1080"], ["画质模式", "清晰优先"], ["帧率上限", "15 帧/秒"]]) {
    await page.getByRole("combobox", { name, exact: true }).click();
    await page.getByRole("option", { name: option, exact: true }).click();
  }
  const apply = page.getByRole("button", { name: "重新连接并应用" });
  await expect(apply).toBeVisible();
  await expect(presets).toHaveText("自定义");
  await presets.click();
  await page.getByRole("option", { name: "自动 · 推荐" }).click();
  await expect(apply).toHaveCount(0);
  await page.reload();
  await expect(presets).toHaveText("自动 · 推荐");
  expect(await page.evaluate(() => (window as any).__createdSessions[0].display.width)).toBe(1280);
});
