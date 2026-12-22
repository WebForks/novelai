// One reply being written for a story. It runs on the server on its own, apart from any HTTP response: a phone that drops the
// connection (screen off, app switched) only loses its view of the reply, which is still written and saved, and the phone can
// attach again to catch up and watch the rest. Another device can attach the same way.
export type GenerationSettlement={status:"completed"|"stopped"|"failed";value?:unknown;message?:string};
export type GenerationEvent={type:string;[key:string]:unknown};
type Subscriber={send:(chunk:Uint8Array)=>void;close:()=>void};
export type GenerationSession={
 storyId:string;requestId:string;controller:AbortController;stopped:boolean;stopReason:"user"|"timeout"|null;
 promise:Promise<GenerationSettlement>;settle:(result:GenerationSettlement)=>void;startedAt:number;
 // What a client attaching mid-reply needs to rebuild its editor: the reply's meta event, the text the reply streams onto, the
 // reply so far, a tool call still running, and the final event once there is one.
 meta:GenerationEvent|null;baseDocument:Record<string,unknown>|null;text:string;tool:GenerationEvent|null;terminal:GenerationEvent|null;
 subscribers:Set<Subscriber>;finished:boolean;timers:ReturnType<typeof setTimeout>[];
};
// A reply that ended without saving anything, kept for a while so a client that lost the connection can still learn how it ended.
type Recent={storyId:string;terminal:GenerationEvent;settlement:GenerationSettlement;expires:number};
type Store={byRequest:Map<string,GenerationSession>;byStory:Map<string,GenerationSession>;recent?:Map<string,Recent>};
const globalSessions=globalThis as typeof globalThis&{textStudioGenerationSessions?:Store};
const store:Store=globalSessions.textStudioGenerationSessions??{byRequest:new Map(),byStory:new Map()};globalSessions.textStudioGenerationSessions=store;
// A store made by an older copy of this module (a dev server reload) has no list of recent outcomes yet.
const recent=store.recent??=new Map<string,Recent>();

const encoder=new TextEncoder();
export const encodeGenerationEvent=(event:unknown)=>encoder.encode(`data: ${JSON.stringify(event)}\n\n`);
// A proxy such as Cloudflare drops a request that sends nothing for 100 seconds, and a client can only tell a dead connection from
// a quiet one if something arrives; so every stream gets a comment every 15 seconds, which event readers skip.
const KEEP_ALIVE=encoder.encode(": keep-alive\n\n"),KEEP_ALIVE_MS=15_000;
const RECENT_MS=10*60_000,RECENT_LIMIT=50,FORCE_FINISH_MS=30_000;
// The longest a reply may run before it is stopped as if Stop were pressed, keeping its text: generous, for a slow local model
// writing a long reply. A reply now goes on when its client disconnects, so without a limit a stuck one would hold the story.
export function generationMaxMs(){const value=Number(process.env.TEXTSTUDIO_GENERATION_MAX_MS);return Number.isFinite(value)&&value>0?value:15*60_000;}
// Server timers must not keep a test run (or a shutting-down server) alive.
const unref=<T,>(timer:T)=>{(timer as {unref?:()=>void}).unref?.();return timer;};

export function hasActiveGeneration(storyId:string){return store.byStory.has(storyId);}
export function activeGeneration(storyId:string){const session=store.byStory.get(storyId);return session?{requestId:session.requestId,startedAt:session.startedAt}:null;}
export function runningGeneration(requestId:string){return store.byRequest.get(requestId)??null;}
export function recentGeneration(requestId:string){const entry=recent.get(requestId);if(entry&&entry.expires<Date.now()){recent.delete(requestId);return null;}return entry??null;}
export function generationSession(storyId:string,requestId:string){const session=store.byRequest.get(requestId);return session?.storyId===storyId?session:null;}

