import {NextRequest,NextResponse} from "next/server";
import {buildNativeStory,nativeStoryParts} from "@/lib/import-export/native-story";
import {documentText} from "@/lib/editor/history";
const FORMATS=["native","text","scenario"] as const;
export async function GET(request:NextRequest,{params}:{params:Promise<{storyId:string}>}){try{
 const storyId=(await params).storyId,requested=request.nextUrl.searchParams.get("format")??"native",format=FORMATS.find((item)=>item===requested);
 if(!format)return NextResponse.json({error:"Unsupported export format"},{status:400});
 // Plain text and scenarios leave the history out, so they skip reading it: a long story's full history takes seconds and gigabytes to export.
 const parts=nativeStoryParts(storyId,{includeHidden:format==="native"});
 const safeFilename=parts.story.title.toWellFormed().replace(/[\\/:*?\"<>|]/g,"_")||"story";
 const headers={"content-disposition":`attachment; filename*=UTF-8''${encodeURIComponent(safeFilename)}.${format==="text"?"txt":format==="scenario"?"scenario.json":"story.json"}`};
 if(format==="text")return new Response(documentText(parts.document,{forContext:true}),{headers:{...headers,"content-type":"text/plain; charset=utf-8"}});
 if(format==="scenario")return NextResponse.json({format:"text-studio-scenario",version:1,story:{...parts.story,currentNodeId:undefined,initialNodeId:undefined,hasGenerated:false},document:parts.document,lorebook:parts.lorebook,preset:parts.preset},{headers});
 return NextResponse.json(buildNativeStory(storyId,parts),{headers});
}catch(cause){const message=cause instanceof Error?cause.message:"Could not export story";return NextResponse.json({error:message},{status:message==="Story not found"?404:400})}}
