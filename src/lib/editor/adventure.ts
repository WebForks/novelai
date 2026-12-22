export type AdventureMode="DO"|"SAY";
export type FormattedAdventure={text:string;mode:AdventureMode;open:boolean};
const SHORTHAND:Record<string,string>={l:"look around",i:"check your inventory",z:"wait",n:"go north",w:"go west",s:"go south",e:"go east",nw:"go northwest",ne:"go northeast",sw:"go southwest",se:"go southeast",u:"go up",d:"go down"};
export function formatAdventureInput(source:string,selectedMode:AdventureMode):FormattedAdventure|null{
 let input=source.trim();if(!input)return null;let mode=selectedMode;
 if(input==="!")return{text:mode==="SAY"?'You yell "':"You",mode,open:true};
 if(input==="?")return{text:mode==="SAY"?'You ask "':"You ask",mode,open:true};
 if(input.startsWith('"')){mode="SAY";input=input.slice(1).trim();}else if(input.startsWith(">")){mode="DO";input=input.slice(1).trim();}else if(input.startsWith("!"))return{text:input.slice(1),mode:"DO",open:true};
 let open=false;if(input.endsWith("*")){open=true;input=input.slice(0,-1).trimEnd();}else if(input.endsWith(","))open=true;
 if(mode==="DO"){
  if(!input)return null;
  const lower=input.toLowerCase();input=Object.hasOwn(SHORTHAND,lower)?SHORTHAND[lower]:(lower.startsWith("x ")?`examine the ${input.slice(2).trim()}`:input);
  let text=/^you\b/i.test(input)?input:`You ${input}`;
  if(!open&&!/[.!?,;:]$/.test(text))text+=".";
  return{text,mode,open};
 }
 input=input.replace(/"$/,"").trimEnd();if(!input)return null;const verb=input.endsWith("?")?"ask":input.endsWith("!")?"yell":"say";return{text:`You ${verb} "${input}${open?"":"\""}`,mode,open};
}
