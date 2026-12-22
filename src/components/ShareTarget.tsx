"use client";

import Link from "next/link";
import { useState } from "react";

// Shared text becomes a new story only when the reader picks a mode: the share page is an ordinary link, so opening it never
// changes anything by itself.
export function ShareTarget({ title, text, url }: { title: string; text: string; url: string }) {
  // Apps put a link in "text", in "url", or in both; it is kept once, after the text.
  const body = [text, url && !text.includes(url) ? url : ""].filter(Boolean).join("\n\n");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const create = async (mode: "storyteller" | "text-adventure") => {
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/stories", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode, text: body, ...(title ? { title: title.slice(0, 240) } : {}) }) });
      const story = await response.json().catch(() => ({})) as { id?: string; error?: string };
      if (!response.ok || !story.id) throw new Error(story.error || "Could not create the story");
      // Replace, so Back from the new story doesn't land on the share page again.
      location.replace(`/stories/${story.id}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create the story");
      setPending(false);
    }
  };
  return <main className="share-page">
    <section className="share-card" aria-labelledby="share-heading">
      <h1 id="share-heading">{body ? "Start a story with this?" : "Nothing was shared"}</h1>
      {title && <p className="share-title">{title}</p>}
      {body ? <blockquote>{body}</blockquote> : <p>Share text from another app to start a story with it.</p>}
      {error && <p className="share-error" role="alert">{error}</p>}
      <div className="share-actions">
        {body && <button type="button" className="primary" disabled={pending} onClick={() => void create("storyteller")}>New Storyteller story</button>}
        {body && <button type="button" disabled={pending} onClick={() => void create("text-adventure")}>New Text Adventure</button>}
        <Link href="/stories">{body ? "Cancel" : "Open the library"}</Link>
      </div>
    </section>
  </main>;
}
