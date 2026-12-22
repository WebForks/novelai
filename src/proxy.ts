import { NextRequest, NextResponse } from "next/server";

const LOOPBACK_HOSTS=new Set(["127.0.0.1","localhost","[::1]"]);
const ALLOWED_HOSTS=new Set([...LOOPBACK_HOSTS,...(process.env.TEXTSTUDIO_ALLOWED_HOSTS??"").split(",").map((host)=>host.trim().replace(/:\d+$/,"").toLowerCase()).filter(Boolean)]);
function matchesRequestOrigin(value:string,request:NextRequest){
  try{const supplied=new URL(value),requestUrl=new URL(request.url),host=request.headers.get("host"),expected=host?new URL(`${requestUrl.protocol}//${host}`):requestUrl;return supplied.origin===expected.origin||(supplied.protocol===expected.protocol&&supplied.port===expected.port&&LOOPBACK_HOSTS.has(supplied.hostname.toLowerCase())&&LOOPBACK_HOSTS.has(expected.hostname.toLowerCase()))}catch{return false}
}
function isSameOrigin(request:NextRequest){
  const origin=request.headers.get("origin");
  if(origin)return matchesRequestOrigin(origin,request);
  const referer=request.headers.get("referer");
  return Boolean(referer&&matchesRequestOrigin(referer,request));
}
export function proxy(request:NextRequest){
  // Pages render story data on the server too, so the Host check guards them against DNS rebinding as well as the API.
  const api=request.nextUrl.pathname.startsWith("/api/");
  const host=(request.headers.get("host")?.replace(/:\d+$/,"")??request.nextUrl.hostname).toLowerCase();
  if(!ALLOWED_HOSTS.has(host))return api?NextResponse.json({error:"Text Studio API host is not allowed"},{status:403}):new NextResponse("Text Studio host is not allowed",{status:403});
  if(!api)return NextResponse.next();
  const fetchSite=request.headers.get("sec-fetch-site");
  if(fetchSite==="cross-site")return NextResponse.json({error:"Cross-site API requests are forbidden"},{status:403});
  if(request.method!=="GET"&&request.method!=="HEAD"){
    if(!isSameOrigin(request))return NextResponse.json({error:"Same-origin mutation required"},{status:403});
    const contentType=request.headers.get("content-type")?.toLowerCase()??"";
    const fileImport=request.nextUrl.pathname==="/api/stories/import"&&contentType.startsWith("multipart/form-data");
    const emptyDelete=request.method==="DELETE"&&!contentType&&(!request.headers.get("content-length")||request.headers.get("content-length")==="0")&&!request.headers.get("transfer-encoding");
    if(!contentType.startsWith("application/json")&&!fileImport&&!emptyDelete)return NextResponse.json({error:"Mutations require JSON, except the story import upload"},{status:415});
  }
  return NextResponse.next();
}
// Build assets carry no story data; everything else, pages included, passes the Host check.
export const config={matcher:"/((?!_next/static|favicon.ico).*)"};
