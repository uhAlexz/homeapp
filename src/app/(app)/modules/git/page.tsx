import { GitView } from "@/components/modules/git/git-view";

export const dynamic = "force-dynamic";

export const metadata = { title: "Git" };

/** Git module page: providers, deploy-from-repo and every git-deployed stack. */
export default function GitModulePage() {
  return <GitView />;
}
