import { expect, test, type Page } from "@playwright/test";

// Chrome installs a site as an app (on Android, a WebAPK) only when its manifest, icons and origin pass these checks.
test("the app can be installed: manifest, icons, theme colour and no installability errors", async ({ page, request }) => {
  await page.goto("/stories");
  const href = await page.locator('link[rel="manifest"]').getAttribute("href");
  expect(href).toBe("/manifest.webmanifest");
  const manifest = await (await request.get(href!)).json() as { name: string; display: string; start_url: string; icons: Array<{ src: string; type: string }> };
  expect(manifest).toMatchObject({ name: "Text Studio", display: "standalone", start_url: "/stories" });
  for (const icon of manifest.icons) {
    const response = await request.get(icon.src);
    expect(response.status(), icon.src).toBe(200);
    expect(response.headers()["content-type"], icon.src).toBe(icon.type);
  }
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#191b31");
  await expect(page.locator('link[rel="icon"][href^="/icon.svg"]')).toHaveCount(1);
  const cdp = await page.context().newCDPSession(page);
  const { installabilityErrors } = await cdp.send("Page.getInstallabilityErrors");
  // Playwright's browser contexts are off the record, which Chrome reports on its own; everything else must pass.
  expect(installabilityErrors.filter((error) => error.errorId !== "in-incognito")).toEqual([]);
});

async function createStory(page: Page) {
  await page.goto("/stories");
  await page.locator(".dashboard-primary-action").first().click();
  await page.getByRole("button", { name: /Storyteller/ }).click();
  await page.waitForURL(/\/stories\/[0-9a-f-]{36}$/);
  await expect(page.locator(".ProseMirror")).toBeVisible();
  return page.url();
}

// The service worker's one job: a page of its own instead of the browser's error page when the server can't be reached.
test.describe("with the service worker", () => {
  test.use({ serviceWorkers: "allow" });
  test("when the server can't be reached, pages show the app's offline screen, and Try again comes back", async ({ page, context }) => {
    await page.goto("/stories");
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker?.controller))).toBe(true);
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByRole("heading", { name: "Can't reach Text Studio" })).toBeVisible();
    await context.setOffline(false);
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.locator(".dashboard-primary-action").first()).toBeVisible();
  });
});

test("text shared from another app starts a new story once the reader picks a mode", async ({ page }) => {
  await page.goto(`/share?title=${encodeURIComponent("Harbour note")}&text=${encodeURIComponent("The tide came in at dusk.")}&url=${encodeURIComponent("https://example.test/tide")}`);
  await expect(page.getByRole("heading", { name: "Start a story with this?" })).toBeVisible();
  await page.getByRole("button", { name: "New Storyteller story" }).click();
  await page.waitForURL(/\/stories\/[0-9a-f-]{36}$/);
  await expect(page.locator(".ProseMirror")).toContainText("The tide came in at dusk.");
  await expect(page.locator(".ProseMirror")).toContainText("https://example.test/tide");
  await expect(page.getByLabel("Story title")).toHaveValue("Harbour note");
});

test("the New story shortcut opens the story-mode picker", async ({ page }) => {
  await page.goto("/stories?new=1");
  await expect(page.getByRole("dialog", { name: "Choose a writing mode" })).toBeVisible();
  await expect(page).toHaveURL(/\/stories$/);
});

test("the Continue last story shortcut opens the story edited most recently", async ({ page }) => {
  const url = await createStory(page);
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/document") && response.request().method() === "PUT" && response.status() === 200),
    (async () => { await page.locator(".ProseMirror").click(); await page.keyboard.type("Most recent."); })(),
  ]);
  await page.goto("/stories/last");
  await expect(page).toHaveURL(url);
});
