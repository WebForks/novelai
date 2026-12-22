export type FrameScheduler={request:(callback:(time:number)=>void)=>number;cancel:(id:number)=>void;now:()=>number};
export type ResponsePresenter={push:(text:string)=>void;finish:()=>Promise<void>;cancel:()=>void;queuedCharacters:()=>number};
const browserScheduler:FrameScheduler={request:(callback)=>requestAnimationFrame(callback),cancel:(id)=>cancelAnimationFrame(id),now:()=>performance.now()};

export function createResponsePresenter({delayMs,onText,maxQueuedCharacters=65_536,scheduler=browserScheduler}:{delayMs:number;onText:(text:string)=>void;maxQueuedCharacters?:number;scheduler?:FrameScheduler}):ResponsePresenter{
 const queue:string[]=[];let queued=0,frame:number|null=null,last=scheduler.now(),cancelled=false,finishResolvers:Array<()=>void>=[];
 const settle=()=>{if(!queue.length&&finishResolvers.length){const resolvers=finishResolvers;finishResolvers=[];for(const resolve of resolvers)resolve()}};
 const flushOverflow=()=>{while(queued>maxQueuedCharacters&&queue.length){const text=queue.shift()!;queued-=text.length;onText(text)}};
 const pump=(time:number)=>{frame=null;if(cancelled)return;if(delayMs<=0){while(queue.length){const text=queue.shift()!;queued-=text.length;onText(text)}}else{const count=Math.floor((time-last)/delayMs);for(let index=0;index<count&&queue.length;index++){const text=queue.shift()!;queued-=text.length;onText(text)}if(count>0)last=queue.length?last+count*delayMs:time}settle();if(queue.length)frame=scheduler.request(pump)};
 const schedule=()=>{if(frame===null&&!cancelled)frame=scheduler.request(pump)};
 return{
  push(text){if(cancelled||!text)return;if(!queue.length&&frame===null)last=scheduler.now();queue.push(text);queued+=text.length;flushOverflow();if(delayMs<=0)pump(scheduler.now());else schedule()},
  finish(){if(cancelled||!queue.length)return Promise.resolve();schedule();return new Promise<void>((resolve)=>{finishResolvers.push(resolve)})},
  cancel(){cancelled=true;if(frame!==null)scheduler.cancel(frame);frame=null;queue.length=0;queued=0;settle()},
  queuedCharacters:()=>queued,
 };
}
