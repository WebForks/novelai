import { expect, test, type Page } from "@playwright/test";

const DEMO_OUTPUT = "The door opened, and the room fell silent.";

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
}

test("write, generate, retry, undo/redo, and persist a story", async ({ page }) => {
  const errors = trackErrors(page);
  await createStory(page);
  await expect(page.locator(".editor-empty-tip")).toBeVisible();

  await page.locator(".ProseMirror").click();
  await page.keyboard.type("The lighthouse keeper had not spoken in years.");
  await expect(page.locator(".editor-empty-tip")).toBeHidden();
  await page.getByRole("button", { name: "Generate", exact: true }).click();
  await expect(page.locator(".ProseMirror")).toContainText(DEMO_OUTPUT);

  await page.getByRole("button", { name: "Retry generation" }).click();
  await expect(page.getByRole("button", { name: "Generation versions" })).toContainText("2");
  await expect(page.locator(".ProseMirror")).not.toContainText(DEMO_OUTPUT);
  const retried = await page.locator(".ProseMirror").innerText();

  await page.getByRole("button", { name: "Undo branch" }).click();
  await expect(page.locator(".ProseMirror")).toHaveText("The lighthouse keeper had not spoken in years.");
  await page.getByRole("button", { name: "Redo branch" }).click();
  await expect.poll(() => page.locator(".ProseMirror").innerText()).toBe(retried);

  await page.reload();
  await expect.poll(() => page.locator(".ProseMirror").innerText()).toBe(retried);
  expect(errors).toEqual([]);
});

test("the versions menu shows each retry's reply and switches between them, keeping later edits", async ({ page }) => {
  const errors = trackErrors(page);
  const RETRY_OUTPUT = "A second knock sounded beyond the glass.";
  await createStory(page);
  await page.locator(".ProseMirror").click();
  await page.keyboard.type("The lighthouse keeper had not spoken in years.");
  await page.getByRole("button", { name: "Generate", exact: true }).click();
  await expect(page.locator(".ProseMirror")).toContainText(DEMO_OUTPUT);
  await page.getByRole("button", { name: "Retry generation" }).click();
  await expect(page.locator(".ProseMirror")).toContainText(RETRY_OUTPUT);

  const versions = page.getByRole("button", { name: "Generation versions" });
  const alternatives = page.getByRole("dialog", { name: "Revisions" }).getByRole("region", { name: "Alternatives" }).getByRole("button");
  await versions.click();
  await expect(alternatives).toHaveCount(2);
  await expect(alternatives.nth(0)).toContainText(DEMO_OUTPUT);
  await expect(alternatives.nth(1)).toContainText(RETRY_OUTPUT);
  await expect(alternatives.nth(1)).toHaveAttribute("aria-current", "true");
  await alternatives.nth(0).click();
  await expect(page.locator(".ProseMirror")).toContainText(DEMO_OUTPUT);

  // An edit after the first reply comes back with it after a look at the other version.
  const saved = page.waitForResponse((response) => response.url().endsWith("/document") && response.request().method() === "PUT");
  await page.locator(".ProseMirror").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" He smiled.");
  await saved;
  await expect(versions).toContainText("2");
  await versions.click();
  await alternatives.nth(1).click();
  await expect(page.locator(".ProseMirror")).toContainText(RETRY_OUTPUT);
  await expect(page.locator(".ProseMirror")).not.toContainText("He smiled.");
  await versions.click();
  await alternatives.nth(0).click();
  await expect(page.locator(".ProseMirror")).toContainText(`${DEMO_OUTPUT} He smiled.`);

  await versions.click();
  // Every edit on the branch is listed too, folded away below the replies.
  const recent = page.getByRole("dialog", { name: "Revisions" }).getByRole("region", { name: "Recent revisions" }).getByRole("button");
  await expect(recent).toHaveCount(0);
  await page.getByText("Every edit on this branch").click();
  await expect(recent.first()).toHaveAttribute("aria-current", "true");
  await expect(recent.first()).toContainText("Edit");
  await expect(recent.last()).toContainText("Start");
  expect(errors).toEqual([]);
});

