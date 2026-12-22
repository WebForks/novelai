import { describe,expect,it } from "vitest";
import { buildLorebookV6,novelAILorebookV6Schema } from "@/lib/lorebook/export";
import type { LoreEntry } from "@/domain/models";

const entry=(overrides:Partial<LoreEntry>={}):LoreEntry=>({id:"entry",name:"Mara",categoryId:null,text:"Café 星",keys:["Mara"],enabled:true,hidden:false,alwaysOn:false,cascadeActivation:false,keyRelative:true,searchRange:1000,placement:null,conditions:[],phraseBiasGroups:[],position:0,createdAt:1,updatedAt:1,...overrides});

describe("lorebook portability",()=>{
 it("excludes hidden entries and preserves key-relative metadata",()=>{const book=buildLorebookV6([], [entry(),entry({id:"secret",hidden:true,text:"secret"})]);expect(book.entries).toHaveLength(1);expect(book.entries[0]).toMatchObject({id:"entry",keyRelative:true});expect(JSON.stringify(book)).not.toContain("secret")});
});
