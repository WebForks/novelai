import { expect, test, type Browser, type Page } from "@playwright/test";

// The same story open on two devices (two browser contexts), a phone losing its connection (aborted requests), and the app being
// closed before a save got through. Saving must stay visible, and neither device's text may silently replace the other's.

function trackErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

async function createStory(page: Page) {
  await page.goto("/stories");
  await page.locator(".dashboard-primary-action").first().click();
  await page.getByRole("button", { name: /Storyteller/ }).click();
  await page.waitForURL(/\/stories\/[0-9a-f-]{36}$/);
  await expect(page.locator(".ProseMirror")).toBeVisible();
  return page.url();
}

async function openOn(browser: Browser, baseURL: string | undefined, url: string) {
  const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
  const page = await context.newPage();
  await page.goto(url);
  await expect(page.locator(".ProseMirror")).toBeVisible();
  return page;
}

const documentSaved = (page: Page) => page.waitForResponse((response) => response.url().endsWith("/document") && response.request().method() === "PUT" && response.status() === 200);
const blockSaves = (page: Page) => page.route("**/api/stories/*/document", (route) => route.abort("internetdisconnected"));
const unblockSaves = (page: Page) => page.unroute("**/api/stories/*/document");
// What a phone does when the app comes back to the screen, or its connection returns.
const comeBack = (page: Page) => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
const reconnect = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event("online")));

// The unsaved text this device keeps for a story, as the app stores it in IndexedDB.
const storedDraft = (page: Page, storyId: string) => page.evaluate((id) => new Promise<string | null>((resolve) => {
  const open = indexedDB.open("text-studio");
  open.onerror = () => resolve(null);
  open.onsuccess = () => {
    const database = open.result;
    if (!database.objectStoreNames.contains("drafts")) { resolve(null); return; }
    const read = database.transaction("drafts").objectStore("drafts").get(id);
    read.onsuccess = () => resolve(read.result ? JSON.stringify(read.result.document) : null);
    read.onerror = () => resolve(null);
  };
}), storyId);

async function write(page: Page, text: string) {
  await page.locator(".ProseMirror").click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(text);
}

test("saving is visible, a save that couldn't get through is retried, and the text is kept", async ({ page }) => {
  const errors = trackErrors(page);
  await createStory(page);
  await blockSaves(page);
  await write(page, "Typed while the connection was down.");
  // The container has no network, so the browser knows it is offline; on a phone with a dead connection it says "Not saved — retrying".
  await expect(page.locator(".sync-banner")).toContainText(/Not saved — retrying|Offline — will save when connected/);
  await expect(page.locator(".save-status")).toHaveText("Not saved");
  await unblockSaves(page);
  await Promise.all([documentSaved(page), reconnect(page)]);
  await expect(page.locator(".save-status")).toHaveText("Saved");
  await expect(page.locator(".sync-banner")).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".ProseMirror")).toContainText("Typed while the connection was down.");
  expect(errors).toEqual([]);
});

test("an idle device shows text written on another device when it comes back", async ({ page, browser, baseURL }) => {
  const url = await createStory(page);
  const phone = await openOn(browser, baseURL, url);
  await Promise.all([documentSaved(page), write(page, "Written on the desktop.")]);
  await comeBack(phone);
  await expect(phone.locator(".ProseMirror")).toContainText("Written on the desktop.");
  await phone.context().close();
});

test("when both devices changed the story, Keep mine saves this device's text and the other stays one Undo back", async ({ page, browser, baseURL }) => {
  const url = await createStory(page);
  const phone = await openOn(browser, baseURL, url);
  await Promise.all([documentSaved(page), write(page, "Desktop line.")]);
  await blockSaves(phone);
  await write(phone, "Phone line.");
  await expect(phone.locator(".sync-banner")).toContainText(/Not saved|Offline/);
  await unblockSaves(phone);
  await reconnect(phone);
  await expect(phone.locator(".sync-banner")).toContainText("changed on another device");
  await expect(phone.locator(".ProseMirror")).toContainText("Phone line.");
  await Promise.all([documentSaved(phone), phone.getByRole("button", { name: "Keep mine" }).click()]);
  await expect(phone.locator(".sync-banner")).toHaveCount(0);
  await expect(phone.locator(".save-status")).toHaveText("Saved");
  await comeBack(page);
  await expect(page.locator(".ProseMirror")).toContainText("Phone line.");
  await page.getByRole("button", { name: "Undo branch" }).click();
  await expect(page.locator(".ProseMirror")).toContainText("Desktop line.");
  await phone.context().close();
});

