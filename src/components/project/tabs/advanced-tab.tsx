"use client";

import Link from "next/link";
import { useState } from "react";
import { Compose, Plus } from "@/components/icons";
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
import { ComposeCard } from "./advanced-compose";
import { DangerZone } from "./advanced-danger";
import { StackSelect, TabBody } from "./tab-shared";

/** Advanced tab: compose editor per stack (live validation, save, save and redeploy) and the danger zone. */
export function AdvancedTab() {
  const { detail, refresh } = useProject();
  const { project, stacks } = detail;
  const [selected, setSelected] = useState<string | null>(stacks[0]?.id ?? null);
  const [dirty, setDirty] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<string | null>(null);
  const current = stacks.find((s) => s.id === selected) ?? stacks[0] ?? null;
  const leavePrompt = useLeaveGuard(dirty, `Your edits to the compose file of ${current?.name ?? "this stack"} haven't been saved.`);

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
      testId="advanced-stack"
    />
  );

  return (
    <TabBody>
      {current ? (
        <ComposeCard
          key={current.id}
          stack={current}
          headerExtra={stacks.length > 1 ? picker : undefined}
          onDirtyChange={setDirty}
          onRedeployed={() => void refresh()}
        />
      ) : (
        <EmptyState
          icon={Compose}
          title="No compose file to edit"
          description="This project has no stacks yet. Add one from a template, a compose file or Git; its compose file shows up here."
          action={
            <Button asChild size="sm" className="max-md:h-11">
              <Link href={`/projects/${project.slug}/containers`}>
                <Plus size={14} aria-hidden />
                Add a stack
              </Link>
            </Button>
          }
        />
      )}

      <DangerZone
        project={{ id: project.id, name: project.name }}
        stack={current ? { id: current.id, name: current.name, managed: current.managed } : null}
        onStackDeleted={() => {
          setSelected(null);
          setDirty(false);
          void refresh();
        }}
      />

      {leavePrompt}

      <AlertDialog open={pendingSwitch !== null} onOpenChange={(open) => !open && setPendingSwitch(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
            <AlertDialogDescription>
              Your edits to the compose file of {current?.name} haven&apos;t been saved. Switching stacks discards them.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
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
