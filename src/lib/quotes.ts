// Double quotation marks, straight and curly. Single quotes are left out, since they double as apostrophes.
export const QUOTE_MARKS=new Set(["\"","“","”"]);
/** Whether the quote mark at `at` opens a quotation. A straight quote opens after a space or the start of a line and closes before a space, punctuation,
 *  or the end of the text; between two other characters it opens only after an opening bracket, a dash, or another opening quote. */
export function opensQuote(text:string,at:number){
 const char=text[at];if(char!=="\"")return char==="“";
 const before=text[at-1],after=text[at+1];
 if(before===undefined||/[\s\p{Ps}\p{Pi}]/u.test(before))return true;
 if(after===undefined||/[\s\p{Pe}]/u.test(after))return false;
 if(/[\p{Pd}]/u.test(before)){
  if(text.startsWith("...",at+1)||/^[…‘]/u.test(after))return true;
  if(after==="'")return Boolean(text[at+2]&&!/[\s\p{P}]/u.test(text[at+2]));
  return!/[\p{P}]/u.test(after);
 }
 return false;
}
/** Whether `at` is inside a quotation: the last quote mark before it on its line opens one. Judging by the nearest mark, rather than counting marks from
 *  the start of the line, keeps one unclosed quote from turning every later line of dialogue inside out. */
export function insideQuote(text:string,at:number){for(let index=at-1;index>=0&&text[index]!=="\n";index--)if(QUOTE_MARKS.has(text[index]))return opensQuote(text,index);return false}
