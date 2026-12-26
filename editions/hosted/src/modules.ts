import commerceStripe from "@terminus/commerce-stripe";
import liveLivekit from "@terminus/live-livekit";
import newsletter from "@terminus/newsletter";

/** Modules enabled in this edition. live-livekit is inert (rooms stay peer-to-peer) until a LiveKit server is configured. */
export const modules = [newsletter, commerceStripe, liveLivekit];
