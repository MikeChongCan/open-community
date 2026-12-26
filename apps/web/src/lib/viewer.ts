import { useQuery } from "@tanstack/react-query";
import { orpc } from "@/lib/api";

/**
 * The signed-in member's id, for marking what is theirs. It reads what the app shell has loaded and asks for nothing
 * itself, so rich text on a public page makes no request that needs a session.
 */
export const useViewerId = () => useQuery({ ...orpc.me.get.queryOptions(), enabled: false }).data?.id;