test("a reply deleted and sent again is listed as a version of the new one", async ({ page }) => {
  const errors = trackErrors(page);
  const PROMPT = "The lighthouse keeper had not spoken in years.";
  await createStory(page);
  await page.locator(".ProseMirror").click();
  await page.keyboard.type(PROMPT);
  await page.getByRole("button", { name: "Generate", exact: true }).click();
  await expect(page.locator(".ProseMirror")).toContainText(DEMO_OUTPUT);

  // Delete the reply, write a little more, and send again.
  await page.locator(".ProseMirror").click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type(`${PROMPT} He waited.`);
  await expect(page.locator(".ProseMirror")).not.toContainText(DEMO_OUTPUT);
  await page.getByRole("button", { name: "Generate", exact: true }).click();
  await expect(page.locator(".ProseMirror")).toContainText(`He waited. ${DEMO_OUTPUT}`);

  const versions = page.getByRole("button", { name: "Generation versions" });
  const alternatives = page.getByRole("dialog", { name: "Revisions" }).getByRole("region", { name: "Alternatives" }).getByRole("button");
  await expect(versions).toContainText("2");
  await versions.click();
  await expect(alternatives).toHaveCount(2);
  await expect(alternatives.nth(0)).toContainText(DEMO_OUTPUT);
  await expect(alternatives.nth(1)).toHaveAttribute("aria-current", "true");
  // The deleted reply opens as it was written, and the newer one where it was left.
  await alternatives.nth(0).click();
  await expect.poll(() => page.locator(".ProseMirror").innerText()).toBe(`${PROMPT} ${DEMO_OUTPUT}`);
  await versions.click();
  await expect(alternatives).toHaveCount(2);
  await expect(alternatives.nth(0)).toHaveAttribute("aria-current", "true");
  await alternatives.nth(1).click();
  await expect.poll(() => page.locator(".ProseMirror").innerText()).toBe(`${PROMPT} He waited. ${DEMO_OUTPUT}`);
  expect(errors).toEqual([]);
});

test("a retry streams in place of the reply it replaces, and an empty retry puts the reply back", async ({ page }) => {
  const errors = trackErrors(page);
  const PROMPT = "The lighthouse keeper had not spoken in years.";
  await createStory(page);
  await page.locator(".ProseMirror").click();
  await page.keyboard.type(PROMPT);
  await page.getByRole("button", { name: "Generate", exact: true }).click();
  await expect(page.locator(".ProseMirror")).toContainText(DEMO_OUTPUT);

  // The server sends the text before the reply first; these replies stop before finishing.
  const base = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: PROMPT }] }] };
  const stream = (...events: object[]) => events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
  const meta = { type: "meta", requestId: crypto.randomUUID(), nodeId: crypto.randomUUID(), responseSettings: { streamResponses: true, streamDelayMs: 0 }, baseDocument: base };
  let reply = stream(meta, { type: "error", code: "EMPTY_OUTPUT", message: "Provider returned no text" });
  await page.route("**/api/stories/*/generate", (route) => route.request().method() === "POST" ? route.fulfill({ contentType: "text/event-stream", body: reply }) : route.continue());

  await page.getByRole("button", { name: "Retry generation" }).click();
  const failure = page.getByRole("alert").filter({ hasText: "Provider returned no text" });
  await expect(failure).toBeVisible();
  await expect(page.locator(".ProseMirror")).toContainText(DEMO_OUTPUT);
  await failure.getByRole("button", { name: "Dismiss error" }).click();
  await expect(failure).toBeHidden();

  reply = stream(meta, { type: "delta", text: " Gulls cried." }, { type: "error", code: "GENERATION_FAILED", message: "Connection dropped" });
  await page.getByRole("button", { name: "Retry generation" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "partial draft retained" })).toBeVisible();
  await expect.poll(() => page.locator(".ProseMirror").innerText()).toBe(`${PROMPT} Gulls cried.`);
  expect(errors).toEqual([]);
});

