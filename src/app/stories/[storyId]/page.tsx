import { notFound } from "next/navigation";
import { getStory, storySnapshot } from "@/db/repositories/stories";
import { StoryEditor } from "@/components/StoryEditor";
export const dynamic="force-dynamic";
// The editor gets the same light snapshot the save routes return; the stored steps behind each version stay on the server.
export default async function StoryPage({params}:{params:Promise<{storyId:string}>}){const id=(await params).storyId;if(!getStory(id))notFound();const initial=JSON.parse(JSON.stringify(storySnapshot(id)));return <StoryEditor initial={initial}/>}
