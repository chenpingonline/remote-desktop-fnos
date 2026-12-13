import { expect, test } from "@playwright/test";

const preview = (process.env.RD_PREVIEW_ORIGIN || "http://127.0.0.1:18081") +
  "/app/remote-desktop/tests/session-ui-preview.html?workspace&rdp&files&resumable";

test.beforeEach(async ({ page }) => {
  await page.goto(preview);
  await expect(page.getByRole("tab", { selected: true })).toHaveAccessibleName(/已连接/);
  await page.getByRole("button", { name: "剪贴板", exact: true }).click();
  await page.getByRole("button", { name: "文件中转站" }).click();
  await page.getByRole("button", { name: "中转站设置" }).click();
});

test("validate station limits and apply saved preferences to new uploads", async ({ page }) => {
  const save = page.getByRole("button", { name: "保存设置" });
  await page.getByLabel("总容量").fill("2");
  await save.click();
  await expect(page.getByRole("alert")).toHaveText("总容量不能小于单文件上限");
  await page.getByLabel("单文件上限").fill("1");
  await page.getByLabel("文件数量").fill("3");
  await page.getByLabel("保留时间").fill("721");
  await save.click();
  await expect(page.getByRole("alert")).toContainText("1–720");
  await page.getByLabel("保留时间").fill("72");
  await save.click();
  const summary = page.locator(".station summary");
  await expect(summary).toHaveText("单文件最大 1 MiB");
  await summary.click();
  await expect(page.locator(".station details")).toContainText("最多 3 个文件，合计 2 MiB。保留 72 小时");
  const file = { name: "sample.bin", mimeType: "application/octet-stream" };
  const picker = page.getByLabel("选择中转文件");
  await picker.setInputFiles({ ...file, buffer: Buffer.alloc(1048577) });
  await expect(page.getByRole("alert")).toContainText("单个文件不能超过 1 MiB");
  await picker.setInputFiles({ ...file, buffer: Buffer.alloc(1048576) });
  await expect(page.locator(".station-file")).toContainText(file.name);
  expect(await page.evaluate(() => (window as any).__fileTrace)).toEqual(["station:sample.bin"]);
  await page.getByRole("button", { name: "中转站设置" }).click();
  await page.getByRole("button", { name: "恢复默认" }).click();
  await expect(page.getByLabel("单文件上限")).toHaveValue("2048");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(summary).toHaveText("单文件最大 1 MiB");
  await page.getByRole("button", { name: "中转站设置" }).click();
  await expect(page.getByLabel("保留时间")).toHaveValue("72");
  await page.getByRole("button", { name: "恢复默认" }).click();
  await save.click();
  await expect(summary).toHaveText("单文件最大 2G");
});

test("station settings fit narrow screens and Escape discards the draft", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const form = page.getByRole("form", { name: "中转站设置" });
  await expect(form).toBeVisible();
  expect(await form.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth)).toBe(true);
  await page.getByLabel("单文件上限").fill("128");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "中转站设置" })).toBeFocused();
  await expect(page.locator(".station summary")).toHaveText("单文件最大 2G");
});
