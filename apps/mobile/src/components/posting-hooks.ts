import { useQuery } from "@tanstack/react-query";
import { orpc } from "@/lib/api";
import { postSpaces } from "@/lib/posting";

/** Whether "New post" would have somewhere to go; buttons that offer it show only then. */
export function useCanPost() {
  const me = useQuery(orpc.me.get.queryOptions());
  const spaces = useQuery(orpc.spaces.list.queryOptions());
  return postSpaces(spaces.data?.spaces, me.data).length > 0;
}
