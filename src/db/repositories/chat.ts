import { db } from "../client";

// The side chat beside a story: each turn is one question and the answer to it, saved once the answer is finished (or stopped
// with text). A turn's id is the request id that asked it, so a client asking again after a lost connection finds its answer.
// The chat never touches the story or its revision, so asking never conflicts with writing.
export type ChatTurn={id:string;question:string;answer:string;finishReason:string;createdAt:number};
type Row={id:string;story_id:string;question:string;answer:string;finish_reason:string;created_at:number};
const turnOf=(row:Row):ChatTurn=>({id:row.id,question:row.question,answer:row.answer,finishReason:row.finish_reason,createdAt:row.created_at});

export function chatTurns(storyId:string):ChatTurn[]{return(db.prepare("SELECT * FROM story_chat_turns WHERE story_id=? ORDER BY created_at,rowid").all(storyId) as Row[]).map(turnOf)}
export function chatTurn(id:string):{storyId:string;turn:ChatTurn}|null{const row=db.prepare("SELECT * FROM story_chat_turns WHERE id=?").get(id) as Row|undefined;return row?{storyId:row.story_id,turn:turnOf(row)}:null}
export function saveChatTurn(storyId:string,input:Omit<ChatTurn,"createdAt">):ChatTurn{
 const createdAt=Date.now();
 db.prepare("INSERT INTO story_chat_turns (id,story_id,question,answer,finish_reason,created_at) VALUES (?,?,?,?,?,?)").run(input.id,storyId,input.question,input.answer,input.finishReason,createdAt);
 return{...input,createdAt};
}
export function clearChat(storyId:string){return db.prepare("DELETE FROM story_chat_turns WHERE story_id=?").run(storyId).changes}
