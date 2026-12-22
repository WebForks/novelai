import { insideQuote } from "@/lib/quotes";

// A sentence ends with terminal punctuation, maybe followed by closing quotes or brackets. A chapter break or a [ Title ] line is finished too.
const ENDS_SENTENCE=/[.!?…]["'”’)\]}]*$/u,CHAPTER_LINE=/^(?:\*\*\*|\[.*\])$/u;
// A chat model answers the story as a message, and one that takes the story's last words for a finished line goes on with a new sentence, so the line never
// gets its punctuation or closing quote: `He then says "Let's get you out of this` + `John tugs the gown down`. The rule to finish it sits in the system
// prompt, often a hundred thousand tokens back; a note right after the last word is hard to miss.
export const DIALOGUE_CUE="[The story stops in the middle of a line of dialogue. Your reply goes straight on from its last word: finish that line with the punctuation it still needs and a closing quotation mark, and only then continue the story.]";
export const SENTENCE_CUE="[The story stops in the middle of a sentence. Your reply goes straight on from its last word: finish that sentence with the punctuation it still needs, and only then continue the story.]";
/** The note for a reply that continues `paragraph`: one when the paragraph stops inside a quotation, another when it stops partway through a sentence, and
 *  "" when it ends a sentence, is empty, or is a comment line, which the prompt leaves out. */
export function continuationCue(paragraph:string){
 const text=paragraph.trimEnd();
 if(!text||text.startsWith("##"))return"";
 if(insideQuote(text,text.length))return DIALOGUE_CUE;
 return ENDS_SENTENCE.test(text)||CHAPTER_LINE.test(text.trim())?"":SENTENCE_CUE;
}