// The demo model keeps this private note whenever the notes tool is on.
const DEMO_NOTE = "The keeper knows who is knocking.";
async function enableNotes(page: Page) {
  await page.getByRole("button", { name: "Advanced", exact: true }).click();
  const saved = page.waitForResponse((response) => response.request().method() === "PATCH" && /^\/api\/stories\/[0-9a-f-]{36}$/.test(new URL(response.url()).pathname));
  await page.getByRole("checkbox", { name: /^Private notes/ }).check();
  await saved;
}

test("a private note the AI adds shows a notification above Send until it is dismissed or times out", async ({ page }) => {
  const errors = trackErrors(page);
  await createStory(page);
  await enableNotes(page);
  await page.locator(".ProseMirror").click();
  await page.keyboard.type("The lighthouse keeper had not spoken in years.");
  await page.getByRole("button", { name: "Generate", exact: true }).click();
  const toast = page.locator(".note-toast");
  await expect(toast).toContainText("Private note added");
  await expect(toast).toContainText(DEMO_NOTE);
  await expect(page.locator(".ProseMirror")).toContainText(DEMO_OUTPUT);
  await expect(page.locator(".ProseMirror")).not.toContainText("keeper knows");
  const [toastBox, sendBox] = [await toast.boundingBox(), await page.getByRole("button", { name: "Generate", exact: true }).boundingBox()];
  expect(toastBox!.y + toastBox!.height).toBeLessThanOrEqual(sendBox!.y);
  expect(toastBox!.x + toastBox!.width).toBeGreaterThan(sendBox!.x);
  await toast.getByRole("button", { name: "Dismiss note" }).click();
  await expect(toast).toHaveCount(0);

  await page.getByRole("button", { name: "Retry generation" }).click();
  await expect(toast).toContainText(DEMO_NOTE);
  await expect(toast).toHaveCount(0, { timeout: 12_000 });
  expect(errors).toEqual([]);
});

test("a private note can be edited from the inspector, and the edit is kept", async ({ page }) => {
  const errors = trackErrors(page);
  const EDITED = "The keeper knows the knock is his brother's.";
  await createStory(page);
  await enableNotes(page);
  await page.locator(".ProseMirror").click();
  await page.keyboard.type("The lighthouse keeper had not spoken in years.");
  await page.getByRole("button", { name: "Generate", exact: true }).click();
  await expect(page.locator(".ProseMirror")).toContainText(DEMO_OUTPUT);
  const notes = page.locator(".tool-notes");
  await notes.locator("summary").click();
  await expect(notes.locator("li")).toHaveText([DEMO_NOTE]);

  // Escape drops an edit.
  await notes.getByRole("button", { name: "Edit note" }).click();
  await notes.getByRole("textbox", { name: "Note text" }).fill("Discarded.");
  await page.keyboard.press("Escape");
  await expect(notes.locator("li")).toHaveText([DEMO_NOTE]);

  await notes.getByRole("button", { name: "Edit note" }).click();
  const field = notes.getByRole("textbox", { name: "Note text" });
  await expect(field).toHaveValue(DEMO_NOTE);
  await field.fill(EDITED);
  await notes.getByRole("button", { name: "Save" }).click();
  await expect(notes.locator("li")).toHaveText([EDITED]);

  await page.reload();
  await page.getByRole("button", { name: "Advanced", exact: true }).click();
  await page.locator(".tool-notes summary").click();
  await expect(page.locator(".tool-notes li")).toHaveText([EDITED]);
  expect(errors).toEqual([]);
});

