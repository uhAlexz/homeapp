import type { ReactNode } from "react";
import { PageBody, PageHeader } from "@/components/page-header";
import { SettingsNav } from "./settings-nav";

/** Shared frame for every /settings/* page: header, mobile section tabs, a column of cards. */
export function SettingsPage({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <>
      <PageHeader title={title} description={description} />
      <SettingsNav />
      <PageBody className="max-w-3xl space-y-6">{children}</PageBody>
    </>
  );
}
