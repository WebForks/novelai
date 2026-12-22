import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { TokenProbability } from "@/lib/ai/provider";

export type ProbabilitySpan={index:number;record:TokenProbability;from:number|null;to:number|null};

function recordBytes(record:{text:string;bytes?:number[]}){return record.bytes===undefined?new TextEncoder().encode(record.text):Uint8Array.from(record.bytes)}
function decode(bytes:Uint8Array){try{return new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes)}catch{return null}}

export function canonicalProbabilityText(records:TokenProbability[]){
 const chunks=records.map(recordBytes),length=chunks.reduce((sum,chunk)=>sum+chunk.length,0),bytes=new Uint8Array(length);let offset=0;
 for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length}
 return decode(bytes);
}

function utf8ByteToCharOffsets(bytes:Uint8Array){
 const offsets=new Map<number,number>();
 let byteIndex=0,charIndex=0;
 while(byteIndex<bytes.length){
  offsets.set(byteIndex,charIndex);
  const lead=bytes[byteIndex];
  if(lead<0x80){byteIndex+=1;charIndex+=1}
  else if(lead<0xe0){byteIndex+=2;charIndex+=1}
  else if(lead<0xf0){byteIndex+=3;charIndex+=1}
  else{byteIndex+=4;charIndex+=2}
 }
 offsets.set(bytes.length,charIndex);
 return offsets;
}

export function alignTokenProbabilities(records:TokenProbability[],expectedText:string):{text:string|null;aligned:boolean;spans:ProbabilitySpan[]}{
 const chunks=records.map(recordBytes),length=chunks.reduce((sum,chunk)=>sum+chunk.length,0),bytes=new Uint8Array(length),byteRanges:Array<[number,number]>=[];let byteOffset=0;
 for(const chunk of chunks){const start=byteOffset;bytes.set(chunk,byteOffset);byteOffset+=chunk.length;byteRanges.push([start,byteOffset])}
 const text=decode(bytes),aligned=text===expectedText;
 const offsets=aligned?utf8ByteToCharOffsets(bytes):null;
 return{text,aligned,spans:records.map((record,index)=>{const [start,end]=byteRanges[index],from=offsets?.get(start),to=offsets?.get(end);return{index,record,from:from??null,to:to??null}})};
}

export function originTextMap(document:ProseMirrorNode,sourceNodeId:string){
 const blocks:Array<{offset:number;isTextblock:boolean;segments:Array<{text:string;position:number}>;foreignInside:boolean;foreignBefore:boolean;foreignAfter:boolean;hasForeign:boolean}>=[];
 document.forEach((block,blockOffset)=>{
  const items:Array<{text:string;position:number;matches:boolean}>=[],segments:Array<{text:string;position:number}>=[];
  block.descendants((node,position)=>{
   if(node.isText&&node.text){const origin=node.marks.find((mark)=>mark.type.name==="origin"),item={text:node.text,position:blockOffset+1+position,matches:origin?.attrs.kind==="ai"&&origin?.attrs.sourceNodeId===sourceNodeId};items.push(item);if(item.matches)segments.push(item)}
   else if(node.type.name==="hardBreak")items.push({text:"\n",position:blockOffset+1+position,matches:false});
  });
  const first=segments[0],last=segments.at(-1),lastEnd=last?last.position+last.text.length:0;
  const foreignInside=Boolean(first&&last&&items.some((item)=>!item.matches&&item.position>=first.position&&item.position<lastEnd));
  const foreignBefore=Boolean(first&&items.some((item)=>!item.matches&&item.position<first.position));
  const foreignAfter=Boolean(last&&items.some((item)=>!item.matches&&item.position>=lastEnd));
  const hasForeign=!block.isTextblock||items.some((item)=>!item.matches);
  blocks.push({offset:blockOffset,isTextblock:block.isTextblock,segments,foreignInside,foreignBefore,foreignAfter,hasForeign});
 });
 const firstBlock=blocks.findIndex((block)=>block.segments.length),lastBlock=blocks.findLastIndex((block)=>block.segments.length);
 let text="",lastPosition:number|null=null,valid=firstBlock>=0;const boundaries=new Map<number,number>();
 for(let blockIndex=firstBlock;blockIndex>=0&&blockIndex<=lastBlock;blockIndex++){
  const block=blocks[blockIndex];
  if(!block.isTextblock)valid=false;
  if(block.foreignInside)valid=false;
  if(blockIndex<lastBlock&&block.foreignAfter)valid=false;
  if(blockIndex>firstBlock&&block.foreignBefore)valid=false;
  if(blockIndex>firstBlock&&blockIndex<lastBlock&&!block.segments.length&&block.hasForeign)valid=false;
  if(blockIndex>firstBlock){if(lastPosition!==null)boundaries.set(text.length,lastPosition);text+="\n";boundaries.set(text.length,block.segments[0]?.position??block.offset+1)}
  for(const segment of block.segments){for(let index=0;index<=segment.text.length;index++)boundaries.set(text.length+index,segment.position+index);text+=segment.text;lastPosition=segment.position+segment.text.length}
  if(!block.segments.length)lastPosition=block.offset+1;
 }
 return{text,boundaries,valid};
}

export function mapProbabilitiesToDocument(records:TokenProbability[],expectedText:string,document:ProseMirrorNode,sourceNodeId:string){
 const alignment=alignTokenProbabilities(records,expectedText),origin=originTextMap(document,sourceNodeId),aligned=alignment.aligned&&origin.valid&&origin.text===expectedText;
 return{...alignment,aligned,spans:alignment.spans.map((span)=>({...span,from:aligned&&span.from!==null?(origin.boundaries.get(span.from)??null):null,to:aligned&&span.to!==null?(origin.boundaries.get(span.to)??null):null}))};
}
