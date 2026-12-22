"use client";
import { useEffect, useState } from "react";
import { CircleHelp, Plus } from "lucide-react";
import type { LoreCondition } from "@/domain/models";

const CONDITION_TYPES:[string,string][]=[["true","True"],["key","Keyword Match"],["lore","Lore Entry Active"],["model","AI Model"],["storymode","Story Mode"],["random","Random Chance"],["equation","Numeric Comparison"],["string","String Comparison"],["and","AND Group"],["or","OR Group"],["not","NOT"]];
const NUMBER_VARIABLES=["currentStep","paragraphCount","characterCount"];
const STRING_VARIABLES=["storyText","memoryText","authorsNoteText"];
const NUMERIC_OPERATORS:[string,string][]=[["=","="],["<","<"],[">",">"],["<=","≤"],[">=","≥"]];
const STRING_OPERATORS:[string,string][]=[["equals","equals"],["includes","includes"],["startswith","starts with"],["endswith","ends with"]];
const SEARCH_SOURCES:[string,string][]=[["story","Story Text"],["memory","Memory"],["authorsnote","Author's Note"],["lore","Active Lorebook Entries"]];
const TERM_OPERATORS=["+","-","*","/"];

type Catalog={providers:{id:string;label:string;configured:boolean;models:{id:string;label:string}[]}[]};
type EntryOption={id:string;name:string};

export function newCondition(type:string):LoreCondition{
  switch(type){
    case "key":return {type:"key",key:"",in:["story"],range:4000};
    case "lore":return {type:"lore",entryId:""};
    case "model":return {type:"model",model:""};
    case "storymode":return {type:"storymode",mode:"story"};
    case "random":return {type:"random",chance:50};
    case "equation":return {type:"equation",terms:[{value:0}],comparison:"=",target:0};
    case "string":return {type:"string",left:"",comparison:"equals",right:""};
    case "and":return {type:"and",children:[]};
    case "or":return {type:"or",children:[]};
    case "not":return {type:"not",condition:{type:"true"}};
    default:return {type:"true"};
  }
}
function isCondition(value:unknown):value is LoreCondition{return typeof value==="object"&&value!==null&&"type" in value&&typeof value.type==="string"}
function asCondition(value:unknown):LoreCondition{
  // Unknown-payload boundary: only accept objects tagged with a string type.
  return isCondition(value)?value:{type:"true"};
}
function asConditions(value:unknown):LoreCondition[]{return Array.isArray(value)?value.filter(isCondition):[]}

export function ConditionsEditor({conditions,entries,onChange}:{conditions:unknown;entries:EntryOption[];onChange:(next:LoreCondition[])=>void}){
  const [catalog,setCatalog]=useState<Catalog|null>(null);
  useEffect(()=>{void fetch("/api/ai/models").then(response=>response.json()).then((value:Catalog)=>setCatalog(value)).catch(()=>{/* select stays empty */})},[]);
  const models=(catalog?.providers??[]).filter(provider=>provider.configured).flatMap(provider=>provider.models), safeConditions=asConditions(conditions);
  return (
    <div className="lorebook-conditions">
      <div className="lorebook-section-head">
        <h3>Advanced Conditions <CircleHelp aria-label="Conditions control when this entry activates" /></h3>
        <button className="lorebook-add" onClick={()=>onChange([...safeConditions,newCondition("true")])}><Plus /> Add Condition</button>
      </div>
      {safeConditions.length===0
        ? <p className="lorebook-conditions-empty">No advanced conditions configured. Click &quot;Add Condition&quot; to create one.</p>
        : safeConditions.map((condition,index)=>(
          <ConditionRow key={index} condition={condition} entries={entries} models={models}
            onChange={next=>onChange(safeConditions.map((item,at)=>at===index?next:item))}
            onDelete={()=>onChange(safeConditions.filter((_,at)=>at!==index))} />
        ))}
      <p className="lorebook-conditions-note">Note: Multiple top-level conditions use OR logic. The entry will activate if any condition evaluates to true.</p>
    </div>
  );
}

