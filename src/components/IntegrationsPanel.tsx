"use client";

import { useEffect, useState } from "react";

type Provider="brave"|"tavily"|"exa";
const PROVIDER_NAMES:Record<Provider,string>={brave:"Brave",tavily:"Tavily",exa:"Exa"};
type Status={webSearch:{provider:Provider|null;configured:boolean}};

export function IntegrationsPanel(){
  const [status,setStatus]=useState<Status|null>(null),[provider,setProvider]=useState<Provider>("brave"),[apiKey,setApiKey]=useState(""),[message,setMessage]=useState(""),[error,setError]=useState(""),[pending,setPending]=useState(false);
  useEffect(()=>{void fetch("/api/settings/integrations").then((response)=>response.json()).then((value:Status)=>{setStatus(value);if(value.webSearch.provider)setProvider(value.webSearch.provider)}).catch(()=>setError("Could not load integrations"))},[]);
  const save=async(body:unknown)=>{setPending(true);setError("");setMessage("");try{const response=await fetch("/api/settings/integrations",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify(body)}),value=await response.json() as Status&{error?:string};if(!response.ok)throw new Error(value.error||"Could not save");setStatus(value);setApiKey("");setMessage(value.webSearch.configured?"Web search key saved.":"Web search key removed.");window.dispatchEvent(new Event("text-studio-integrations"))}catch(cause){setError(cause instanceof Error?cause.message:"Could not save")}finally{setPending(false)}};
  const configured=status?.webSearch.configured??false,keySaved=configured&&status?.webSearch.provider===provider;
  return <div className="settings-panel"><header><h2>Integrations</h2><p>Services the AI&rsquo;s tools can call. Keys stay on this machine and are never sent to the browser.</p></header>
    <label className="settings-select-row"><span><strong>Web search provider</strong><small>{configured&&status?.webSearch.provider?`A ${PROVIDER_NAMES[status.webSearch.provider]} key is saved.`:"Get a key at api-dashboard.search.brave.com, app.tavily.com, or dashboard.exa.ai."}{provider==="brave"&&" Brave searches with SafeSearch off."}</small></span><select value={provider} onChange={(event)=>setProvider(event.target.value as Provider)}><option value="brave">Brave</option><option value="tavily">Tavily</option><option value="exa">Exa</option></select></label>
    <label className="settings-select-row"><span><strong>API key</strong><small>{keySaved?"Leave empty to keep the saved key.":"Required for the Web search tool."}</small></span><input type="password" autoComplete="off" value={apiKey} placeholder={keySaved?"••••••••":"Paste your API key"} onChange={(event)=>setApiKey(event.target.value)}/></label>
    <div className="action-dialog-actions"><button className="action-dialog-confirm" disabled={pending||(!keySaved&&!apiKey.trim())} onClick={()=>void save({webSearch:{provider,...(apiKey.trim()?{apiKey:apiKey.trim()}:{})}})}>Save</button>{configured&&<button className="action-dialog-cancel" disabled={pending} onClick={()=>void save({webSearch:null})}>Remove key</button>}</div>
    {message&&<p role="status">{message}</p>}{error&&<p className="action-dialog-error" role="alert">{error}</p>}
  </div>;
}
