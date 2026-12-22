import { Fragment, Slice, type Node } from "@tiptap/pm/model";

// The rewrite route trims the passage, so only the span from its first to last visible character is replaced: spaces and paragraph breaks at the selection's edges stay where they were.
function visibleRange(doc:Node,from:number,to:number){
 let start=-1,end=-1;
 doc.nodesBetween(from,to,(node,pos)=>{if(!node.isText)return true;const text=node.text!;for(let index=Math.max(from,pos)-pos,limit=Math.min(to,pos+text.length)-pos;index<limit;index++)if(/\S/.test(text[index])){if(start<0)start=pos+index;end=pos+index+1}return false});
 return start<0?null:{from:start,to:end};
}

// Each line of the rewrite becomes a paragraph of an open slice, so the first joins the text before the selection and the last the text after it, as a multi-paragraph paste does.
export function rewriteReplacement(doc:Node,from:number,to:number,text:string){
 const range=visibleRange(doc,from,to);if(!range)return null;
 const {schema}=doc.type,marks=doc.resolve(range.from).marksAcross(doc.resolve(range.to))??[];
 const paragraphs=text.split("\n").map((line)=>line.trim()).filter(Boolean).map((line)=>schema.nodes.paragraph.create(null,schema.text(line,marks)));
 return paragraphs.length?{...range,slice:new Slice(Fragment.from(paragraphs),1,1)}:null;
}
