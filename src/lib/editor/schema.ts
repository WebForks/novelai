import { Extension, getSchema, Mark, mergeAttributes, Node } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

export type OriginKind="prompt"|"ai"|"user"|"edited";
export const Origin=Mark.create({name:"origin",inclusive:false,addAttributes(){return{kind:{default:"prompt",parseHTML:(element)=>element.getAttribute("data-origin")??"prompt",renderHTML:(attrs)=>({"data-origin":attrs.kind,"aria-label":`${attrs.kind} text`})},sourceNodeId:{default:"",parseHTML:(element)=>element.getAttribute("data-source-node")??"",renderHTML:(attrs)=>({"data-source-node":attrs.sourceNodeId})}}},parseHTML(){return[{tag:"span[data-origin]"}]},renderHTML({HTMLAttributes}){return["span",mergeAttributes(HTMLAttributes),0]}});
export const AdventureAction=Node.create({name:"adventureAction",group:"block",content:"inline*",defining:true,addAttributes(){return{mode:{default:"DO"},open:{default:false}}},parseHTML(){return[{tag:"div[data-adventure-action]",getAttrs:(element)=>({mode:(element as HTMLElement).dataset.mode??"DO",open:(element as HTMLElement).dataset.open==="true"})}]},renderHTML({HTMLAttributes}){return["div",mergeAttributes({"data-adventure-action":"",class:"adventure-action","data-mode":HTMLAttributes.mode,"data-open":String(HTMLAttributes.open)},HTMLAttributes),0]}});

type SpeechMode = "off" | "speech" | "narration";
const speechHighlightKey = new PluginKey<{ mode: SpeechMode; decorations: DecorationSet }>("speechHighlight");

function speechDecorations(doc: Parameters<typeof DecorationSet.create>[0], mode: SpeechMode): DecorationSet {
  if (mode === "off") return DecorationSet.empty;
  const decorations: Decoration[] = [];
  doc.descendants((paragraph, paragraphPos) => {
    if (paragraph.type.name !== "paragraph") return true;
    let text = "";
    const positions: number[] = [];
    paragraph.forEach((child, offset) => {
      if (child.isText && child.text) {
        const base = paragraphPos + 1 + offset;
        for (let index = 0; index < child.text.length; index++) positions.push(base + index);
        text += child.text;
      } else if (child.isLeaf) {
        positions.push(paragraphPos + 1 + offset);
        text += child.type.name === "hardBreak" ? "\n" : "\uFFFC";
      }
    });
    const quotes = [...text.matchAll(/“[^”]*”|"[^"]*"/g)].map((match) => [match.index!, match.index! + match[0].length] as const);
    const segments: ReadonlyArray<readonly [number, number]> = mode === "speech" ? quotes : (() => {
      const result: Array<readonly [number, number]> = [];
      let cursor = 0;
      for (const [start, end] of quotes) {
        if (cursor < start) result.push([cursor, start]);
        cursor = end;
      }
      if (cursor < text.length) result.push([cursor, text.length]);
      return result;
    })();
    for (const [from, to] of segments) {
      if (to > from) decorations.push(Decoration.inline(positions[from], positions[to - 1] + 1, { class: "speech-highlight" }));
    }
    return false;
  });
  return DecorationSet.create(doc, decorations);
}

export const SpeechHighlight = Extension.create({
  name: "speechHighlight",
  addProseMirrorPlugins() {
    return [new Plugin({
      key: speechHighlightKey,
      state: {
        init: (_, state) => {
          const mode = typeof document === "undefined" ? "off" : (document.documentElement.dataset.speechHighlight as SpeechMode || "off");
          return { mode, decorations: speechDecorations(state.doc, mode) };
        },
        apply: (transaction, previous, _oldState, nextState) => {
          const mode = (transaction.getMeta("speechHighlight") as SpeechMode | undefined) ?? previous.mode;
          return transaction.docChanged || mode !== previous.mode
            ? { mode, decorations: speechDecorations(nextState.doc, mode) }
            : previous;
        },
      },
      props: { decorations: (state) => speechHighlightKey.getState(state)?.decorations ?? DecorationSet.empty },
    })];
  },
});
type ProbabilityDecoration={from:number;to:number;logprob:number};
const tokenProbabilityKey=new PluginKey<DecorationSet>("tokenProbabilities");
export const TokenProbabilityHighlight=Extension.create({
  name:"tokenProbabilityHighlight",
  addProseMirrorPlugins(){
    return[new Plugin({
      key:tokenProbabilityKey,
      state:{
        init:()=>DecorationSet.empty,
        apply:(transaction,previous,_oldState,nextState)=>{
          const spans=transaction.getMeta("tokenProbabilities") as ProbabilityDecoration[]|undefined;
          if(spans)return DecorationSet.create(nextState.doc,spans.filter(({from,to})=>to>from).map(({from,to,logprob})=>{const probability=Math.exp(logprob),alpha=.08+(1-probability)*.28;return Decoration.inline(from,to,{class:"token-probability-highlight","data-probability":String(probability),style:`background-color:rgba(215,95,126,${alpha})`})}));
          return transaction.docChanged?DecorationSet.empty:previous;
        },
      },
      props:{decorations:(state)=>tokenProbabilityKey.getState(state)??DecorationSet.empty},
    })];
  },
});
/** Where a plain generation writes: inside the last paragraph so it continues that paragraph, or after the last block when that is not a paragraph. */
export function continuationPoint(document:ProseMirrorNode){return document.lastChild?.type.name==="paragraph"?document.content.size-1:document.content.size}
/** What a reply written at `position` continues: its paragraph's text up to there. Anywhere else (an empty story, after an adventure action) the reply starts
 *  a paragraph of its own, and this is "". */
export function paragraphBefore(document:ProseMirrorNode,position:number){const $position=document.resolve(position);return $position.parent.inlineContent?$position.parent.textBetween(0,$position.parentOffset,"\n","\n"):""}
// Ctrl/Cmd+Enter (with or without Shift) sends the story. Claim it before HardBreak turns it into a line break;
// the page-level shortcut handler still receives the keydown and starts the generation.
export const SendShortcut=Extension.create({name:"sendShortcut",priority:1000,addKeyboardShortcuts(){return{"Mod-Enter":()=>true,"Shift-Mod-Enter":()=>true}}});
export const editorExtensions=[StarterKit.configure({undoRedo:false}),SendShortcut,Origin,AdventureAction,SpeechHighlight,TokenProbabilityHighlight];
export const textStudioSchema=getSchema(editorExtensions);
