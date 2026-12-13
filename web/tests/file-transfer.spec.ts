import { expect, test } from "@playwright/test";

test.use({ channel: "chrome" });
const preview = "http://127.0.0.1:18081/app/remote-desktop/tests/session-ui-preview.html?workspace&rdp";

test("opt in and transfer files by selecting, dragging and saving", async ({ page }) => {
  await page.goto(preview);
  await expect(page.getByRole("tab", { selected: true })).toHaveAccessibleName(/已连接/);
  const toolbar = page.getByRole("button", { name: "文件传输", exact: true });
  await toolbar.click();
  await page.getByRole("button", { name: "开启并重连" }).click();
  await expect(page.getByRole("tab", { selected: true })).toHaveAccessibleName(/已连接/);
  await toolbar.click();
  const panel = page.getByRole("dialog", { name: "文件传输" });
  const fileChooser = page.waitForEvent("filechooser");
  await panel.getByRole("button", { name: "上传文件" }).click();
  await (await fileChooser).setFiles({ name: "中文.txt", mimeType: "text/plain", buffer: Buffer.alloc(13000, "a") });
  await expect(panel.getByRole("progressbar")).toBeVisible();
  await expect(panel.getByText(/已上传/)).toBeVisible();

  await panel.press("Escape");
  const dataTransfer = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(["dragged"], "drag.txt"));
    return data;
  });
  await page.getByLabel("远程桌面画布").dispatchEvent("drop", { dataTransfer });
  await expect(panel.getByText(/已上传/)).toHaveCount(2);
  await expect.poll(() => page.evaluate(() => (window as any).__uploadedFiles.map((file: any) => [file.name, file.data.length])))
    .toEqual([["中文.txt", 13000], ["drag.txt", 7]]);

  await page.evaluate(() => (window as any).__offerDownload("remote.txt", "remote bytes"));
  const ready = panel.getByRole("button", { name: "下载 remote.txt" });
  await expect(ready).toBeVisible();
  const download = page.waitForEvent("download");
  await ready.click();
  expect((await download).suggestedFilename()).toBe("remote.txt");
  const chunks: Buffer[] = [];
  for await (const bytes of await (await download).createReadStream()) chunks.push(bytes);
  expect(Buffer.concat(chunks).toString()).toBe("remote bytes");
});

test("an interrupted or incomplete download cannot be saved", async ({ page }) => {
  await page.goto(preview + "&transfer-enabled");
  await expect(page.getByRole("tab", { selected: true })).toHaveAccessibleName(/已连接/);
  await page.getByRole("button", { name: "文件传输", exact: true }).click();
  await page.evaluate(() => (window as any).__offerDownload("incomplete.txt", "abc", 5));
  await expect(page.getByText("文件接收不完整，请重新发送")).toBeVisible();
  await expect(page.getByRole("button", { name: "下载 incomplete.txt" })).toHaveCount(0);
});
