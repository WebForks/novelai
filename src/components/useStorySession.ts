"use client";
import { useCallback, useRef } from "react";

export function useStorySession(){
 const tail=useRef<Promise<unknown>>(Promise.resolve());
 const enqueue=useCallback(<T,>(mutation:()=>Promise<T>):Promise<T>=>{const queued=tail.current.then(mutation);tail.current=queued.catch(()=>undefined);return queued},[]);
 const flushPendingEdits=useCallback(async()=>{await tail.current},[]);
 return{enqueue,flushPendingEdits};
}