test("Load latest replaces this device's unsaved text with the other device's", async ({ page, browser, baseURL }) => {
  const url = await createStory(page);
  const phone = await openOn(browser, baseURL, url);
  await Promise.all([documentSaved(page), write(page, "Desktop wins.")]);
  await blockSaves(phone);
  await write(phone, "Phone loses.");
  await expect(phone.locator(".sync-banner")).toContainText(/Not saved|Offline/);
  await unblockSaves(phone);
  await reconnect(phone);
  await phone.getByRole("button", { name: "Load latest" }).click();
  await expect(phone.locator(".ProseMirror")).toContainText("Desktop wins.");
  await expect(phone.locator(".ProseMirror")).not.toContainText("Phone loses.");
  await expect(phone.locator(".sync-banner")).toHaveCount(0);
  await phone.context().close();
});

// Opening the lorebook used to hand an out-of-date device the story's newest revision without its text, so that device's next save
// replaced the other device's writing without a word.
test("opening the lorebook on an out-of-date device never lets its next save replace newer text", async ({ page, browser, baseURL, request }) => {
  const url = await createStory(page), storyId = url.split("/").pop()!;
  const phone = await openOn(browser, baseURL, url);
  await Promise.all([documentSaved(page), write(page, "Newer desktop text.")]);
  await phone.getByRole("button", { name: "Lorebook", exact: true }).first().click();
  await expect(phone.getByRole("dialog")).toBeVisible();
  await phone.keyboard.press("Escape");
  await write(phone, " Phone addition.");
  // Either the phone catches up first and adds its line after the desktop's, or it asks the reader; the desktop's text survives both ways.
  await expect(phone.locator(".sync-banner, .save-status:text('Saved')").first()).toBeVisible();
  await expect.poll(async () => JSON.stringify((await (await request.get(`/api/stories/${storyId}`)).json()).document)).toContain("Newer desktop text.");
  await phone.context().close();
});

test("favouriting the open story doesn't stop the editor from saving", async ({ page }) => {
  await createStory(page);
  await Promise.all([documentSaved(page), write(page, "Before the favourite.")]);
  await page.locator(".mb-story.current .mb-story-favorite").click();
  await expect(page.locator(".mb-story.current .mb-story-favorite")).toHaveAttribute("aria-pressed", "true");
  await Promise.all([documentSaved(page), write(page, " After it.")]);
  await expect(page.locator(".save-status")).toHaveText("Saved");
  await expect(page.locator(".sync-banner")).toHaveCount(0);
});

test("text typed just before leaving the story through a link is saved", async ({ page }) => {
  const url = await createStory(page);
  await write(page, "Last words before leaving.");
  await page.getByRole("link", { name: "Text Studio dashboard" }).click();
  await page.waitForURL(/\/stories$/);
  await page.goto(url);
  await expect(page.locator(".ProseMirror")).toContainText("Last words before leaving.");
});

test("typing without pauses still saves within a few seconds", async ({ page }) => {
  await createStory(page);
  const saves: number[] = [];
  page.on("request", (request) => { if (request.url().endsWith("/document") && request.method() === "PUT") saves.push(Date.now()); });
  await page.locator(".ProseMirror").click();
  await page.keyboard.type("x".repeat(70), { delay: 100 });
  const stopped = Date.now();
  expect(saves.some((time) => time < stopped - 300)).toBe(true);
});

test("text the app couldn't save before it was closed is offered back, and Restore saves it", async ({ page, context }) => {
  const url = await createStory(page), storyId = url.split("/").pop()!;
  await blockSaves(page);
  await write(page, "Kept on this device.");
  await expect.poll(() => storedDraft(page, storyId)).toContain("Kept on this device.");
  await page.close();

  const reopened = await context.newPage();
  await reopened.goto(url);
  await expect(reopened.locator(".sync-banner")).toContainText("Unsaved text from this device");
  await Promise.all([documentSaved(reopened), reopened.getByRole("button", { name: "Restore" }).click()]);
  await expect(reopened.locator(".ProseMirror")).toContainText("Kept on this device.");
  await reopened.reload();
  await expect(reopened.locator(".ProseMirror")).toContainText("Kept on this device.");
  await expect(reopened.locator(".sync-banner")).toHaveCount(0);
});

test("Discard drops text this device kept", async ({ page, context }) => {
  const url = await createStory(page), storyId = url.split("/").pop()!;
  await blockSaves(page);
  await write(page, "Not wanted after all.");
  await expect.poll(() => storedDraft(page, storyId)).toContain("Not wanted after all.");
  await page.close();
  const reopened = await context.newPage();
  await reopened.goto(url);
  await reopened.getByRole("button", { name: "Discard" }).click();
  await expect(reopened.locator(".sync-banner")).toHaveCount(0);
  await reopened.reload();
  await expect(reopened.locator(".ProseMirror")).toBeVisible();
  await expect(reopened.locator(".sync-banner")).toHaveCount(0);
  await expect(reopened.locator(".ProseMirror")).not.toContainText("Not wanted after all.");
});
