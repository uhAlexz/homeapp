import { ProjectsView } from "@/components/projects/projects-view";

export const dynamic = "force-dynamic";

export const metadata = { title: "Projects" };

/** Renders inside the management shell's inset panel: PageHeader + PageBody only, no outer chrome. */
export default function ProjectsPage() {
  return <ProjectsView />;
}
