import { ProjectPageSkeleton } from "@/components/project/tab-skeleton";

/**
 * Shown while a /projects/* route's server work runs — mainly the project page layout loading
 * its detail (Docker + DB). The list page renders its own client-side skeleton right after.
 */
export default function ProjectsLoading() {
  return <ProjectPageSkeleton />;
}
