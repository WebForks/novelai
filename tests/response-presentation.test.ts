import { describe, expect, it } from "vitest";
import { createResponsePresenter, type FrameScheduler } from "@/lib/editor/response-presentation";
import { paragraphJoiner, reopenedQuoteTrimmer, restatementTrimmer, sentenceBoundaryAfter, tokenParagraphJoiner, type ReleasedProse } from "@/lib/ai/response";
import type { TokenProbability } from "@/lib/ai/provider";
import { canonicalProbabilityText } from "@/lib/editor/token-probabilities";

function fakeFrames(){let now=0,next=0;const callbacks=new Map<number,(time:number)=>void>();const scheduler:FrameScheduler={request(callback){const id=++next;callbacks.set(id,callback);return id},cancel(id){callbacks.delete(id)},now:()=>now};return{scheduler,advance(milliseconds:number){now+=milliseconds;const pending=[...callbacks.entries()];callbacks.clear();for(const[,callback]of pending)callback(now)}}}

describe("response presentation",()=>{
 it("drains delayed chunks by elapsed frame time and bounds queued text",async()=>{
  const frames=fakeFrames(),shown:string[]=[] ,presenter=createResponsePresenter({delayMs:10,maxQueuedCharacters:4,scheduler:frames.scheduler,onText:(text)=>shown.push(text)});
  presenter.push("aa");presenter.push("bb");presenter.push("cc");
  expect(presenter.queuedCharacters()).toBe(4);expect(shown).toEqual(["aa"]);
  frames.advance(9);expect(shown).toEqual(["aa"]);
  frames.advance(1);expect(shown).toEqual(["aa","bb"]);
  const finished=presenter.finish();frames.advance(10);await finished;
  expect(shown.join("")).toBe("aabbcc");expect(presenter.queuedCharacters()).toBe(0);
 });

 it("cancels pending display work",async()=>{
  const frames=fakeFrames(),shown:string[]=[] ,presenter=createResponsePresenter({delayMs:50,scheduler:frames.scheduler,onText:(text)=>shown.push(text)});
  presenter.push("hidden");presenter.cancel();frames.advance(100);
  expect(shown).toEqual([]);expect(presenter.queuedCharacters()).toBe(0);
 });

 it("accepts only terminated sentence segments at or after the threshold",()=>{
  const text="First sentence. Second unfinished";
  expect(sentenceBoundaryAfter(text,5)).toBe("First sentence. ".length);
  expect(sentenceBoundaryAfter(text,"First sentence. ".length+1)).toBeNull();
  expect(sentenceBoundaryAfter("A question? trailing",1)).toBe("A question? ".length);
 });
});

describe("paragraph joining",()=>{
 it("flattens streamed line breaks into the paragraph being continued",()=>{
  const join=paragraphJoiner("He walked in.");
  expect(["She smiled.\n","\nThen she","\r\n left.\n"].map(join).join("")).toBe(" She smiled. Then she left. ");
 });
 it("adds no space after whitespace, before closing punctuation, or into an empty paragraph",()=>{
  expect(paragraphJoiner("He said ")("\n\nhello")).toBe("hello");
  expect(paragraphJoiner("He waited")(", then left.")).toBe(", then left.");
  expect(paragraphJoiner("")("\nOnce upon a time")).toBe("Once upon a time");
 });
 it("keeps token records decoding to the joined text",()=>{
  const join=paragraphJoiner("End."),joinTokens=tokenParagraphJoiner("End."),chunks=[[{text:"Next",logprob:-1}],[{text:".\n\n",bytes:[46,10,10],logprob:-1},{text:"\uFFFD",bytes:[10,0xe2,0x80],logprob:-1},{text:"\uFFFD",bytes:[0x94],logprob:-1}]];
  const text=chunks.map((records)=>join(canonicalProbabilityText(records)!)).join(""),records=chunks.flatMap(joinTokens);
  expect(text).toBe(" Next. —");expect(canonicalProbabilityText(records)).toBe(text);
 });
});

// Runs a streamed reply through the trimmers and the joiner as the generate route does, and returns what it adds to the paragraph. `story` is the
// whole story, which the reopened-quote trimmer reads for how it writes a word.
function continueParagraph(previous:string,chunks:string[],story=previous){
 const trimmer=restatementTrimmer(previous),reopened=reopenedQuoteTrimmer(previous,()=>story),join=paragraphJoiner(previous),added:string[]=[];
 const add=(released:ReleasedProse|null)=>{if(!released)return;if(released.attached)join.attach();added.push(join(released.text))};
 for(const chunk of chunks)add(reopened.push(trimmer.push(chunk)));
 add(reopened.push(trimmer.finish()));add(reopened.finish());
 return added.join("");
}

