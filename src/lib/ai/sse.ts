export type SseRecord={event?:string;data:string;id?:string};

export async function* readSseEvents(source:ReadableStream<Uint8Array>,signal?:AbortSignal,options?:{strict?:boolean}):AsyncGenerator<SseRecord>{
 const reader=source.getReader(),decoder=new TextDecoder();let buffer="",data:string[]=[],event:string|undefined,id:string|undefined;
 const consume=(line:string)=>{if(line===""){if(data.length===0){event=undefined;id=undefined;return null}const record:SseRecord={data:data.join("\n")};if(event)record.event=event;if(id)record.id=id;data=[];event=undefined;id=undefined;return record}if(line.startsWith(":"))return null;const separator=line.indexOf(":"),field=separator<0?line:line.slice(0,separator),value=separator<0?"":line.slice(separator+1).replace(/^ /,"");if(field==="data")data.push(value);else if(field==="event")event=value;else if(field==="id")id=value;return null};
 try{
  let done=false;
  while(!done){if(signal?.aborted)throw signal.reason??new DOMException("Aborted","AbortError");const next=await reader.read();done=next.done;buffer+=decoder.decode(next.value??new Uint8Array(),{stream:!done});
   while(buffer.length){const newline=buffer.search(/[\r\n]/);if(newline<0)break;if(buffer[newline]==="\r"&&newline===buffer.length-1&&!done)break;const width=buffer[newline]==="\r"&&buffer[newline+1]==="\n"?2:1,line=buffer.slice(0,newline);buffer=buffer.slice(newline+width);const record=consume(line);if(record)yield record;}
  }
  if(!options?.strict){if(buffer){const record=consume(buffer);if(record)yield record;buffer="";}const final=consume("");if(final)yield final;}
 }finally{try{await reader.cancel()}catch{}reader.releaseLock()}
}
