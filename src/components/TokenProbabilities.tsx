"use client";

import * as Dialog from "@radix-ui/react-dialog";
import type { TokenProbability } from "@/lib/ai/provider";
import type { ProbabilitySpan } from "@/lib/editor/token-probabilities";

export type GenerationProbabilityMetadata={
 finishReason?:string;
 probabilityVersion?:number;
 tokenProbabilities?:TokenProbability[];
 probabilitiesComplete?:boolean;
 probabilityError?:"PROBABILITY_DATA_INVALID";
};

type Props={open:boolean;onOpenChange:(open:boolean)=>void;metadata:GenerationProbabilityMetadata|null;spans:ProbabilitySpan[];canReplace:boolean;onReplace:(span:ProbabilitySpan,alternative:NonNullable<TokenProbability["alternatives"]>[number])=>void|Promise<void>};
const visible=(text:string)=>text.replaceAll(" ","·").replaceAll("\n","↵").replaceAll("\t","⇥")||"∅";
const percent=(logprob:number)=>`${(Math.exp(logprob)*100).toFixed(Math.exp(logprob)*100>=10?1:2)}%`;

export function TokenProbabilities({open,onOpenChange,metadata,spans,canReplace,onReplace}:Props){
 const records=metadata?.tokenProbabilities??[];
 return <Dialog.Root open={open} onOpenChange={onOpenChange}><Dialog.Portal><Dialog.Overlay className="action-dialog-overlay"/><Dialog.Content className="token-probabilities-dialog" aria-describedby={undefined}>
  <header><div><Dialog.Title>Token Probabilities</Dialog.Title><p>Provider confidence for the latest generation.</p></div><Dialog.Close aria-label="Close">×</Dialog.Close></header>
  {!records.length?<div className="probability-empty">Token probabilities were not returned by this provider.</div>:metadata?.probabilityError?<div className="probability-empty">The provider returned invalid probability data. Generated text was preserved.</div>:<>
   {!metadata?.probabilitiesComplete&&<p className="settings-error">Token records do not align exactly with the committed output. Replacement is unavailable.</p>}
   <div className="probability-token-list">{spans.map((span)=><details key={span.index} className="probability-token"><summary><code>{visible(span.record.text)}</code><span>{percent(span.record.logprob)}</span></summary><div className="probability-alternatives">{span.record.alternatives?.length?span.record.alternatives.map((alternative,index)=><button key={`${alternative.text}-${index}`} disabled={!canReplace||span.from===null||span.to===null} onClick={()=>void onReplace(span,alternative)}><code>{visible(alternative.text)}</code><span>{percent(alternative.logprob)}</span></button>):<p>No alternatives returned.</p>}</div></details>)}</div>
  </>}
 </Dialog.Content></Dialog.Portal></Dialog.Root>;
}