describe("restated story text",()=>{
 it("drops a repeated unfinished sentence and finishes the reader's last word in place",()=>{
  const previous="Clara holds her breath behind the curtain to keep quiet.  Mara steps in";
  expect(previous+continueParagraph(previous,["Mara st","eps into the hallway as Owen locks the door."])).toBe(`${previous}to the hallway as Owen locks the door.`);
  expect(continueParagraph(previous,["Mara steps in the hallway."])).toBe(" the hallway.");
 });
 it("keeps a word the reader ended with a space and drops the longer word the reply made of it",()=>{
  const previous="Clara holds her breath behind the curtain to keep quiet.  Mara steps in ";
  expect(continueParagraph(previous,["Mara steps into the hallway as Owen locks the door."])).toBe("the hallway as Owen locks the door.");
  expect(continueParagraph(previous,["Mara steps in","to the hall","way."])).toBe("the hallway.");
  expect(continueParagraph(previous,["Mara steps in silence."])).toBe("silence.");
 });
 it("drops a repeated sentence or clause despite leading line breaks, spacing, quote style, or a capital letter",()=>{
  expect(continueParagraph("He nods. She smiles.",["She smiles. Then she leaves."])).toBe(" Then she leaves.");
  expect(continueParagraph("He tells her “Come here.”",["\n\nHe tells her \"Come here.\"  She walks over."])).toBe(" She walks over.");
  expect(continueParagraph("He looks at the map.  She   steps closer to the lantern",["She steps closer to the lanternlight."])).toBe("light.");
  expect(continueParagraph("She turns around and he hands her",["He hands her the brass key."])).toBe(" the brass key.");
 });
 it("drops a repeated opening of a line of dialogue",()=>{
  expect(continueParagraph("She whispers \"Please",["Please wait here.\""])).toBe(" wait here.\"");
  expect(continueParagraph("She whispers \"Please",["\"Please wait here.\""])).toBe(" wait here.\"");
  expect(continueParagraph("She whispers \"",["\"Please wait here.\""])).toBe("Please wait here.\"");
 });
 it("leaves a reply alone when it does not repeat the end of the paragraph",()=>{
  expect(continueParagraph("She is amazed at ",["the height of the tower."])).toBe("the height of the tower.");
  // One repeated word could be the start of the reply's own next word.
  expect(continueParagraph("He wants her to",["take the lantern."])).toBe(" take the lantern.");
  expect(continueParagraph("Mara steps in",["into the hallway."])).toBe(" into the hallway.");
  expect(continueParagraph("",["Once upon a time."])).toBe("Once upon a time.");
 });
 it("holds text back only while it still matches, and releases an unfinished repeat as written",()=>{
  const trimmer=restatementTrimmer("He looks at her.");
  expect(trimmer.push("He lo")).toBeNull();
  expect(trimmer.push("oks away.")).toEqual({text:"He looks away.",attached:false});
  expect(trimmer.push(" More.")).toEqual({text:" More.",attached:false});
  expect(continueParagraph("Mara steps in",["Mara steps"])).toBe(" Mara steps");
 });
 it("leaves a reply that is nothing but a repeat as written, rather than adding nothing",()=>{
  const trimmer=restatementTrimmer("The door opened, and the room fell silent.");
  expect(trimmer.push("The door opened, ")).toBeNull();expect(trimmer.push("and the room fell silent.")).toBeNull();
  expect(trimmer.finish()).toEqual({text:"The door opened, and the room fell silent.",attached:false});
  expect(continueParagraph("Mara steps in ",["Mara steps into\n"])).toBe("Mara steps into ");
 });
 it("waits through a round with no story text and passes text through once finished",()=>{
  const trimmer=restatementTrimmer("Mara steps in");
  expect(trimmer.finish()).toBeNull();
  expect(trimmer.push("Mara steps into it.")).toEqual({text:"to it.",attached:true});
  expect(trimmer.finish()).toBeNull();
  expect(trimmer.push("Mara steps in")).toEqual({text:"Mara steps in",attached:false});
 });
 it("drops the token records that carried the repeat, cutting through a token the repeat ends inside",()=>{
  const previous="Mara steps in",trimmer=restatementTrimmer(previous),joinTokens=tokenParagraphJoiner(previous);
  const record=(text:string,alternatives?:Array<{text:string;logprob:number}>):TokenProbability=>({text,logprob:-1,...(alternatives?{alternatives}:{})});
  expect(trimmer.push("Mara steps",[record("Ma"),record("ra"),record(" st"),record("eps")])).toBeNull();
  const released=trimmer.push(" into the",[record(" into",[{text:" inside",logprob:-2}]),record(" the")])!;
  expect(released.text).toBe("to the");expect(released.attached).toBe(true);
  expect(released.records).toEqual([{text:"to",bytes:[116,111],logprob:-1},record(" the")]);
  joinTokens.attach();
  expect(canonicalProbabilityText(joinTokens(released.records!))).toBe("to the");
 });
});

