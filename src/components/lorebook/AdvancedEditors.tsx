"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import type { LoreBiasGroup, LorePlacement } from "@/domain/models";
const emptyBiasGroup = (): LoreBiasGroup => ({ phrases: [], ensureSequenceFinish: false, generateOnce: false, bias: 0, enabled: true, whenInactive: false });

export function PlacementEditor({ value, onChange }: { value: LorePlacement | null; onChange: (placement: LorePlacement | null) => void }) {
  if (!value) return <button type="button" className="lorebook-secondary-button" onClick={() => onChange({ prefix: "", suffix: "\n", tokenBudget: { unit: "tokens", value: 512 }, reservedTokens: { unit: "tokens", value: 0 }, insertionOrder: 400, insertionPosition: -1, trimDirection: "end", maximumTrimType: "sentence", insertionType: "newline" })}><Plus /> Add placement override</button>;

  const patch = (next: Partial<LorePlacement>) => onChange({ ...value, ...next });
  return <div className="lorebook-placement-editor">
    <div className="lorebook-placement-head"><strong>Context placement</strong><button type="button" className="lorebook-icon-btn" aria-label="Remove placement override" onClick={() => onChange(null)}><Trash2 /></button></div>
    <label className="lorebook-field"><span>Prefix</span><input value={value.prefix} onChange={(event) => patch({ prefix: event.target.value })} /></label>
    <label className="lorebook-field"><span>Suffix</span><input value={value.suffix} onChange={(event) => patch({ suffix: event.target.value })} /></label>
    <div className="lorebook-placement-grid">
      <label className="lorebook-field"><span>Token budget</span><input type="number" min={0} value={value.tokenBudget.value} onChange={(event) => patch({ tokenBudget: { ...value.tokenBudget, value: Math.max(0, Number(event.target.value) || 0) } })} /></label>
      <label className="lorebook-field"><span>Budget unit</span><select value={value.tokenBudget.unit} onChange={(event) => patch({ tokenBudget: { ...value.tokenBudget, unit: event.target.value as LorePlacement["tokenBudget"]["unit"] } })}><option value="tokens">Tokens</option><option value="fraction">Fraction</option></select></label>
      <label className="lorebook-field"><span>Reserved tokens</span><input type="number" min={0} value={value.reservedTokens.value} onChange={(event) => patch({ reservedTokens: { ...value.reservedTokens, value: Math.max(0, Number(event.target.value) || 0) } })} /></label>
      <label className="lorebook-field"><span>Reserved unit</span><select value={value.reservedTokens.unit} onChange={(event) => patch({ reservedTokens: { ...value.reservedTokens, unit: event.target.value as LorePlacement["reservedTokens"]["unit"] } })}><option value="tokens">Tokens</option><option value="fraction">Fraction</option></select></label>
      <label className="lorebook-field"><span>Insertion order</span><input type="number" value={value.insertionOrder} onChange={(event) => patch({ insertionOrder: Number(event.target.value) || 0 })} /></label>
      <label className="lorebook-field"><span>Insertion position</span><input type="number" value={value.insertionPosition} onChange={(event) => patch({ insertionPosition: Number(event.target.value) || 0 })} /></label>
      <label className="lorebook-field"><span>Trim direction</span><select value={value.trimDirection} onChange={(event) => patch({ trimDirection: event.target.value as LorePlacement["trimDirection"] })}><option value="start">Start</option><option value="end">End</option><option value="none">None</option></select></label>
      <label className="lorebook-field"><span>Maximum trim type</span><select value={value.maximumTrimType} onChange={(event) => patch({ maximumTrimType: event.target.value as LorePlacement["maximumTrimType"] })}><option value="token">Token</option><option value="sentence">Sentence</option><option value="newline">Newline</option></select></label>
      <label className="lorebook-field"><span>Insertion type</span><select value={value.insertionType} onChange={(event) => patch({ insertionType: event.target.value as LorePlacement["insertionType"] })}><option value="token">Token</option><option value="sentence">Sentence</option><option value="newline">Newline</option></select></label>
    </div>
  </div>;
}

