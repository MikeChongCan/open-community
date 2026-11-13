UPDATE "actors" SET "language" = 'zh-CN' WHERE "language" = 'zh-TW';
--> statement-breakpoint
UPDATE "actors" SET "language" = 'en' WHERE "language" = 'ja';
--> statement-breakpoint
UPDATE "communities" SET "default_language" = 'zh-CN' WHERE "default_language" = 'zh-TW';
--> statement-breakpoint
UPDATE "communities" SET "default_language" = 'en' WHERE "default_language" = 'ja';
