import { oc } from "@orpc/contract";
import { z } from "zod";

// Store references only: a pasted Stripe key or signing secret cannot pass this schema.
const EnvName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).max(128)
  .refine((name) => !/^(?:[sr]k_(?:test|live)_|whsec_)/i.test(name), "Provide an environment variable name, never a secret");
const Config = z.object({ stripeKeyEnv: EnvName, webhookSecretEnv: EnvName });
const Mapping = z.object({ priceId: z.string().trim().regex(/^price_[A-Za-z0-9_]+$/), accessGroupIds: z.array(z.uuid()) });

export const paywallStripeContract = {
  config: oc
    .route({ method: "GET", path: "/paywall-stripe/config", summary: "Read Stripe paywall environment references (admins)" })
    .output(z.object({ config: Config.nullable() })),
  setConfig: oc
    .route({ method: "PUT", path: "/paywall-stripe/config", summary: "Set Stripe restricted key and webhook secret environment names (admins)" })
    .input(Config)
    .output(z.object({ config: Config })),
  mappings: oc
    .route({ method: "GET", path: "/paywall-stripe/mappings", summary: "Read Stripe price to access-group mappings (admins)" })
    .output(z.object({ items: z.array(Mapping) })),
  setMappings: oc
    .route({ method: "PUT", path: "/paywall-stripe/mappings", summary: "Replace Stripe price mappings and recompute paywall access (admins)" })
    .input(z.object({ items: z.array(Mapping).max(1000) }))
    .output(z.object({ items: z.array(Mapping) })),
  status: oc
    .route({ method: "GET", path: "/paywall-stripe/status", summary: "Stripe paywall configuration, snapshot and grant counts, open issues and last backfill (admins)" })
    .output(z.object({ configured: z.boolean(), snapshots: z.number(), grants: z.number(), openIssues: z.number(), lastBackfillAt: z.date().nullable() })),
  backfill: oc
    .route({ method: "POST", path: "/paywall-stripe/backfill", summary: "Read all existing Stripe subscriptions and reconcile this community's paywall access (admins)" })
    .output(z.object({ subscriptions: z.number(), issues: z.number() })),
  issues: oc
    .route({ method: "GET", path: "/paywall-stripe/issues", summary: "List unresolved Stripe email matches and unmapped prices (admins)" })
    .input(z.object({ limit: z.number().int().min(1).max(1000).default(100), offset: z.number().int().min(0).default(0) }))
    .output(z.object({ items: z.array(z.object({ id: z.uuid(), subscriptionId: z.string(), kind: z.string(), email: z.string().nullable(), priceId: z.string().nullable(), createdAt: z.date() })) })),
};
