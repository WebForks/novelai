import type { LoreActivationTrace, LoreCategory, LoreCondition, LoreEntry } from "@/domain/models";

// searchRange, when set, replaces each entry's own range. stickyIds are entries a key activated in recent sends; they stay active even without a match.
export type ActivationInput = { storyText: string; memoryText: string; authorsNoteText: string; modelId: string; mode: string; currentStep: number; activationSeed?: number; searchRange?: number; stickyIds?: ReadonlySet<string> };

export function seedFromString(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
  return hash >>> 0;
}
function randomSource(seed: number) {
  let value = seed || 1;
  return () => {
    value = (value * 1664525 + 1013904223) >>> 0;
    return value / 4294967296;
  };
}
const recentSlice = (text: string, range: number) => (range > 0 ? text.slice(-range) : "");
function keyMatches(key: string, text: string) {
  if (!key) return false;
  if (key.startsWith("/") && key.lastIndexOf("/") > 0) {
    const end = key.lastIndexOf("/"), flags = key.slice(end + 1);
    if (!/^[ismu]*$/.test(flags)) return false;
    try { return new RegExp(key.slice(1, end), flags).test(text); } catch { return false; }
  }
  return text.toLocaleLowerCase().includes(key.toLocaleLowerCase());
}
function keyOffset(key:string,text:string):{offset:number;text:string}|null{
  if(!key)return null;
  if(key.startsWith("/")&&key.lastIndexOf("/")>0){const end=key.lastIndexOf("/"),flags=key.slice(end+1);if(!/^[ismu]*$/.test(flags))return null;try{const regex=new RegExp(key.slice(1,end),flags.includes("g")?flags:`${flags}g`);let found:RegExpExecArray|null,last:RegExpExecArray|null=null;while((found=regex.exec(text))){last=found;if(found[0]===""){const code=text.codePointAt(regex.lastIndex);regex.lastIndex+=code!==undefined&&code>0xffff?2:1}}return last?{offset:last.index,text:last[0]}:null}catch{return null}}
  const offset=text.toLocaleLowerCase().lastIndexOf(key.toLocaleLowerCase());return offset<0?null:{offset,text:text.slice(offset,offset+key.length)};
}
function splitCompoundKey(key:string):string[]{
  const parts:string[]=[];
  let start=0,index=0;
  while(index<key.length){
    while(index<key.length&&/\s/.test(key[index]))index+=1;
    if(index<key.length&&key[index]==="/"){
      let cursor=index+1,inClass=false,escaped=false,closing=-1;
      while(cursor<key.length){
        const ch=key[cursor];
        if(escaped){escaped=false;cursor+=1;continue}
        if(ch==="\\"){escaped=true;cursor+=1;continue}
        if(ch==="[")inClass=true;
        else if(ch==="]")inClass=false;
        else if(ch==="/"&&!inClass){closing=cursor;break}
        cursor+=1;
      }
      if(closing>index){
        let tail=closing+1;
        while(tail<key.length&&/[ismu]/.test(key[tail]))tail+=1;
        let next=tail;
        while(next<key.length&&/\s/.test(key[next]))next+=1;
        if(next===key.length||key[next]==="&"){
          parts.push(key.slice(start,next).trim());
          if(next===key.length)return parts;
          start=next+1;
          index=start;
          continue;
        }
      }
    }
    const amp=key.indexOf("&",index);
    if(amp<0){parts.push(key.slice(start).trim());return parts}
    parts.push(key.slice(start,amp).trim());
    start=amp+1;
    index=start;
  }
  parts.push(key.slice(start).trim());
  return parts;
}
function compoundKeyMatches(key:string,text:string){const parts=splitCompoundKey(key);return parts.length>0&&parts.every((part)=>Boolean(part)&&keyMatches(part,text))}
function compoundKeyMatch(key:string,text:string){const parts=splitCompoundKey(key);if(!parts.length||parts.some((part)=>!part))return null;const matches=parts.map((part)=>keyOffset(part,text));if(matches.some((match)=>!match))return null;const latest=matches.reduce((left,right)=>right!.offset>left!.offset?right:left)!;return{key,offset:latest.offset,text:latest.text}}
function hasNegation(condition:LoreCondition|undefined):boolean{
  if(!condition)return false;
  if(condition.type==="not")return true;
  if(condition.type==="and"||condition.type==="or")return Array.isArray(condition.children)&&condition.children.some((child)=>hasNegation(child as LoreCondition|undefined));
  return false;
}
function compare(left: unknown, right: unknown, operator: string) {
  if (operator === "=") return left === right;
  if (operator === "!=") return left !== right;
  if (typeof left === "number" && typeof right === "number") return operator === "<" ? left < right : operator === "<=" ? left <= right : operator === ">" ? left > right : left >= right;
  const a = String(left), b = String(right);
  return operator === "equals" ? a === b : operator === "includes" ? a.includes(b) : operator === "startsWith" || operator === "startswith" ? a.startsWith(b) : a.endsWith(b);
}
function unwrap(value: unknown): unknown {
  if (value && typeof value === "object" && "value" in value) return value.value;
  return value;
}

