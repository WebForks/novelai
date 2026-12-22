import { describe, expect, it } from "vitest";
import { completedParagraphs, paragraphHash, reconcileEdits, renderSummary, summaryWordTarget } from "@/lib/summary/paragraphs";

describe("paragraph summaries",()=>{
 it("summarizes a paragraph once the next one starts",()=>{expect(completedParagraphs("First paragraph.").map((item)=>item.text)).toEqual([]);expect(completedParagraphs("First paragraph.\nSecond").map((item)=>item.text)).toEqual(["First paragraph."])});
 it("skips blank lines, headings and scene breaks",()=>{expect(completedParagraphs("## Title\n\nOne.\n***\nTwo.\n").map((item)=>item.text)).toEqual(["One.","Two."])});
 it("sizes the summary as a share of the paragraph",()=>{expect(summaryWordTarget(Array(100).fill("word").join(" "),20)).toBe(20);expect(summaryWordTarget("a b c",10)).toBe(4)});
 const paragraphs=["One.","Two.","Three."].map((text)=>({text,hash:paragraphHash(text)}));
 const summaries=new Map(paragraphs.map((paragraph)=>[paragraph.hash,`S ${paragraph.text}`]));
 it("renders one line per paragraph in story order",()=>{expect(renderSummary(paragraphs,summaries,{entryId:"e",renderedText:"",hashes:[],mode:"sync"},"").text).toBe("S One.\nS Two.\nS Three.")});
 it("keeps an edited line as that paragraph's summary",()=>{const state={entryId:"e",renderedText:"S One.\nS Two.",hashes:[paragraphs[0].hash,paragraphs[1].hash],mode:"sync" as const};expect(reconcileEdits("S One.\nMy own words.",state)).toEqual({overrides:[{hash:paragraphs[1].hash,summary:"My own words."}],mode:"sync"})});
 it("switches to appending once lines are added or removed",()=>{const state={entryId:"e",renderedText:"S One.\nS Two.",hashes:[paragraphs[0].hash,paragraphs[1].hash],mode:"sync" as const},edited="Rewritten intro.";const {mode}=reconcileEdits(edited,state);expect(mode).toBe("append");expect(renderSummary(paragraphs,summaries,{...state,mode},edited).text).toBe("Rewritten intro.\nS Three.")});
});
