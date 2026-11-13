ALTER TABLE "actors" ADD COLUMN "directory_visibility_unknown" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Members hidden by 0033 were imported before the importer carried the source's directory flag: their visibility is unknown.
UPDATE "actors" SET "directory_visibility_unknown" = true WHERE "imported_from" IS NOT NULL AND "user_id" IS NULL AND "show_in_directory" = false;
