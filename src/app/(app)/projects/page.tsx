import { ProjectsView } from "@/components/projects/projects-view";

export const dynamic = "force-dynamic";

export const metadata = { title: "Projects" };

export default function ProjectsPage() {
  return (
    <div className="space-y-6">
      <ProjectsView />
    </div>
  );
}
