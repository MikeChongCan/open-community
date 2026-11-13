ALTER TABLE "actors" ADD COLUMN "imported_from" text;--> statement-breakpoint
UPDATE "actors" SET "imported_from" = 'import' WHERE "id" IN (SELECT "subject_id" FROM "audit_log" WHERE "action" = 'member.imported');--> statement-breakpoint
UPDATE "actors" SET "show_in_directory" = false WHERE "imported_from" = 'import' AND "user_id" IS NULL;
