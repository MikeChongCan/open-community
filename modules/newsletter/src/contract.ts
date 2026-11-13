import { oc } from "@orpc/contract";
import { z } from "zod";

export const newsletterContract = {
  status: oc
    .route({ method: "GET", path: "/newsletter/subscription", summary: "Whether I receive the community newsletter" })
    .output(z.object({ subscribed: z.boolean() })),
  subscribe: oc
    .route({ method: "PUT", path: "/newsletter/subscription", summary: "Subscribe to the community newsletter" })
    .output(z.object({ subscribed: z.literal(true) })),
  unsubscribe: oc
    .route({ method: "DELETE", path: "/newsletter/subscription", summary: "Unsubscribe from the community newsletter" })
    .output(z.object({ subscribed: z.literal(false) })),
  digestQueue: oc
    .route({ method: "GET", path: "/newsletter/digest", summary: "Posts queued for the next digest (admins)" })
    .output(z.object({ postIds: z.array(z.uuid()) })),
};
