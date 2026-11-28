import { NewProjectWizard } from "@/components/project/new-project-wizard";

export const dynamic = "force-dynamic";

export const metadata = { title: "New project" };

/** New project flow: details → first stack → review and deploy (lands on the live deployment log). */
export default function NewProjectPage() {
  return <NewProjectWizard />;
}