describe("a reply that reopens the quotation the story stops inside",()=>{
 const line=`Owen smiles as he says "That's great.  Remember your promise though.  You are free to search the archive just,`,story=`There is no shortcut.\n${line}`;
 it("drops the new opening quote, an ellipsis after it, and the capital the quote gave the first word",()=>{
  expect(continueParagraph(line,["\"","No lanterns and no keys,"," and the seal stays intact.\""],story)).toBe(" no lanterns and no keys, and the seal stays intact.\"");
  expect(continueParagraph(`${line} `,["\"No lanterns.\""],story)).toBe("no lanterns.\"");
  expect(continueParagraph(line,["\"..",".no lanterns, no keys.\""],story)).toBe(" no lanterns, no keys.\"");
  expect(continueParagraph(line,[" “… No lanterns.”"],story)).toBe(" no lanterns.”");
 });
 it("keeps the capital on I, on names, on words the story never writes in lowercase, and after a finished sentence",()=>{
  expect(continueParagraph(line,["\"I want the key back by dawn.\""],story)).toBe(" I want the key back by dawn.\"");
  expect(continueParagraph(line,["\"Will keeps the gate locked.\""],`${story}\nShe will wait for Will.`)).toBe(" Will keeps the gate locked.\"");
  expect(continueParagraph(line,["\"Lanterns stay out.\""],story)).toBe(" Lanterns stay out.\"");
  expect(continueParagraph("He says \"Go away.",["\"Now!\" he yells."],story)).toBe(" Now!\" he yells.");
 });
 it("keeps a quote that closes the speech, joined to it without a space",()=>{
  expect(continueParagraph("He says \"Go away.",["\" She laughs."])).toBe("\" She laughs.");
  expect(continueParagraph("He says \"Go away",["\", he says."])).toBe("\", he says.");
 });
 it("leaves the reply alone when the story is not inside a quotation",()=>{
  expect(continueParagraph("He nods and says",["\"Fine.\""],story)).toBe(" \"Fine.\"");
  expect(continueParagraph("\"Go away,\" he says as",["\"No\" fills the room."],story)).toBe(" \"No\" fills the room.");
 });
 it("edits the token records along with the text",()=>{
  const trimmer=reopenedQuoteTrimmer(line,()=>story),record=(text:string,alternatives?:Array<{text:string;logprob:number}>):TokenProbability=>({text,logprob:-1,...(alternatives?{alternatives}:{})});
  expect(trimmer.push({text:"\"No",records:[record("\""),record("No",[{text:"Yes",logprob:-2}])],attached:false})).toBeNull();
  const released=trimmer.push({text:" lanterns",records:[record(" lanterns")],attached:false})!;
  expect(released).toEqual({text:"no lanterns",records:[{text:"no",bytes:[110,111],logprob:-1},record(" lanterns")],attached:false});
  expect(canonicalProbabilityText(released.records!)).toBe(released.text);
  expect(trimmer.push({text:" more",attached:false})).toEqual({text:" more",attached:false});
 });
 it("waits through a round with no story text and decides on what it holds when a round ends",()=>{
  const trimmer=reopenedQuoteTrimmer(line,()=>story);
  expect(trimmer.finish()).toBeNull();
  expect(trimmer.push({text:"\"No",attached:false})).toBeNull();
  expect(trimmer.finish()).toEqual({text:"no",attached:false});
  expect(trimmer.push({text:"\"Yes",attached:false})).toEqual({text:"\"Yes",attached:false});
 });
});
