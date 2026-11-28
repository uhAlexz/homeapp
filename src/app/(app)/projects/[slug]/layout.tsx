import type { ReactNode } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ProjectProvider } from "@/components/project/project-context";
import { ProjectHeader } from "@/components/project/project-header";
import { ensureDemoSeed } from "@/lib/demo/seed";
import { isServiceError } from "@/lib/errors";
import { loadProjectDetail, resolveProject, type ProjectDetail } from "@/lib/stacks/service";

export const dynamic = "force-dynamic";

interface Props {
  children: ReactNode;
  params: Promise<{ slug: string }>;
}

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export async function generateMetadata({ params }: Omit<Props, "children">): Promise<Metadata> {
  const { slug } = await params;
  try {
    const project = await resolveProject(decode(slug));
    return { title: project.name };
  } catch {
    return { title: "Project not found" };
  }
}

/**
 * Project page shell (`/projects/[slug]/*`): loads the detail once on the server, then the
 * client provider keeps it fresh. Every tab renders below the header + tab bar.
 */
export default async function ProjectLayout({ children, params }: Props) {
  const { slug } = await params;
  await ensureDemoSeed();

  let detail: ProjectDetail;
  try {
    detail = await loadProjectDetail(decode(slug));
  } catch (err) {
    if (isServiceError(err) && err.status === 404) notFound();
    throw err;
  }

  return (
    <ProjectProvider initial={detail}>
      <div data-testid="project-page" className="flex min-h-full flex-col">
        <ProjectHeader />
        <div className="flex-1 px-4 py-5 md:px-6">{children}</div>
      </div>
    </ProjectProvider>
  );
}
