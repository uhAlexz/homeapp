"use client";

import Link from "next/link";
import { useState } from "react";
import { Environment, Plus } from "@/components/icons";
import { useLeaveGuard } from "@/components/project/leave-guard";
import { useProject } from "@/components/project/project-context";
import { EmptyState } from "@/components/projects/parts";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { EnvironmentEditor } from "./environment-editor";
import { ErrorPanel, StackSelect, TabBody } from "./tab-shared";

/**
 * Environment tab: the .env of one stack (picker when the project has several).
 * Projects without stacks fall back to the legacy project env endpoint, which
 * explains what's missing when there is no compose file.
 */
export function EnvironmentTab() {
  const { detail, refresh } = useProject();
  const { project, stacks } = detail;
  const [selected, setSelected] = useState<string | null>(stacks[0]?.id ?? null);
  const [dirty, setDirty] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<string | null>(null);

  const current = stacks.find((s) => s.id === selected) ?? stacks[0] ?? null;
  const containersHref = `/projects/${project.slug}/containers`;
  const leavePrompt = useLeaveGuard(
    dirty,
    `Your edits to the environment${current ? ` of ${current.name}` : ""} haven't been saved.`,
  );

  function choose(id: string) {
    if (id === current?.id) return;
    if (dirty) setPendingSwitch(id);
    else setSelected(id);
  }

  const picker = (
    <StackSelect
      stacks={stacks.map((s) => ({ id: s.id, name: s.name }))}
      value={current?.id ?? null}
      onChange={choose}
      testId="project-env-stack"
    />
  );

  if (!current) {
    return (
      <TabBody>
        <EnvironmentEditor
          key="legacy"
          endpoint={`/api/projects/${encodeURIComponent(project.id)}/env`}
          onDirtyChange={setDirty}
          renderLoadError={(error, retry) =>
            error.code === "no_compose_file" || error.status === 400 || error.status === 404 ? (
              <EmptyState
                icon={Environment}
                title="No environment to edit yet"
                description="Environment variables live next to a stack's compose file. Add a stack to this project, then set its variables here."
                action={
                  <Button asChild size="sm" className="max-md:h-11" data-testid="project-env-add-stack">
                    <Link href={containersHref}>
                      <Plus size={14} aria-hidden />
                      Add a stack
                    </Link>
                  </Button>
                }
              />
            ) : (
              <ErrorPanel title="Couldn't load the environment" error={error} onRetry={retry} testId="project-env-error" />
            )
          }
        />
        {leavePrompt}
      </TabBody>
    );
  }

  const noFile = !current.composePath;

  return (
    <TabBody>
      {noFile ? (
        <EmptyState
          icon={Environment}
          title={`${current.name} has no compose file`}
          description="Home only knows this stack by its compose project name, so there's no .env file to edit. Point the stack at its compose file to manage its environment here."
          action={stacks.length > 1 ? picker : undefined}
        />
      ) : (
        <EnvironmentEditor
          key={current.id}
          endpoint={`/api/stacks/${encodeURIComponent(current.id)}/env`}
          redeployStackId={current.managed ? current.id : null}
          onDirtyChange={setDirty}
          onRedeployed={() => void refresh()}
          headerExtra={picker}
        />
      )}

      {leavePrompt}

      <AlertDialog open={pendingSwitch !== null} onOpenChange={(open) => !open && setPendingSwitch(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
            <AlertDialogDescription>
              Your edits to the environment of {current.name} haven&apos;t been saved. Switching stacks discards them.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              data-testid="project-env-discard"
              onClick={() => {
                setDirty(false);
                setSelected(pendingSwitch);
                setPendingSwitch(null);
              }}
            >
              Discard changes
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </TabBody>
  );
}