export function beginGeneration(storyId:string,requestId:string){
 const request=store.byRequest.get(requestId);if(request)throw new Error(request.storyId===storyId?"GENERATION_IN_PROGRESS":"REQUEST_ID_CONFLICT");if(store.byStory.has(storyId))throw new Error("GENERATION_IN_PROGRESS");
 const controller=new AbortController(),deferred=Promise.withResolvers<GenerationSettlement>();
 const session:GenerationSession={storyId,requestId,controller,stopped:false,stopReason:null,promise:deferred.promise,settle:deferred.resolve,startedAt:Date.now(),meta:null,baseDocument:null,text:"",tool:null,terminal:null,subscribers:new Set(),finished:false,timers:[]};
 store.byRequest.set(requestId,session);store.byStory.set(storyId,session);
 // Past the limit the reply is stopped like Stop, keeping its text. One stuck where it can't be stopped is ended by force soon after,
 // so the story is never left locked.
 const max=generationMaxMs();
 session.timers.push(unref(setTimeout(()=>{if(session.finished)return;session.stopped=true;session.stopReason??="timeout";controller.abort(new DOMException("Timed out","AbortError"));},max)));
 session.timers.push(unref(setTimeout(()=>{if(session.finished)return;const message="The reply took too long and was stopped";emitGeneration(session,{type:"error",code:"GENERATION_TIMEOUT",message,partialText:session.text||undefined});finishGeneration(session,{status:"failed",message,value:session.text||undefined});},max+FORCE_FINISH_MS)));
 return session;
}

// Sends an event to every client watching the reply and remembers what an attaching client will need. Never throws: a client that
// went away is only dropped, and the reply goes on.
export function emitGeneration(session:GenerationSession,event:GenerationEvent){
 if(session.finished)return;
 if(event.type==="meta")session.meta=event;
 else if(event.type==="delta"){if(typeof event.text==="string")session.text+=event.text;session.tool=null;}
 else if(event.type==="tool")session.tool=event;
 else if(event.type==="done"||event.type==="error")session.terminal=event;
 const chunk=encodeGenerationEvent(event);
 for(const subscriber of [...session.subscribers]){try{subscriber.send(chunk);}catch{session.subscribers.delete(subscriber);}}
}

// The stream a client reads. A client attaching to a reply already under way first gets what it missed, in the same step as it
// starts listening, so nothing is lost or sent twice: the meta event with the text the reply streams onto, all of the reply so far
// in one delta, and a tool call still running. A finished reply sends its final event and closes.
export function subscribeGeneration(session:GenerationSession,{attached}:{attached:boolean}){
 let subscriber:Subscriber|null=null,keepAlive:ReturnType<typeof setInterval>|null=null;
 const detach=()=>{if(keepAlive)clearInterval(keepAlive);keepAlive=null;if(subscriber)session.subscribers.delete(subscriber);subscriber=null;};
 return new ReadableStream<Uint8Array>({
  start(controller){
   if(attached){
    if(session.meta)controller.enqueue(encodeGenerationEvent({...session.meta,attached:true,baseDocument:session.baseDocument}));
    if(session.text)controller.enqueue(encodeGenerationEvent({type:"delta",text:session.text,replay:true}));
    if(session.tool)controller.enqueue(encodeGenerationEvent(session.tool));
   }
   if(session.finished){if(session.terminal)controller.enqueue(encodeGenerationEvent(session.terminal));controller.close();return;}
   subscriber={send:(chunk)=>controller.enqueue(chunk),close:()=>{detach();try{controller.close();}catch{/* already closed */}}};
   session.subscribers.add(subscriber);
   keepAlive=unref(setInterval(()=>{try{controller.enqueue(KEEP_ALIVE);}catch{detach();}},KEEP_ALIVE_MS));
  },
  cancel(){detach();},
 });
}

export async function stopGeneration(storyId:string,requestId:string){const session=generationSession(storyId,requestId);if(!session)return null;session.stopped=true;session.stopReason??="user";session.controller.abort(new DOMException("Stopped","AbortError"));return session.promise;}

// Ends the reply: settles it for Stop, unlocks the story, remembers an outcome nothing was saved for, then closes every client's
// stream after its final event.
export function finishGeneration(session:GenerationSession,result:GenerationSettlement){
 if(session.finished)return;
 if(!session.terminal)emitGeneration(session,{type:"error",code:"GENERATION_FAILED",message:result.message??"Generation ended unexpectedly",partialText:session.text||undefined});
 session.finished=true;
 for(const timer of session.timers)clearTimeout(timer);session.timers.length=0;
 session.settle(result);
 store.byRequest.delete(session.requestId);if(store.byStory.get(session.storyId)===session)store.byStory.delete(session.storyId);
 if(session.terminal?.type==="error"){
  const now=Date.now();for(const [key,entry] of recent)if(entry.expires<now)recent.delete(key);
  while(recent.size>=RECENT_LIMIT){const oldest=recent.keys().next().value;if(oldest===undefined)break;recent.delete(oldest);}
  recent.set(session.requestId,{storyId:session.storyId,terminal:session.terminal,settlement:result,expires:now+RECENT_MS});
 }
 for(const subscriber of [...session.subscribers])subscriber.close();
 session.subscribers.clear();
}
