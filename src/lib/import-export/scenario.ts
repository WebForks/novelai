export type ScenarioVariable={code:string;label:string;defaultValue:string};
const definition=/%\{([A-Za-z_][\w-]*)(?::([^}=]*))?(?:=([^}]*))?\}/g,substitution=/\$\{([A-Za-z_][\w-]*)\}/g;
function strings(value:unknown,result:string[]=[]):string[]{if(typeof value==="string")result.push(value);else if(Array.isArray(value))for(const item of value)strings(item,result);else if(value&&typeof value==="object")for(const[key,item]of Object.entries(value))if(key!=="userScripts")strings(item,result);return result}
export function scenarioVariables(value:unknown){const found=new Map<string,ScenarioVariable>();for(const text of strings(value))for(const match of text.matchAll(definition)){const item={code:match[1],label:(match[2]??"").trim()||match[1],defaultValue:match[3]??""};if(found.has(item.code))throw new Error(`Duplicate scenario definition: ${item.code}`);found.set(item.code,item)}return[...found.values()]}
export function applyScenarioVariables<T>(value:T,values:Record<string,string>,keepPlaceholders:boolean):T{
 const visit=(item:unknown):unknown=>{
  if(typeof item==="string")return item.replace(definition,"").replace(substitution,(whole,code:string)=>Object.hasOwn(values,code)?values[code]:keepPlaceholders?whole:`[Unresolved: ${code}]`);
  if(Array.isArray(item))return item.map(visit);
  if(item&&typeof item==="object"){
   const out:Record<string,unknown>={};
   for(const[key,child]of Object.entries(item))out[key]=key==="userScripts"?child:visit(child);
   if(typeof out.type==="string"&&Array.isArray(out.content)){
    const cleaned=out.content.filter((node)=>!(node&&typeof node==="object"&&(node as {type?:unknown;text?:unknown}).type==="text"&&(node as {text?:unknown}).text===""));
    if(cleaned.length)out.content=cleaned;else delete out.content;
   }
   return out;
  }
  return item;
 };
 return visit(value) as T;
}