export function activateLore(entries: LoreEntry[], categories: LoreCategory[], input: ActivationInput): { activeEntries: LoreEntry[]; traces: LoreActivationTrace[]; keyActivatedIds: string[] } {
  const categoryById = new Map(categories.map((category) => [category.id, category]));
  const active=new Set<string>(),stickyOnly=new Set<string>();
  const rangeOf=(entry:LoreEntry)=>input.searchRange??entry.searchRange;
  const randomMemo=new Map<string,boolean>();
  const numericVariables = (): Record<string, number> => ({ currentStep: input.currentStep, paragraphCount: input.storyText ? input.storyText.split("\n").filter((line) => line.trim()).length : 0, characterCount: input.storyText.length });
  const stringVariables = (): Record<string, string> => ({ storyText: input.storyText, memoryText: input.memoryText, authorsNoteText: input.authorsNoteText });
  const activeText = (excludeId?: string) => entries.filter((entry) => active.has(entry.id) && entry.id !== excludeId).map((entry) => entry.text).join("\n");
  const conditionMatches = (condition: LoreCondition | undefined,entryId="",path="0"): boolean => {
    if (!condition) return false;
    if (condition.type === "true") return true;
    if (condition.type === "key") {
      const sources = Array.isArray(condition.in) ? condition.in : ["story"];
      const range = typeof condition.range === "number" ? Math.max(0, condition.range) : 4_000;
      const values: Record<string, string> = { story: recentSlice(input.storyText, range), memory: input.memoryText, authorsnote: input.authorsNoteText, lore: activeText(entryId) };
      return sources.some((source) => keyMatches(String(condition.key ?? ""), Object.hasOwn(values, source) ? values[source] : ""));
    }
    if (condition.type === "lore") return typeof condition.entryId === "string" && active.has(condition.entryId);
    if (condition.type === "model") return !condition.model || String(condition.model) === input.modelId;
    if (condition.type === "storymode") return condition.mode === (input.mode === "text-adventure" ? "adventure" : "story");
    if (condition.type === "random") {const key=`${entryId}:${path}`;if(!randomMemo.has(key))randomMemo.set(key,randomSource(seedFromString(`${input.activationSeed??1}:${key}`))()*100<Math.max(0,Math.min(100,Number(condition.chance??0))));return randomMemo.get(key)!}
    if (condition.type === "equation") {
      const variables = numericVariables();
      let result = 0;
      for (const [index, term] of (Array.isArray(condition.terms) ? condition.terms : []).entries()) {
        if (!term || typeof term !== "object") continue;
        const value = unwrap("value" in term ? term.value : 0);
        const key = String(value);
        const number = typeof value === "number" ? value : Object.hasOwn(variables, key) ? variables[key] : (Number(value) || 0);
        const operator = index === 0 ? "+" : String("operator" in term ? term.operator ?? "+" : "+");
        result = operator === "-" ? result - number : operator === "*" ? result * number : operator === "/" ? result / number : result + number;
      }
      const targetValue = unwrap(condition.target);
      const targetKey = String(targetValue);
      const target = typeof targetValue === "number" ? targetValue : Object.hasOwn(variables, targetKey) ? variables[targetKey] : (Number(targetValue) || 0);
      return compare(result, target, String(condition.comparison ?? "="));
    }
    if (condition.type === "string") {
      const variables = stringVariables();
      const leftKey = String(condition.left ?? ""), rightKey = String(condition.right ?? "");
      const left = Object.hasOwn(variables, leftKey) ? variables[leftKey] : leftKey;
      const right = Object.hasOwn(variables, rightKey) ? variables[rightKey] : rightKey;
      return compare(left, right, String(condition.comparison ?? "equals"));
    }
    if (condition.type === "and") return Array.isArray(condition.children) && condition.children.every((child,index) => conditionMatches(child as LoreCondition,entryId,`${path}.${index}`));
    if (condition.type === "or") return Array.isArray(condition.children) && condition.children.some((child,index) => conditionMatches(child as LoreCondition,entryId,`${path}.${index}`));
    if (condition.type === "not") return !conditionMatches(condition.condition as LoreCondition | undefined,entryId,`${path}.not`);
    return false;
  };
  const isEligible = (entry: LoreEntry) => entry.enabled && !(entry.categoryId && categoryById.get(entry.categoryId)?.enabled === false);
  const runPositivePasses = () => {
    for (let pass = 0; pass <= entries.length; pass += 1) {
      let changed = false;
      for (const entry of entries) {
        if (active.has(entry.id) || !isEligible(entry)) continue;
        const recentStory = recentSlice(input.storyText, rangeOf(entry));
        const searchable = entry.cascadeActivation ? `${recentStory}\n${input.memoryText}\n${input.authorsNoteText}\n${activeText(entry.id)}` : recentStory;
        const keyMatch = entry.keys.some((key) => compoundKeyMatches(key, searchable));
        const positiveMatch = entry.conditions.some((condition, index) => !hasNegation(condition) && conditionMatches(condition, entry.id, String(index)));
        if (entry.alwaysOn || keyMatch || positiveMatch) { active.add(entry.id); changed = true; }
      }
      if (!changed) break;
    }
  };
  // Phase 1: activate all monotonic/positive entries (alwaysOn, keys, non-negated conditions, and their cascades) to fixed point.
  runPositivePasses();
  // Phase 2: evaluate entries with negated conditions against the settled active set, re-running positive cascades and dropping negated activations invalidated by later passes.
  const negatedOnly = new Set<string>();
  for (let pass = 0; pass <= entries.length; pass += 1) {
    let changed = false;
    for (const entry of entries) {
      if (!isEligible(entry) || !entry.conditions.some((condition) => hasNegation(condition))) continue;
      if (active.has(entry.id) && !negatedOnly.has(entry.id)) continue;
      const matches = entry.conditions.some((condition, index) => hasNegation(condition) && conditionMatches(condition, entry.id, String(index)));
      if (matches && !active.has(entry.id)) { active.add(entry.id); negatedOnly.add(entry.id); changed = true; }
      else if (!matches && negatedOnly.has(entry.id)) { active.delete(entry.id); negatedOnly.delete(entry.id); changed = true; }
    }
    if (!changed) break;
    runPositivePasses();
  }
  // Sticky entries come after normal activation so that an entry only counts as sticky when nothing else would have activated it.
  if(input.stickyIds?.size){
    let added=false;
    for(const entry of entries)if(!active.has(entry.id)&&isEligible(entry)&&entry.keys.length&&input.stickyIds.has(entry.id)){active.add(entry.id);stickyOnly.add(entry.id);added=true}
    // Cascading entries can be keyed by a sticky entry's text; they stay sticky-only so mutually cascading entries cannot ping-pong forever.
    for(let pass=0;added&&pass<=entries.length;pass+=1){
      added=false;
      for(const entry of entries){
        if(active.has(entry.id)||!isEligible(entry)||!entry.cascadeActivation)continue;
        const searchable=`${recentSlice(input.storyText,rangeOf(entry))}\n${input.memoryText}\n${input.authorsNoteText}\n${activeText(entry.id)}`;
        if(entry.keys.some((key)=>compoundKeyMatches(key,searchable))){active.add(entry.id);stickyOnly.add(entry.id);added=true}
      }
    }
  }
  const traces = entries.map((entry): LoreActivationTrace => {
    const categoryDisabled = Boolean(entry.categoryId && categoryById.get(entry.categoryId)?.enabled === false);
    const isActive = active.has(entry.id);
    const recentStory = recentSlice(input.storyText, rangeOf(entry));
    const searchable = entry.cascadeActivation ? `${recentStory}\n${input.memoryText}\n${input.authorsNoteText}\n${activeText(entry.id)}` : recentStory;
    const matched=entry.keys.map((key)=>compoundKeyMatch(key,searchable)).find(Boolean)??undefined;
    const storyMatched=entry.keys.map((key)=>compoundKeyMatch(key,recentStory)).find(Boolean)??undefined;
    const reason = !entry.enabled ? "disabled" : categoryDisabled ? "category disabled" : entry.alwaysOn ? "always on" : stickyOnly.has(entry.id) ? "sticky" : matched && isActive ? "activation key" : isActive ? "advanced conditions true" : "no match";
    return { entryId: entry.id, name: entry.name, hidden: entry.hidden, active: isActive, activationReason: reason,matchedKey:storyMatched?.key,matchedText:storyMatched?.text,matchedOffset:storyMatched?input.storyText.length-recentStory.length+storyMatched.offset:undefined };
  });
  return { activeEntries: entries.filter((entry) => active.has(entry.id)), traces, keyActivatedIds: traces.filter((trace) => trace.activationReason === "activation key").map((trace) => trace.entryId) };
}
