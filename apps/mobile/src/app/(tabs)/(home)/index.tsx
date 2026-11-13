import { Redirect } from "expo-router";
import { HomeFeed } from "@/components/home-feed";
import { useHomeFeed } from "@/lib/home-feed";

export default function Feed() {
  const feed = useHomeFeed();
  if (feed.onboarding.data?.showWelcome) return <Redirect href="/welcome" />;
  return <HomeFeed {...feed} />;
}
