import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useIsFocused, useLocalSearchParams, type Href } from "expo-router";
import { useState } from "react";
import { flatPages, pageOptions, type Client } from "@terminus/client";
import { orpc } from "@/lib/api";
import { usePagedList } from "@/lib/paging";

type Step = Awaited<ReturnType<Client["onboarding"]["get"]>>["checklist"]["items"][number];

export const FEED_SORTS = { latest: "最新", popular: "热门", activity: "最新活动" } as const;
export type FeedSort = keyof typeof FEED_SORTS;

export function stepHref(step: Step): Href | null {
  switch (step.kind) {
    case "profile":
      return "/settings/profile";
    case "introduce":
      return step.spaceId ? { pathname: "/spaces/[spaceId]", params: { spaceId: step.spaceId } } : "/welcome";
    case "join_space":
      return step.spaceId ? { pathname: "/spaces/[spaceId]", params: { spaceId: step.spaceId } } : "/spaces";
    default:
      return null;
  }
}

function useOnboardingUpdate() {
  const queryClient = useQueryClient();
  return useMutation(orpc.onboarding.update.mutationOptions({ onSuccess: (data) => queryClient.setQueryData(orpc.onboarding.get.queryKey(), data) }));
}

export function useGetStarted() {
  const onboarding = useQuery(orpc.onboarding.get.queryOptions());
  const [open, setOpen] = useState(false);
  const update = useOnboardingUpdate();
  const checklist = onboarding.data?.checklist;
  return { checklist, open, setOpen, update, next: checklist?.items.find((item) => !item.done) };
}

export function useFirstPostMoment() {
  const onboarding = useQuery(orpc.onboarding.get.queryOptions());
  const seen = useOnboardingUpdate();
  const focused = useIsFocused();
  return { first: focused ? onboarding.data?.firstPost : undefined, close: () => seen.mutate({ firstPostSeen: true }), seen };
}

export function useMissingProfileFields() {
  const profile = useQuery(orpc.me.profile.queryOptions());
  return profile.data?.fields.filter((field) => profile.data.missingRequired.includes(field.field.id)) ?? [];
}

/** Queries and filter state stay shared; only the feed's presentation differs on iOS. */
export function useHomeFeed() {
  const [sort, setSort] = useState<FeedSort>("latest");
  const params = useLocalSearchParams<{ saved?: string }>();
  const [saved, setSaved] = useState(params.saved === "1");
  const feedOptions = orpc.feed.home.infiniteOptions({ input: (cursor) => ({ sort, limit: 20, bookmarked: saved || undefined, cursor }), ...pageOptions, select: flatPages });
  const feed = useInfiniteQuery(feedOptions);
  const paging = usePagedList(feed, feedOptions.queryKey);
  const me = useQuery(orpc.me.get.queryOptions());
  const about = useQuery(orpc.community.about.queryOptions());
  const onboarding = useQuery(orpc.onboarding.get.queryOptions());
  const spaces = useQuery(orpc.spaces.list.queryOptions());
  const spaceName = (id: string) => spaces.data?.spaces.find((space) => space.id === id)?.name;
  return { sort, setSort, saved, setSaved, feed, paging, me, about, onboarding, spaceName };
}

export type HomeFeedProps = ReturnType<typeof useHomeFeed>;