test("the reader can add a private note to the branch, and a retry keeps it", async ({ page }) => {
  const errors = trackErrors(page);
  const MINE = "The knocking is the keeper's brother.";
  await createStory(page);
  await enableNotes(page);
  await page.locator(".ProseMirror").click();
  await page.keyboard.type("The lighthouse keeper had not spoken in years.");
  await page.getByRole("button", { name: "Generate", exact: true }).click();
  await expect(page.locator(".ProseMirror")).toContainText(DEMO_OUTPUT);
  const notes = page.locator(".tool-notes");
  await notes.locator("summary").click();
  await expect(notes.locator("li")).toHaveText([DEMO_NOTE]);

  // Escape drops a new note.
  await notes.getByRole("button", { name: "Add note" }).click();
  await notes.getByRole("textbox", { name: "New note" }).fill("Discarded.");
  await page.keyboard.press("Escape");
  await expect(notes.getByRole("textbox", { name: "New note" })).toHaveCount(0);

  await notes.getByRole("button", { name: "Add note" }).click();
  await notes.getByRole("textbox", { name: "New note" }).fill(MINE);
  await notes.getByRole("button", { name: "Add", exact: true }).click();
  await expect(notes.locator("li")).toHaveText([MINE, DEMO_NOTE]);

  // A note added beside a reply is kept on the version before it, so a retry still has it.
  await page.getByRole("button", { name: "Retry generation" }).click();
  await expect(page.locator(".ProseMirror")).toContainText("A second knock sounded beyond the glass.");
  await expect(notes.locator("li")).toHaveText([MINE, DEMO_NOTE]);
  await page.reload();
  await page.getByRole("button", { name: "Advanced", exact: true }).click();
  await page.locator(".tool-notes summary").click();
  await expect(page.locator(".tool-notes li")).toHaveText([MINE, DEMO_NOTE]);
  expect(errors).toEqual([]);
});

