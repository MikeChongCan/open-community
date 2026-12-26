-- Members who switched the old newsletter flag on become confirmed subscribers (source: member) under their address.
INSERT INTO "newsletter_subscribers" ("community_id", "email", "actor_id", "status", "source", "confirmed_at", "created_at", "updated_at")
SELECT s."community_id", lower(trim(coalesce(a."email", u."email"))), s."actor_id", 'confirmed', 'member', s."subscribed_at", s."subscribed_at", now()
FROM "newsletter_subscriptions" s
JOIN "actors" a ON a."id" = s."actor_id"
LEFT JOIN "users" u ON u."id" = a."user_id"
WHERE coalesce(a."email", u."email") IS NOT NULL AND trim(coalesce(a."email", u."email")) <> ''
ON CONFLICT ("community_id", "email") DO NOTHING;
