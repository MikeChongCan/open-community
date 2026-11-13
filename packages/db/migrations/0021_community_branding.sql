ALTER TABLE "communities" ADD COLUMN "brand_color" text;--> statement-breakpoint
ALTER TABLE "communities" ADD COLUMN "default_language" text DEFAULT 'zh-CN' NOT NULL;--> statement-breakpoint
ALTER TABLE "communities" ADD COLUMN "top_bar_space_id" uuid;