function ConditionRow({condition,entries,models,onChange,onDelete}:{condition:LoreCondition;entries:EntryOption[];models:{id:string;label:string}[];onChange:(next:LoreCondition)=>void;onDelete:()=>void}){
  return (
    <div className="lorebook-condition">
      <div className="lorebook-condition-head">
        <select aria-label="Condition type" value={condition.type} onChange={event=>onChange(newCondition(event.target.value))}>
          {CONDITION_TYPES.map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </select>
        <button className="lorebook-icon-btn" aria-label="Delete condition" onClick={onDelete}><span aria-hidden="true">×</span></button>
      </div>
      <ConditionBody condition={condition} entries={entries} models={models} onChange={onChange} />
    </div>
  );
}

function ConditionBody({condition,entries,models,onChange}:{condition:LoreCondition;entries:EntryOption[];models:{id:string;label:string}[];onChange:(next:LoreCondition)=>void}){
  switch(condition.type){
    case "true":return null;
    case "key":return <KeyEditor condition={condition} onChange={onChange} />;
    case "lore":
      return (
        <label className="lorebook-field">
          <span>Lore Entry</span>
          <select aria-label="Lore entry" value={String(condition.entryId??"")} onChange={event=>onChange({...condition,entryId:event.target.value})}>
            <option value="">(none)</option>
            {entries.map(entry=><option key={entry.id} value={entry.id}>{entry.name}</option>)}
          </select>
        </label>
      );
    case "model":
      return (
        <label className="lorebook-field">
          <span>AI Model</span>
          <select aria-label="AI model" value={String(condition.model??"")} onChange={event=>onChange({...condition,model:event.target.value})}>
            <option value="">Any model</option>
            {models.map(model=><option key={model.id} value={model.id}>{model.label}</option>)}
          </select>
        </label>
      );
    case "storymode":
      return (
        <label className="lorebook-field">
          <span>Story Mode</span>
          <select aria-label="Story mode" value={String(condition.mode??"story")} onChange={event=>onChange({...condition,mode:event.target.value})}>
            <option value="story">Story</option>
            <option value="adventure">Adventure</option>
          </select>
        </label>
      );
    case "random":
      return (
        <label className="lorebook-field">
          <span>Random Chance %</span>
          <input type="number" aria-label="Random chance" min={0} max={100} value={typeof condition.chance==="number"?condition.chance:50} onChange={event=>onChange({...condition,chance:Math.min(100,Math.max(0,Number(event.target.value)||0))})} />
        </label>
      );
    case "equation":
      return <EquationEditor condition={condition} onChange={onChange} />;
    case "string":
      return <StringEditor condition={condition} onChange={onChange} />;
    case "and":case "or":{
      const items=asConditions(condition.children);
      return (
        <div className="lorebook-group">
          <p className="lorebook-hint">{condition.type==="and"?"All conditions must be true":"Any condition can be true"}</p>
          {asConditions(condition.children).map((child,index)=>(
            <ConditionRow key={index} condition={child} entries={entries} models={models}
              onChange={next=>onChange({...condition,children:items.map((item,at)=>at===index?next:item)})}
              onDelete={()=>onChange({...condition,children:items.filter((_,at)=>at!==index)})} />
          ))}
          <button className="lorebook-add nested" onClick={()=>onChange({...condition,children:[...asConditions(condition.children),newCondition("true")]})}><Plus /> Add Condition</button>
        </div>
      );
    }
    case "not":
      return (
        <div className="lorebook-group single">
          <ConditionRow condition={asCondition(condition.condition)} entries={entries} models={models}
            onChange={next=>onChange({...condition,condition:next})}
            onDelete={()=>onChange({...condition,condition:{type:"true"}})} />
        </div>
      );
    default:
      return null;
  }
}

function KeyEditor({condition,onChange}:{condition:LoreCondition;onChange:(next:LoreCondition)=>void}){
  const sources=(Array.isArray(condition.in)?condition.in:["story"]) as string[];
  const range=typeof condition.range==="number"?condition.range:4000;
  const toggle=(source:string)=>{
    const next=sources.includes(source)?sources.filter(item=>item!==source):[...sources,source];
    if(!next.length)return;
    onChange({...condition,in:SEARCH_SOURCES.map(([value])=>value).filter(value=>next.includes(value))});
  };
  return (
    <div className="lorebook-condition-body">
      <input aria-label="Keyword" value={String(condition.key??"")} placeholder="Enter keyword to search for..." onChange={event=>onChange({...condition,key:event.target.value})} />
      <span className="lorebook-label">Search in:</span>
      <div className="lorebook-checks">
        {SEARCH_SOURCES.map(([value,label])=>(
          <label key={value} className="lorebook-check">
            <input type="checkbox" checked={sources.includes(value)} onChange={()=>toggle(value)} />
            {label}
          </label>
        ))}
      </div>
      <div className="lorebook-slider-row">
        <span>Search Range: <b>{range}</b> <span className="lorebook-default">Default: 4000</span></span>
        <input type="number" aria-label="Search Range" min={0} max={50000} step={100} value={range} onChange={event=>onChange({...condition,range:Math.max(0,Number(event.target.value)||0)})} />
      </div>
      <input aria-label="Search Range slider" type="range" min={0} max={50000} step={100} value={Math.min(50000,range)} onChange={event=>onChange({...condition,range:Number(event.target.value)})} />
    </div>
  );
}
function TermValue({value,onChange}:{value:number|string;onChange:(next:number|string)=>void}){
  const isVariable=typeof value==="string";
  return (
    <span className="lorebook-term-value">
      <span className="lorebook-chip-toggle">
        <button type="button" className={isVariable?"":"selected"} onClick={()=>onChange(0)}>Number</button>
        <button type="button" className={isVariable?"selected":""} onClick={()=>onChange("currentStep")}>Variable</button>
      </span>
      {isVariable
        ? <select aria-label="Term variable" value={NUMBER_VARIABLES.includes(String(value))?String(value):"currentStep"} onChange={event=>onChange(event.target.value)}>
            {NUMBER_VARIABLES.map(name=><option key={name} value={name}>{name}</option>)}
          </select>
        : <input type="number" aria-label="Term value" value={typeof value==="number"?value:0} onChange={event=>onChange(Number(event.target.value))} />}
    </span>
  );
}

function EquationEditor({condition,onChange}:{condition:LoreCondition;onChange:(next:LoreCondition)=>void}){
  const terms=(Array.isArray(condition.terms)&&condition.terms.length?condition.terms:[{value:0}]) as {value:number|string;operator?:string}[];
  const target=condition.target;
  // "value" in target narrows unknown; box the payload for checked access.
  const targetBox=target!==null&&typeof target==="object"&&"value" in target?target.value:undefined;
  const targetIsVariable=targetBox!==undefined&&typeof targetBox==="string";
  const targetNumber=()=>targetBox===undefined||typeof targetBox==="string"?Number(target??0):Number(targetBox);
  const setTerm=(index:number,patch:{value?:number|string;operator?:string})=>onChange({...condition,terms:terms.map((item,at)=>at===index?{...item,...patch}:item)});
  return (
    <div className="lorebook-condition-body">
      <p className="lorebook-hint">Terms and operators are evaluated in the order they appear. No operator precedence is applied.</p>
      {terms.map((term,index)=>(
        <div key={index} className="lorebook-term">
          <TermValue value={term.value} onChange={value=>setTerm(index,{value})} />
          {index>0&&(
            <select aria-label="Term operator" className="lorebook-op" value={typeof term.operator==="string"?term.operator:"+"} onChange={event=>setTerm(index,{operator:event.target.value})}>
              {TERM_OPERATORS.map(operator=><option key={operator} value={operator}>{operator}</option>)}
            </select>
          )}
          {terms.length>1&&<button className="lorebook-icon-btn" aria-label={`Remove term ${index+1}`} onClick={()=>onChange({...condition,terms:terms.filter((_,at)=>at!==index)})}><span aria-hidden="true">×</span></button>}
        </div>
      ))}
      <button className="lorebook-mini" onClick={()=>onChange({...condition,terms:[...terms,{value:0,operator:"+"}]})}><Plus /> Add Term</button>
      <div className="lorebook-row">
        <label className="lorebook-field inline">
          <span>Comparison</span>
          <select aria-label="Comparison" value={typeof condition.comparison==="string"?condition.comparison:"="} onChange={event=>onChange({...condition,comparison:event.target.value})}>
            {NUMERIC_OPERATORS.map(([value,label])=><option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <span className="lorebook-term">
          <span className="lorebook-chip-toggle">
            <button type="button" className={targetIsVariable?"":"selected"} onClick={()=>onChange({...condition,target:0})}>Number</button>
            <button type="button" className={targetIsVariable?"selected":""} onClick={()=>onChange({...condition,target:{value:"currentStep"}})}>Variable</button>
          </span>
          {targetIsVariable
            ? <select aria-label="Target variable" value={NUMBER_VARIABLES.includes(String(targetBox))?String(targetBox):"currentStep"} onChange={event=>onChange({...condition,target:{value:event.target.value}})}>
                {NUMBER_VARIABLES.map(name=><option key={name} value={name}>{name}</option>)}
              </select>
            : <input type="number" aria-label="Target value" value={targetNumber()} onChange={event=>onChange({...condition,target:Number(event.target.value)})} />}
        </span>
      </div>
    </div>
  );
}

function StringEditor({condition,onChange}:{condition:LoreCondition;onChange:(next:LoreCondition)=>void}){
  return (
    <div className="lorebook-condition-body">
      <SideEditor label="Left" value={condition.left} onChange={value=>onChange({...condition,left:value})} />
      <label className="lorebook-field">
        <span>Comparison</span>
        <select aria-label="String comparison" value={typeof condition.comparison==="string"?condition.comparison:"equals"} onChange={event=>onChange({...condition,comparison:event.target.value})}>
          {STRING_OPERATORS.map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <SideEditor label="Right" value={condition.right} onChange={value=>onChange({...condition,right:value})} />
    </div>
  );
}
// String|Variable toggle chips: stored value stays the plain string form.
function SideEditor({label,value,onChange}:{label:string;value:unknown;onChange:(next:string)=>void}){
  const current=String(value??"");
  const isVariable=STRING_VARIABLES.includes(current);
  return (
    <div className="lorebook-field">
      <span className="lorebook-label">{label}</span>
      <span className="lorebook-chip-toggle">
        <button type="button" className={isVariable?"":"selected"} onClick={()=>onChange("")}>String</button>
        <button type="button" className={isVariable?"selected":""} onClick={()=>onChange("storyText")}>Variable</button>
      </span>
      {isVariable
        ? <select aria-label={`${label} variable`} value={current} onChange={event=>onChange(event.target.value)}>
            {STRING_VARIABLES.map(name=><option key={name} value={name}>{name}</option>)}
          </select>
        : <input aria-label={label} value={current} placeholder="Type a string here" onChange={event=>onChange(event.target.value)} />}
    </div>
  );
}
