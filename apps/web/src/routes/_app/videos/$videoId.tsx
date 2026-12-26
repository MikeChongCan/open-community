import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { Trans } from "@lingui/react/macro";
import { HostedVideo } from "@/components/hosted-video";

/**
 * A hosted video on its own page: where links in posts and lessons point (videos imported from another platform, `/videos/<id>`,
 * `?lesson=` when a lesson shows it). The API checks access before it hands out the address to play.
 */
export const Route = createFileRoute("/_app/videos/$videoId")({
  validateSearch: (search: Record<string, unknown>): { lesson?: string } => ({ lesson: typeof search.lesson === "string" ? search.lesson : undefined }),
  component: VideoPage,
});

function VideoPage() {
  const { videoId } = Route.useParams();
  const { lesson } = Route.useSearch();
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      {lesson ? (
        <Link to="/lessons/$lessonId" params={{ lessonId: lesson }} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline">
          <ArrowLeft className="size-4" /> <Trans>Back to lesson</Trans>
        </Link>
      ) : (
        <button type="button" onClick={() => history.back()} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline">
          <ArrowLeft className="size-4" /> <Trans>Back</Trans>
        </button>
      )}
      <HostedVideo videoId={videoId} lessonId={lesson} autoPlay />
    </div>
  );
}