test("compacting history keeps the story and every version", async ({ page }) => {
  const errors = trackErrors(page);
  await createStory(page);
  await page.locator(".ProseMirror").click();
  await page.keyboard.type("The lighthouse keeper had not spoken in years.");
  await page.getByRole("button", { name: "Generate", exact: true }).click();
  await expect(page.locator(".ProseMirror")).toContainText(DEMO_OUTPUT);
  await page.getByRole("button", { name: "Retry generation" }).click();
  await expect(page.locator(".ProseMirror")).toContainText("A second knock sounded beyond the glass.");
  const text = await page.locator(".ProseMirror").innerText();

  await page.getByRole("button", { name: "View Story Stats" }).click();
  const stats = page.getByRole("dialog", { name: "Story Statistics" });
  await stats.getByRole("button", { name: "Compact History" }).click();
  await page.getByRole("dialog", { name: "Compact History" }).getByRole("button", { name: "Compact History" }).click();
  await expect(stats.getByRole("status").filter({ hasText: "Stored history went from" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(stats).toBeHidden();

  await expect.poll(() => page.locator(".ProseMirror").innerText()).toBe(text);
  await page.getByRole("button", { name: "Generation versions" }).click();
  const alternatives = page.getByRole("dialog", { name: "Revisions" }).getByRole("region", { name: "Alternatives" }).getByRole("button");
  await expect(alternatives.nth(0)).toContainText(DEMO_OUTPUT);
  await alternatives.nth(0).click();
  await expect(page.locator(".ProseMirror")).toContainText(DEMO_OUTPUT);
  await page.reload();
  await expect(page.locator(".ProseMirror")).toContainText(DEMO_OUTPUT);
  expect(errors).toEqual([]);
});

test("the view follows a streaming reply to the end of the story", async ({ page }) => {
  await createStory(page);
  await page.locator(".ProseMirror").click();
  for (let line = 0; line < 60; line++) await page.keyboard.insertText(`Line ${line} of a long opening.\n`);
  const scroller = page.locator(".editor-scroll");
  await expect.poll(() => scroller.evaluate((element) => element.scrollHeight > element.clientHeight * 2)).toBe(true);
  await scroller.evaluate((element) => { element.scrollTop = 0; });
  await page.getByRole("button", { name: "Generate", exact: true }).click();
  await expect(page.locator(".ProseMirror")).toContainText(DEMO_OUTPUT);
  await expect.poll(() => scroller.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight)).toBeLessThan(48);
});

test("the sidebars reopen the way they were left", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await createStory(page);
  await page.getByRole("button", { name: "Close library" }).click();
  await expect(page.getByRole("button", { name: "Open library" })).toBeVisible();
  await page.reload();
  await expect(page.locator(".ProseMirror")).toBeVisible();
  await expect(page.getByRole("button", { name: "Open library" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Close inspector" })).toBeVisible();
});

test("dialogs open with a solid surface and close again", async ({ page }) => {
  const errors = trackErrors(page);
  await createStory(page);
  const dialogs: Array<[string, () => Promise<void>]> = [
    ["Tokenizer", () => page.keyboard.press("Alt+t")],
    ["Context Viewer", () => page.keyboard.press("Alt+k")],
    ["Token Probabilities", () => page.keyboard.press("Control+Alt+t")],
    ["Story Statistics", () => page.getByRole("button", { name: "View Story Stats" }).click()],
  ];
  for (const [name, open] of dialogs) {
    await page.locator("body").click({ position: { x: 700, y: 400 } });
    await open();
    const dialog = page.getByRole("dialog").last();
    await expect(dialog, name).toBeVisible();
    const background = await dialog.evaluate((element) => getComputedStyle(element).backgroundColor);
    expect(background, `${name} background`).not.toBe("rgba(0, 0, 0, 0)");
    await page.keyboard.press("Escape");
    await expect(dialog, name).toBeHidden();
  }
  expect(errors).toEqual([]);
});

test("menus dismiss on outside click and settings is labelled", async ({ page }) => {
  await createStory(page);
  const menu = page.locator(".workspace-nav-menu");
  await menu.locator("summary").click();
  await expect(menu.getByRole("button", { name: "User Settings" })).toContainText("Settings");
  await page.locator(".editor-scroll").click();
  await expect(menu).not.toHaveAttribute("open", "");

  await page.getByRole("button", { name: "More export options" }).click();
  await expect(page.locator(".nai-export-menu")).toBeVisible();
  await page.locator(".editor-scroll").click();
  await expect(page.locator(".nai-export-menu")).toBeHidden();
});

test("lorebook entry and ephemeral context can be added", async ({ page }) => {
  const errors = trackErrors(page);
  await createStory(page);
  await page.getByRole("button", { name: "Lorebook", exact: true }).first().click();
  await page.getByRole("button", { name: /Create an Entry/ }).click();
  await expect(page.locator(".lorebook-entry-row")).toHaveCount(1);
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Advanced", exact: true }).click();
  await page.getByRole("button", { name: /Add Ephemeral Entry/ }).click();
  await page.getByLabel("Ephemeral text").fill("A storm is coming.");
  await page.getByLabel("Ephemeral text").blur();
  await page.reload();
  await page.getByRole("button", { name: "Advanced", exact: true }).click();
  await expect(page.getByLabel("Ephemeral text")).toHaveValue("A storm is coming.");
  expect(errors).toEqual([]);
});

test("the context viewer's trace table sorts by column and explains each column", async ({ page }) => {
  const errors = trackErrors(page);
  await createStory(page);
  await page.locator(".ProseMirror").click();
  await page.keyboard.type("The lighthouse keeper had not spoken in years.");
  // An always-on entry puts lore in the prompt beside the story, so the table has rows with different token counts.
  await page.getByRole("button", { name: "Lorebook", exact: true }).first().click();
  await page.getByRole("button", { name: /Create an Entry/ }).click();
  await page.getByLabel("Display name").fill("Harbor Lighthouse");
  await page.getByLabel("Entry text").fill("The lighthouse stands on the northern cliff.");
  await page.getByLabel("Entry text").blur();
  await page.getByRole("button", { name: "Always On" }).click();
  await expect(page.getByRole("button", { name: "Always On" })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");

  await page.locator("body").click({ position: { x: 700, y: 400 } });
  await page.keyboard.press("Alt+k");
  const table = page.locator(".context-trace");
  await expect(table).toBeVisible();
  // Each highlight in the prompt says what it is on hover, naming the lorebook entry.
  await expect(page.locator(".context-messages mark", { hasText: "The lighthouse stands on the northern cliff." })).toHaveAttribute("title", "Lore: Harbor Lighthouse");
  await expect(page.locator(".context-messages mark", { hasText: "The lighthouse keeper had not spoken in years." })).toHaveAttribute("title", "Story");
  const tokens = table.getByRole("columnheader", { name: /^Tokens\b/ });
  const tokenValues = async () => (await table.locator("tbody tr td:nth-child(8)").allTextContents()).map(Number);
  const original = await tokenValues();
  expect(original.length).toBeGreaterThan(1);

  await tokens.getByRole("button", { name: "Tokens" }).click();
  await expect(tokens).toHaveAttribute("aria-sort", "ascending");
  expect(await tokenValues()).toEqual([...original].sort((a, b) => a - b));
  await tokens.getByRole("button", { name: "Tokens" }).click();
  await expect(tokens).toHaveAttribute("aria-sort", "descending");
  expect(await tokenValues()).toEqual([...original].sort((a, b) => b - a));
  await tokens.getByRole("button", { name: "Tokens" }).click();
  await expect(tokens).toHaveAttribute("aria-sort", "none");
  expect(await tokenValues()).toEqual(original);

  const help = tokens.locator(".context-help-tip");
  await expect(help).toBeHidden();
  await tokens.locator(".context-help").hover();
  await expect(help).toBeVisible();
  await expect(help).toContainText("Tokens it actually takes up in the prompt");
  await page.screenshot({ path: "test-results/context-trace-table.png" });
  expect(errors).toEqual([]);
});

test("a story that stops inside a line of dialogue tells the AI to finish that line, last in the prompt", async ({ page }) => {
  const errors = trackErrors(page);
  await createStory(page);
  await page.locator(".ProseMirror").click();
  await page.keyboard.type(`She pulls the gown off her shoulders. He then says "Let's get you out of this`);
  await page.locator("body").click({ position: { x: 700, y: 400 } });
  await page.keyboard.press("Alt+k");
  const cue = page.locator(".context-messages mark", { hasText: "The story stops in the middle of a line of dialogue." });
  await expect(cue).toHaveAttribute("title", "Continuation Cue");
  await expect(page.locator(".context-messages mark").last()).toHaveAttribute("title", "Continuation Cue");
  await cue.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "test-results/context-continuation-cue.png" });
  expect(errors).toEqual([]);
});

test("stories and shelves can be deleted from the library", async ({ page }) => {
  await createStory(page);
  const title = `Delete me ${Date.now()}`;
  await page.getByLabel("Story title").fill(title);
  await page.getByLabel("Story title").blur();
  await page.goto("/stories");
  await page.getByRole("button", { name: `Trash: ${title}` }).click({ force: true });
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("button", { name: `Trash: ${title}` })).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".mb-story-list")).not.toContainText(title);

  await page.getByRole("button", { name: "New Shelf" }).click();
  await page.getByLabel("Shelf name").fill("Temporary shelf");
  await page.getByRole("button", { name: "Create shelf" }).click();
  await page.getByRole("button", { name: "Delete Temporary shelf" }).click({ force: true });
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect(page.locator(".mb-story-list")).not.toContainText("Temporary shelf");
});

