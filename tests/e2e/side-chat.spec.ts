import { expect, test, type Page } from "@playwright/test";

const DEMO_ANSWER = "The demo model can't read your story.";

async function createStory(page: Page, text: string) {
  await page.goto("/stories");
  await page.locator(".dashboard-primary-action").first().click();
  await page.getByRole("button", { name: /Storyteller/ }).click();
  await page.waitForURL(/\/stories\/[0-9a-f-]{36}$/);
  await page.locator(".ProseMirror").click();
  await page.keyboard.type(text);
}

test("asks about the story in the side chat, keeps the chat, and clears it", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await createStory(page, "Mara opens the blue door. The keeper waits inside.");

  await page.getByRole("button", { name: "Ask about the story" }).click();
  const chat = page.getByRole("complementary", { name: "Side chat" });
  await expect(chat).toBeVisible();
  // Below 1600 pixels the chat takes the inspector's place, so the story keeps its room.
  await expect(page.locator("aside.inspector")).toHaveCount(0);
  await expect(chat.getByRole("textbox", { name: "Question about the story" })).toBeFocused();

  await chat.getByRole("textbox", { name: "Question about the story" }).fill("Who waits inside?");
  await chat.getByRole("textbox", { name: "Question about the story" }).press("Enter");
  await expect(chat.locator(".side-chat-question")).toHaveText("Who waits inside?");
  await expect(chat.locator(".side-chat-answer")).toContainText(DEMO_ANSWER);
  await expect(chat.getByRole("button", { name: "Ask" })).toBeVisible();
  await page.screenshot({ path: "test-results/side-chat-desktop.png" });

  // Asking saved the story text first, and the chat is kept on the server.
  await page.reload();
  await expect(page.locator(".ProseMirror")).toContainText("The keeper waits inside.");
  await page.keyboard.press("Alt+a");
  await expect(chat.locator(".side-chat-question")).toHaveText("Who waits inside?");
  await expect(chat.locator(".side-chat-answer")).toContainText(DEMO_ANSWER);

  // A selected passage is quoted in the question box.
  await page.locator(".ProseMirror").dblclick();
  await page.keyboard.press("ControlOrMeta+a");
  await page.locator(".ProseMirror").click({ button: "right" });
  await page.getByRole("button", { name: "Ask in side chat" }).click();
  await expect(chat.getByRole("textbox", { name: "Question about the story" })).toHaveValue("> Mara opens the blue door. The keeper waits inside.\n\n");

  await chat.getByRole("button", { name: "Clear chat" }).click();
  await page.getByRole("button", { name: "Clear chat" }).last().click();
  await expect(chat.locator(".side-chat-question")).toHaveCount(0);
  await expect(chat.locator(".side-chat-empty")).toContainText("Ask anything about this story");
  await chat.getByRole("button", { name: "Close side chat" }).click();
  await expect(chat).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("the side chat covers the story on a phone and closes with Escape", async ({ page }) => {
  // The story list's dashboard isn't laid out for a phone, so the story is made at desktop size first.
  await createStory(page, "Mara opens the blue door.");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "More tools" }).click();
  await page.locator(".mobile-tools-menu").getByRole("button", { name: "Ask about the story" }).click();
  const chat = page.getByRole("complementary", { name: "Side chat" });
  await expect(chat).toBeVisible();
  expect(await chat.evaluate((element) => element.getBoundingClientRect().width)).toBe(390);
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.overlays)).toBe("1");
  await chat.getByRole("textbox", { name: "Question about the story" }).fill("What colour is the door?");
  await chat.getByRole("button", { name: "Ask" }).click();
  await expect(chat.locator(".side-chat-answer")).toContainText(DEMO_ANSWER);
  await page.screenshot({ path: "test-results/side-chat-phone.png" });
  await chat.getByRole("textbox", { name: "Question about the story" }).press("Escape");
  await expect(chat).toHaveCount(0);
});
