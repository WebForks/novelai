import { redirect } from "next/navigation";
import { listStories } from "@/db/repositories/stories";

export const dynamic = "force-dynamic";

// The "Continue last story" shortcut on the app icon: the story edited most recently, or the library when there are none.
export default function LastStory() {
  const latest = listStories()[0];
  redirect(latest ? `/stories/${latest.id}` : "/stories");
}
