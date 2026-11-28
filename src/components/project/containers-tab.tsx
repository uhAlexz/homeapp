"use client";

import { useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Containers, Plus } from "@/components/icons";
import { ContainersTable } from "@/components/projects/containers-table";
import { EmptyState } from "@/components/projects/parts";
import { writeSearchParams } from "@/components/projects/shared";
import { Button } from "@/components/ui/button";
import { AddStackDialog, type AddStackStep } from "./add-stack-dialog";
import { AssignContainersDialog } from "./assign-containers-dialog";
import { useProject } from "./project-context";
import { otherContainers, projectHref } from "./shared";
import { StackCard } from "./stack-card";
import { useProjectActions } from "./use-project-actions";

function parseAdd(value: string | null): AddStackStep | null {
  if (value === null) return null;
  if (value === "editor" || value === "local" || value === "git") return value;
  return "choose";
}

/**
 * Containers tab: one card per stack (with its containers), then manually assigned containers.
 * `?add=1|editor|local|git` opens the add-stack dialog, `?assign=1` the assignment dialog
 * (both are deep-linkable from the overview's getting-started panel).
 */
export function ContainersTab() {
  const { detail } = useProject();
  const router = useRouter();
  const searchParams = useSearchParams();
  const addStep = parseAdd(searchParams.get("add"));
  const assignOpen = searchParams.get("assign") !== null;
  const { pending, runStack, runContainer } = useProjectActions();
  const slug = detail.project.slug;
  const others = otherContainers(detail);

  // Scroll to #stack-<slug> / #other-containers after client navigations from the overview.
  useEffect(() => {
    const hash = window.location.hash.slice(1);
    if (!hash) return;
    const el = document.getElementById(hash);
    if (el) el.scrollIntoView({ block: "start" });
  }, []);

  function setAdd(step: AddStackStep | null) {
    writeSearchParams((p) => {
      if (step === null) p.delete("add");
      else p.set("add", step === "choose" ? "1" : step);
    });
  }

  function setAssign(open: boolean) {
    writeSearchParams((p) => {
      if (open) p.set("assign", "1");
      else p.delete("assign");
    });
  }

  return (
    <div className="space-y-6" data-testid="project-containers">
      <section aria-labelledby="stacks-title" className="space-y-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="space-y-0.5">
            <h2 id="stacks-title" className="text-base font-medium">
              Stacks
            </h2>
            <p className="text-sm text-muted-foreground">
              Each stack is a compose project. Redeploy pulls images and recreates what changed.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" className="h-9 gap-1.5 max-md:h-11" onClick={() => setAssign(true)} data-testid="assign-containers-button">
              <Containers size={16} aria-hidden />
              Assign containers
            </Button>
            <Button className="h-9 gap-1.5 max-md:h-11" onClick={() => setAdd("choose")} data-testid="add-stack-button">
              <Plus size={16} aria-hidden />
              Add stack
            </Button>
          </div>
        </div>

        {detail.stacks.length === 0 ? (
          <EmptyState
            icon={Plus}
            title="No stacks yet"
            description="Add a stack to deploy containers from a compose file, a template or the editor."
            action={
              <Button className="h-9 gap-1.5 max-md:h-11" onClick={() => setAdd("choose")}>
                <Plus size={16} aria-hidden />
                Add your first stack
              </Button>
            }
          />
        ) : (
          <div className="grid gap-4">
            {detail.stacks.map((stack) => (
              <StackCard
                key={stack.id}
                stack={stack}
                pending={pending}
                onStackAction={(s, action) => void runStack(s, action)}
                onContainerAction={(c, action) => void runContainer(c, action)}
              />
            ))}
          </div>
        )}
      </section>

      <section id="other-containers" aria-labelledby="other-title" className="scroll-mt-4 space-y-3">
        <div className="space-y-0.5">
          <h2 id="other-title" className="text-base font-medium">
            Other containers
          </h2>
          <p className="text-sm text-muted-foreground">
            Containers you assigned by hand. They belong here even though no stack manages them.
          </p>
        </div>
        {others.length === 0 ? (
          <div className="flex flex-col items-start gap-3 rounded-xl border border-dashed border-border p-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-muted-foreground">
              None yet. Assign containers that run outside a stack to keep them with this project.
            </p>
            <Button variant="outline" className="h-8 shrink-0 max-md:h-11" onClick={() => setAssign(true)}>
              Assign containers
            </Button>
          </div>
        ) : (
          <ContainersTable
            containers={others}
            pending={
              others
                .map((c) => (pending[`container:${c.id}`] ? `${pending[`container:${c.id}`]}:${c.id}` : null))
                .find(Boolean) ?? null
            }
            onAction={(action, c) => void runContainer(c, action)}
            onLogs={(c) => router.push(`${projectHref(slug, "logs")}?container=${encodeURIComponent(c.id)}`)}
            emptyHint=""
          />
        )}
      </section>

      {/* The body mounts on open and reads initialStep once; later step changes stay inside the dialog. */}
      <AddStackDialog
        open={addStep !== null}
        onOpenChange={(open) => setAdd(open ? (addStep ?? "choose") : null)}
        initialStep={addStep ?? "choose"}
      />
      <AssignContainersDialog open={assignOpen} onOpenChange={setAssign} />
    </div>
  );
}
