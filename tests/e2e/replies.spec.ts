import { expect, test, type Page } from "@playwright/test";

// A phone that sleeps or switches apps mid-reply loses the reply's stream. The server goes on writing and saving the reply, and the
// page reattaches to it; a reply the server no longer knows keeps what had arrived as the reader's own text.
const DEMO_OUTPUT = "The door opened, and the room fell silent.";
const PROMPT = "The lighthouse keeper had not spoken in years.";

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
  return page.url().split("/").pop()!;
}

const occurrences = (text: string, part: string) => text.split(part).length - 1;

test("a reply whose connection was cut off is recovered from the server, and shown once", async ({ page, request }) => {
  const errors = trackErrors(page);
  const storyId = await createStory(page);
  await page.locator(".ProseMirror").click();
  await page.keyboard.type(PROMPT);
  // The server writes and saves the whole reply, but the page only gets its first events, as if the phone lost the connection there.
  await page.route("**/api/stories/*/generate", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const response = await route.fetch();
    const events = (await response.text()).split("\n\n").filter((part) => part.startsWith("data:"));
    await route.fulfill({ status: 200, contentType: "text/event-stream", body: `${events.slice(0, 2).join("\n\n")}\n\n` });
  });
  await page.getByRole("button", { name: "Generate", exact: true }).click();
  await expect(page.locator(".ProseMirror")).toContainText(DEMO_OUTPUT);
  await expect(page.getByRole("button", { name: "Generate", exact: true })).toBeVisible();
  expect(occurrences(await page.locator(".ProseMirror").innerText(), DEMO_OUTPUT)).toBe(1);
  await expect(page.locator(".generation-error")).toHaveCount(0);
  const story = await (await request.get(`/api/stories/${storyId}`)).json() as { document: unknown; nodes: Array<{ kind: string }> };
  expect(story.nodes.filter((node) => node.kind === "generation")).toHaveLength(1);
  expect(occurrences(JSON.stringify(story.document), DEMO_OUTPUT)).toBe(1);
  expect(errors).toEqual([]);
});

test("when the server no longer knows a cut-off reply, what arrived is kept and saved as the reader's text", async ({ page, request }) => {
  const errors = trackErrors(page);
  const storyId = await createStory(page);
  await page.locator(".ProseMirror").click();
  await page.keyboard.type(PROMPT);
  // A reply the server never saw (as after a restart): the page reconnects, is told the reply is gone, and keeps what it had.
  const stream = (...events: object[]) => events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
  const meta = { type: "meta", requestId: crypto.randomUUID(), nodeId: crypto.randomUUID(), responseSettings: { streamResponses: true, streamDelayMs: 0 } };
  await page.route("**/api/stories/*/generate", (route) => route.request().method() === "POST" ? route.fulfill({ status: 200, contentType: "text/event-stream", body: stream(meta, { type: "delta", text: " Gulls cried." }) }) : route.continue());
  const saved = page.waitForResponse((response) => response.url().endsWith("/document") && response.request().method() === "PUT" && response.status() === 200 && (response.request().postData() ?? "").includes("Gulls cried."));
  await page.getByRole("button", { name: "Generate", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "partial draft retained" })).toBeVisible();
  await saved;
  await expect.poll(() => page.locator(".ProseMirror").innerText()).toBe(`${PROMPT} Gulls cried.`);
  const story = await (await request.get(`/api/stories/${storyId}`)).json() as { document: unknown };
  expect(JSON.stringify(story.document)).toContain("Gulls cried.");
  expect(errors).toEqual([]);
});
