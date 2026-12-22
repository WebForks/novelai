import Database from "better-sqlite3";
import { chmodSync, existsSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { migrateDatabase } from "./schema-migrations";

const filename=(process.env.DATABASE_URL||"file:./text-studio.sqlite").replace(/^file:/,"");
const databasePath=path.resolve(/*turbopackIgnore: true*/filename),databaseDirectory=path.dirname(databasePath),createdDirectory=!existsSync(databaseDirectory);
mkdirSync(databaseDirectory,{recursive:true,mode:0o700});
if(createdDirectory)chmodSync(databaseDirectory,0o700);
else if((statSync(databaseDirectory).mode&0o077)!==0)console.warn(`Text Studio storage warning: ${databaseDirectory} is readable by other OS users`);
const globalForDb=globalThis as unknown as {textStudioDb?:Database.Database};
const previousMask=process.umask(0o077);
let database:Database.Database;
try{database=globalForDb.textStudioDb??new Database(databasePath);if(!globalForDb.textStudioDb){chmodSync(databasePath,0o600);database.pragma("busy_timeout = 5000");database.pragma("foreign_keys = ON");database.pragma("journal_mode = WAL");migrateDatabase(database);for(const suffix of ["-wal","-shm"])if(existsSync(/*turbopackIgnore: true*/`${databasePath}${suffix}`))chmodSync(/*turbopackIgnore: true*/`${databasePath}${suffix}`,0o600);globalForDb.textStudioDb=database}}finally{process.umask(previousMask)}
export const db=database!;
