import { db } from "./client";
import { migrateDatabase } from "./schema-migrations";

migrateDatabase(db);
console.log("Database migrated");