test("deleting the open story from the inspector returns to the dashboard", async ({ page }) => {
  await createStory(page);
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await page.waitForURL(/\/stories$/);
});

test("imports complete story uploads larger than 10 MiB", async ({ request, baseURL }) => {
  const firstParagraph = "A".repeat(10 * 1024 * 1024);
  const lastParagraph = "The final paragraph must survive the upload.";
  const response = await request.post("/api/stories/import", {
    headers: { Origin: baseURL! },
    multipart: {
      file: { name: "Large story.txt", mimeType: "text/plain", buffer: Buffer.from(`${firstParagraph}\n${lastParagraph}`) },
    },
  });
  expect(response.status()).toBe(201);
  const imported = await response.json();
  const snapshot = await request.get(`/api/stories/${imported.id}`);
  expect(snapshot.status()).toBe(200);
  expect((await snapshot.json()).document).toEqual({
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: firstParagraph }] },
      { type: "paragraph", content: [{ type: "text", text: lastParagraph }] },
    ],
  });
});

test("condenses only the chosen strength after Start and replaces the selection", async ({ page }) => {
  const errors = trackErrors(page);
  const requestedLevels: string[] = [];
  await page.route("**/api/stories/*/rewrite", async (route) => {
    requestedLevels.push(route.request().postDataJSON().levelId);
    await route.fulfill({ json: { text: DEMO_OUTPUT, finishReason: "stop" } });
  });
  await createStory(page);
  await page.locator(".ProseMirror").click();
  await page.keyboard.type("The rain kept falling, steady and grey, on the roofs of the sleeping town.");
  await page.keyboard.press("Control+a");
  await page.getByRole("toolbar", { name: "Selection tools" }).getByRole("button", { name: "Rewrite" }).click();
  const dialog = page.getByRole("dialog", { name: "Rewrite" });
  await dialog.getByRole("button", { name: "Condense" }).click();
  await expect(dialog.getByRole("button", { name: "A little" })).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByRole("button", { name: "Start Condense" })).toBeEnabled();
  await expect(dialog.getByRole("button", { name: "Replace selection" })).toBeDisabled();
  await dialog.getByRole("button", { name: "Next strength" }).click();
  await expect(dialog.getByRole("button", { name: "Quite a bit" })).toHaveAttribute("aria-pressed", "true");
  await dialog.getByRole("button", { name: "A lot", exact: true }).click();
  await expect(dialog.getByLabel("Rewritten passage")).toContainText("Choose a strength");
  expect(requestedLevels).toEqual([]);
  await dialog.getByRole("button", { name: "Start Condense" }).click();
  await expect(dialog.getByLabel("Rewritten passage")).toContainText(DEMO_OUTPUT);
  expect(requestedLevels).toEqual(["condense-lot"]);
  await dialog.getByRole("button", { name: "A little" }).click();
  await expect(dialog.getByRole("button", { name: "Replace selection" })).toBeDisabled();
  await dialog.getByRole("button", { name: "A lot", exact: true }).click();
  await expect(dialog.getByLabel("Rewritten passage")).toContainText(DEMO_OUTPUT);
  expect(requestedLevels).toEqual(["condense-lot"]);
  await dialog.getByRole("button", { name: "Regenerate" }).click();
  await expect.poll(() => requestedLevels.length).toBe(2);
  await expect(dialog.getByRole("button", { name: "Replace selection" })).toBeEnabled();
  expect(requestedLevels).toEqual(["condense-lot", "condense-lot"]);
  await dialog.getByRole("button", { name: "Replace selection" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => page.locator(".ProseMirror").innerText()).toBe(DEMO_OUTPUT);
  expect(errors).toEqual([]);
});

test("rewriter edits saved on blur survive the click that caused the blur", async ({ page, request }) => {
  const errors = trackErrors(page);
  await createStory(page);
  const storyId = page.url().split("/").at(-1)!;
  await page.getByRole("button", { name: "Advanced", exact: true }).click();
  await page.getByRole("button", { name: /^Rewriter/ }).click();
  await page.getByLabel("Condense: A little prompt").fill("Trim it gently.");
  await page.getByRole("button", { name: "Add Level" }).click();
  await expect(page.getByLabel("Condense: Level 4 prompt")).toBeVisible();
  await expect.poll(async () => {
    const levels = (await (await request.get(`/api/stories/${storyId}`)).json()).story.contextSettings.rewriter?.actions[0].levels ?? [];
    return levels.map((level: { prompt: string }) => level.prompt === "Trim it gently.");
  }).toEqual([true, false, false, false]);
  await page.reload();
  await page.getByRole("button", { name: "Advanced", exact: true }).click();
  await page.getByRole("button", { name: /^Rewriter/ }).click();
  await expect(page.getByLabel("Condense: A little prompt")).toHaveValue("Trim it gently.");
  expect(errors).toEqual([]);
});
