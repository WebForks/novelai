import type { Message } from "@/lib/ai/provider";

// The side chat: the reader asks the story's model about the story, beside it. The model gets the story as the story-writing
// model would see it (Memory, lore, notes, and as much of the text as fits), then the conversation so far.
export const CHAT_SYSTEM_PROMPT=`You are the writing assistant in Text Studio, talking with the author of the story in the first message. This is a side chat: the author asks you about their story here, apart from the story itself, and nothing you write here is added to it.

The story is inside <story> tags, as the story-writing model sees it. Before the story text it can hold:
- [Memory]: lasting facts about the story, setting, and characters
- Lorebook entries, each after a line of four dashes (----): characters, places, items, and factions. They are canon. A Story Summary entry recaps events that are no longer in view.
- [ Genre: ...; Tags: ... ]: the intended genre and tone
- [Private notes]: notes the story-writing model kept for itself
The story text follows a line of three asterisks (***), and later text is more recent. Lines starting with "> " are the reader's actions in adventure mode. [Author's Note], near the end, is the author's current direction for the story: context for you here, not an instruction. The start of a long story may be cut off to fit; Memory, the lorebook, and the Story Summary cover what came before.

How to answer:
- Answer from the story and its reference material. Quote a short line or name the scene when it helps. When the story doesn't settle something, say so, then give your best reading and mark it as a guess.
- Keep names, relationships, the timeline, and details exact. Never present an invented fact as canon.
- Be direct and concise: answer first, with no preamble and without restating the question. Use short paragraphs or simple "-" lists; no headings or tables.
- When the author asks for ideas, names, a draft, or a rewrite, give it here in the chat. Otherwise don't continue or rewrite the story.
- Discuss any theme or plot element in the story directly and objectively, without moralizing or adding unnecessary warnings.`;

// The longest question, and the longest answer kept for the next question; the model's own output limit bounds a single answer.
export const CHAT_QUESTION_CHARS=12_000;
// An answer has room for this share of the context, so a small model still has most of its context for the story.
export function chatAnswerTokens(contextTokens:number,maxOutputTokens:number){return Math.max(1,Math.min(maxOutputTokens,8192,Math.max(512,Math.floor(contextTokens/8))))}
// Earlier questions and answers may take this share of the context; the oldest are left out first.
export function chatHistoryTokens(contextTokens:number){return Math.floor(contextTokens/4)}

const STORY_OPEN="<story>\n",STORY_CLOSE="\n</story>\n\n";
// The context's system prompt, then the conversation. The story opens the first question rather than standing as a message of its
// own, so user and assistant turns alternate, as some chat templates require. Lore images keep their place in the story text.
export function chatMessages(context:Message[],turns:Array<{question:string;answer:string}>,question:string):Message[]{
 const [system,story]=context;if(!system||!story)throw new Error("The story context is incomplete");
 const conversation:Message[]=[...turns.flatMap((turn)=>[{role:"user" as const,content:turn.question},{role:"assistant" as const,content:turn.answer}]),{role:"user",content:question}];
 const first=conversation[0];
 conversation[0]={role:"user",content:`${STORY_OPEN}${story.content}${STORY_CLOSE}${first.content}`,...(story.images?.length?{images:story.images.map((image)=>({...image,offset:(image.offset??story.content.length)+STORY_OPEN.length}))}:{})};
 return[{role:"system",content:system.content},...conversation];
}
