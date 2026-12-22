export type EditorCommandId=
  |"library"|"inspector"|"rails"|"focus-editor"|"generate"|"undo"|"redo"
  |"history"|"retry"|"lorebook"|"side-chat"|"context"|"tokenizer"|"probabilities"|"editor-probabilities"
  |"origin-highlighting"|"spellcheck"|"new-story"|"adventure-input"|"delete-story"|"bold"|"italic"|"underline"|"strike";

export const editorCommands:ReadonlyArray<{id:EditorCommandId;label:string;shortcut:string}>= [
  {id:"library",label:"Toggle library",shortcut:"Alt+Q"},
  {id:"inspector",label:"Toggle inspector",shortcut:"Alt+E"},
  {id:"rails",label:"Toggle both rails",shortcut:"Alt+W"},
  {id:"focus-editor",label:"Focus editor",shortcut:"Alt+F"},
  {id:"generate",label:"Generate or stop",shortcut:"Alt+S / Ctrl/Cmd+Enter"},
  {id:"undo",label:"Branch undo",shortcut:"Alt+Z"},
  {id:"redo",label:"Branch redo",shortcut:"Alt+Y"},
  {id:"history",label:"Open generation history",shortcut:"Alt+Shift+Y"},
  {id:"retry",label:"Retry generation",shortcut:"Alt+R"},
  {id:"lorebook",label:"Open Lorebook",shortcut:"Alt+L"},
  {id:"side-chat",label:"Toggle side chat",shortcut:"Alt+A"},
  {id:"context",label:"Open current context",shortcut:"Alt+K"},
  {id:"tokenizer",label:"Open tokenizer",shortcut:"Alt+T"},
  {id:"probabilities",label:"Open token probabilities",shortcut:"Ctrl+Alt+T"},
  {id:"editor-probabilities",label:"Toggle editor probabilities",shortcut:"Alt+Shift+E"},
  {id:"origin-highlighting",label:"Toggle origin highlighting",shortcut:"Alt+H"},
  {id:"spellcheck",label:"Toggle spellcheck",shortcut:"Alt+C"},
  {id:"new-story",label:"New story",shortcut:"Alt+N"},
  {id:"adventure-input",label:"Focus adventure input",shortcut:"Alt+G"},
  {id:"delete-story",label:"Open delete confirmation",shortcut:"Alt+Shift+Delete"},
  {id:"bold",label:"Bold",shortcut:"Ctrl/Cmd+B"},
  {id:"italic",label:"Italic",shortcut:"Ctrl/Cmd+I"},
  {id:"underline",label:"Underline",shortcut:"Ctrl/Cmd+U"},
  {id:"strike",label:"Strike",shortcut:"Ctrl/Cmd+S"},
];
