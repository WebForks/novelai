export async function downloadStory(storyId: string,format:"native"|"text"|"scenario"="native"): Promise<void> {
  const response = await fetch(`/api/stories/${storyId}/export?format=${format}`);
  if (!response.ok) {
    let message = "Could not download story";
    try { const body = await response.json() as { error?: string }; if (body.error) message = body.error; } catch {}
    throw new Error(message);
  }
  const blob=await response.blob(),disposition=response.headers.get("content-disposition"),encoded=disposition?.match(/filename\*=UTF-8''([^;]+)/)?.[1],filename=encoded?decodeURIComponent(encoded):`story.${format==="text"?"txt":format==="scenario"?"scenario.json":"story.json"}`,url=URL.createObjectURL(blob);
  const anchor=document.createElement("a");anchor.href=url;anchor.download=filename;anchor.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
