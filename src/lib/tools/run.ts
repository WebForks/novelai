import type { WebSearchConfig } from "@/db/repositories/integrations";

const SYNODIC_DAYS=29.530588853,KNOWN_NEW_MOON=Date.UTC(2000,0,6,18,14),DAY_MS=86_400_000,RESULT_CHARS=4_000,SEARCH_TIMEOUT_MS=15_000;
const PHASES:Array<[number,string]>=[[1.84566,"new moon"],[5.53699,"waxing crescent"],[9.22831,"first quarter"],[12.91963,"waxing gibbous"],[16.61096,"full moon"],[20.30228,"waning gibbous"],[23.99361,"last quarter"],[27.68493,"waning crescent"],[SYNODIC_DAYS,"new moon"]];
// Approximate dates; they drift by a day at most across years.
const SEASONS:Array<[number,number,string]>=[[2,20,"March equinox"],[5,21,"June solstice"],[8,22,"September equinox"],[11,21,"December solstice"]];

export function moonPhase(at:Date){const age=(((at.getTime()-KNOWN_NEW_MOON)/DAY_MS)%SYNODIC_DAYS+SYNODIC_DAYS)%SYNODIC_DAYS;return{name:PHASES.find(([limit])=>age<limit)![1],illumination:Math.round((1-Math.cos(2*Math.PI*age/SYNODIC_DAYS))/2*100)}}
function nearestSeason(at:Date){
 const candidates=[-1,0,1].flatMap((offset)=>SEASONS.map(([month,day,name])=>({name,date:new Date(at.getFullYear()+offset,month,day)})));
 const nearest=candidates.reduce((best,item)=>Math.abs(item.date.getTime()-at.getTime())<Math.abs(best.date.getTime()-at.getTime())?item:best),days=Math.round((nearest.date.getTime()-at.getTime())/DAY_MS);
 return`${nearest.name} ${days===0?"is today":days>0?`in ${days} day${days===1?"":"s"}`:`was ${-days} day${days===-1?"":"s"} ago`}`;
}
// Nothing here says where the machine is: no time zone name, location, or host details.
export function systemInfo(modelName:string,at=new Date()){
 const moon=moonPhase(at);
 return[`Local date and time: ${at.toLocaleString("en-US",{weekday:"long",year:"numeric",month:"long",day:"numeric",hour:"numeric",minute:"2-digit"})}`,`Moon: ${moon.name}, ${moon.illumination}% illuminated`,`Season: the ${nearestSeason(at)}`,`You are running as: ${modelName}`].join("\n");
}

type SearchResult={title:string;url:string;text:string};
const PROVIDER_NAMES={brave:"Brave",tavily:"Tavily",exa:"Exa"};
// Brave snippets carry <strong> highlighting and HTML entities.
const plainText=(html:string)=>html.replace(/<[^>]*>/g,"").replace(/&quot;/g,'"').replace(/&#0?39;/g,"'").replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&amp;/g,"&");
async function searchResults(config:WebSearchConfig,query:string,signal:AbortSignal):Promise<SearchResult[]>{
 const timeout=AbortSignal.any([signal,AbortSignal.timeout(SEARCH_TIMEOUT_MS)]);
 if(config.provider==="brave"){
  const url=new URL("https://api.search.brave.com/res/v1/web/search");url.search=new URLSearchParams({q:query,count:"5",safesearch:"off"}).toString();
  const response=await fetch(url,{signal:timeout,headers:{accept:"application/json","X-Subscription-Token":config.apiKey}});
  if(!response.ok)throw new Error(`Brave returned HTTP ${response.status}`);
  const value=await response.json() as {web?:{results?:Array<Record<string,unknown>>}};
  return(value.web?.results??[]).map((item)=>({title:plainText(String(item.title??"")),url:String(item.url??""),text:plainText(String(item.description??""))}));
 }
 const response=config.provider==="tavily"
  ?await fetch("https://api.tavily.com/search",{method:"POST",signal:timeout,headers:{"content-type":"application/json",Authorization:`Bearer ${config.apiKey}`},body:JSON.stringify({query,max_results:5,search_depth:"basic"})})
  :await fetch("https://api.exa.ai/search",{method:"POST",signal:timeout,headers:{"content-type":"application/json","x-api-key":config.apiKey},body:JSON.stringify({query,numResults:5,contents:{text:{maxCharacters:800}}})});
 if(!response.ok)throw new Error(`${PROVIDER_NAMES[config.provider]} returned HTTP ${response.status}`);
 const value=await response.json() as {results?:Array<Record<string,unknown>>};
 return(value.results??[]).map((item)=>({title:String(item.title??""),url:String(item.url??""),text:String(item.content??item.text??"")}));
}
export async function webSearch(config:WebSearchConfig|null,query:string,signal:AbortSignal){
 if(!query)return"Web search failed: the search query was empty.";
 if(!config)return"Web search failed: no web search key is configured.";
 try{
  const results=await searchResults(config,query,signal);
  if(!results.length)return`No web results for "${query}".`;
  return results.map((result,index)=>`${index+1}. ${result.title} (${result.url})\n${result.text.replace(/\s+/g," ").trim()}`).join("\n\n").slice(0,RESULT_CHARS);
 }catch(cause){if(signal.aborted)throw cause;return`Web search failed: ${cause instanceof Error?cause.message:"unknown error"}.`}
}