export function BiasGroupsEditor({ value, onChange }: { value: LoreBiasGroup[]; onChange: (groups: LoreBiasGroup[]) => void }) {
  const [selected, setSelected] = useState(0);
  const [phrase, setPhrase] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const index = Math.min(selected, Math.max(0, value.length - 1));
  const group = value[index] ?? emptyBiasGroup();
  const patch = (next: Partial<LoreBiasGroup>) => onChange(value.length ? value.map((item, current) => current === index ? { ...item, ...next } : item) : [{ ...group, ...next }]);
  const commitPhrase = () => {
    const next = phrase;
    if (editing !== null) {
      const previous = editing;
      setEditing(null);
      setPhrase("");
      if (!next) { patch({ phrases: group.phrases.filter((item) => item !== previous) }); return; }
      if (next === previous || group.phrases.includes(next)) return;
      patch({ phrases: group.phrases.map((item) => item === previous ? next : item) });
      return;
    }
    if (!next || group.phrases.includes(next)) return;
    patch({ phrases: [...group.phrases, next] });
    setPhrase("");
  };
  return <div className="nai-bias-groups">
    <div className="nai-bias-select-row">
      <select aria-label="Bias group" value={index} onChange={(event) => { setSelected(Number(event.target.value)); setEditing(null); setPhrase(""); }}>
        {!value.length && <option value={0}>Bias 0 | empty</option>}
        {value.map((item, current) => <option key={current} value={current}>Bias {item.bias} | {item.phrases.length ? item.phrases.join(", ") : "empty"}</option>)}
      </select>
      <button type="button" className="nai-icon" aria-label="Add bias group" onClick={() => { const groups = value.length ? value : [group]; onChange([...groups, emptyBiasGroup()]); setSelected(groups.length); setEditing(null); setPhrase(""); }}><Plus /></button>
      <button type="button" className="nai-icon" aria-label="Delete bias group" disabled={!value.length} onClick={() => { onChange(value.filter((_, current) => current !== index)); setSelected(Math.max(0, index - 1)); setEditing(null); setPhrase(""); }}><Trash2 /></button>
    </div>
    <div className="nai-bias-editor">
      <p className="nai-hint">Type in the area below, then press enter to save.</p>
      <div className="nai-bias-phrase-input"><input aria-label="Bias phrase" value={phrase} placeholder="Enter the text you want to bias" onChange={(event) => setPhrase(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); commitPhrase(); } }} /><button type="button" aria-label="Add bias phrase" onClick={commitPhrase}><Plus /></button></div>
      <div className="nai-slider">
        <div className="nai-slider-head"><span>Bias: <b>{group.bias}</b></span><span className="nai-slider-default">Default: 0</span></div>
        <input aria-label="Bias strength" className="thick-slide" type="range" min={-100} max={100} step={1} value={group.bias} onChange={(event) => patch({ bias: Number(event.target.value) })} />
        <div className="nai-slider-scale"><span>LESS</span><span className={`nai-hint${group.bias === 0 ? " danger" : ""}`}>{group.bias === 0 ? "A bias of zero will have no effect." : group.bias < 0 ? "These tokens are less likely." : "These tokens are more likely."}</span><span>MORE</span></div>
      </div>
      <div className="nai-bias-tokens-head"><span>Tokens</span><span>Click a token to edit it.</span></div>
      <div className="nai-bias-tokens">{group.phrases.map((item) => <button key={item} type="button" className={editing === item ? "editing" : ""} onClick={() => { setEditing(item); setPhrase(item); }}>{item}</button>)}</div>
      <label className="nai-check"><input type="checkbox" checked={group.enabled} onChange={(event) => patch({ enabled: event.target.checked })} /> Enabled</label>
    </div>
  </div>;
}
