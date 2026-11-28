"use client";

/**
 * MCP module page: the JSON-RPC endpoint to point a client at, how to
 * authenticate it (session cookie for the browser, HOME_MCP_TOKEN bearer for
 * external clients), and the live tool list with its JSON schemas.
 */

import { useSyncExternalStore } from "react";
import { Plug } from "@/components/icons";
import { CopyButton } from "@/components/projects/parts";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { McpToolSummary } from "@/lib/adapters";

/** Shape a client passes to tools/call — kept here so the page can show a real example. */
const CALL_EXAMPLE = `{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "list_projects",
    "arguments": {}
  }
}`;

const noopSubscribe = () => () => {};

export function McpClient({
  tools,
  tokenConfigured,
}: {
  tools: McpToolSummary[];
  /** HOME_MCP_TOKEN is set on the server (its value is never sent here). */
  tokenConfigured: boolean;
}) {
  // Origin is browser-only — SSR renders the relative endpoint.
  const origin = useSyncExternalStore(noopSubscribe, () => window.location.origin, () => "");
  const endpoint = `${origin}/api/mcp`;

  return (
    <div className="space-y-6">
      <Card size="sm">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Plug size={16} aria-hidden />
            Endpoint
          </CardTitle>
          <CardDescription>
            A single JSON-RPC POST endpoint — initialize, tools/list and tools/call. No SSE, batch calls supported.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center gap-2">
            <code
              data-testid="mcp-endpoint"
              className="min-w-0 flex-1 truncate rounded-lg border border-border bg-muted px-3 py-2 font-mono text-[13px]"
            >
              POST {endpoint}
            </code>
            <CopyButton value={endpoint} label="Copy endpoint" />
          </div>
          <div className="space-y-2 text-sm text-muted-foreground">
            <p>
              Browsers and same-machine clients can use the session cookie. For an external MCP client, set{" "}
              <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-foreground">HOME_MCP_TOKEN</code> and
              send it as a bearer token:
            </p>
            <code className="block overflow-x-auto rounded-lg border border-border bg-muted px-3 py-2 font-mono text-[13px]">
              Authorization: Bearer $HOME_MCP_TOKEN
            </code>
            {tokenConfigured ? (
              <p className="text-status-running">A token is configured on this instance.</p>
            ) : (
              <p>
                No token is configured — add <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs">HOME_MCP_TOKEN</code>{" "}
                to the environment and restart Home to enable bearer auth.
              </p>
            )}
          </div>
          <details className="group">
            <summary className="cursor-pointer text-sm font-medium text-foreground">Example call</summary>
            <pre className="mt-2 overflow-x-auto rounded-lg border border-border bg-muted p-3 font-mono text-[13px] text-muted-foreground">
              {CALL_EXAMPLE}
            </pre>
          </details>
        </CardContent>
      </Card>

      <div className="space-y-3">
        <div className="space-y-1">
          <h2 className="text-base font-medium">Available tools</h2>
          <p className="text-sm text-muted-foreground">
            {tools.length} tools. Destructive tools need{" "}
            <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-foreground">{'"confirm": true'}</code> in
            the call arguments, or{" "}
            <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-foreground">{'"dryRun": true'}</code> to
            preview.
          </p>
        </div>
        <div className="overflow-hidden rounded-xl border border-border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Tool</TableHead>
                <TableHead className="w-full">What it does</TableHead>
                <TableHead className="text-right">Kind</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tools.map((tool) => (
                <TableRow key={tool.name} data-testid={`mcp-tool-${tool.name}`}>
                  <TableCell className="align-top">
                    <code className="font-mono text-[13px] font-medium text-foreground">{tool.name}</code>
                  </TableCell>
                  <TableCell className="align-top whitespace-normal">
                    <p className="text-sm text-foreground">{tool.title}</p>
                    <p className="mt-0.5 max-w-xl text-xs leading-relaxed text-muted-foreground">{tool.description}</p>
                    {tool.requiresConfirmation ? (
                      <p className="mt-1 text-xs text-muted-foreground">
                        Requires <code className="rounded bg-muted px-1 py-0.5 font-mono">confirm</code>
                      </p>
                    ) : null}
                  </TableCell>
                  <TableCell className="align-top text-right">
                    {tool.destructive ? (
                      <Badge variant="outline" className="border-status-warning/40 font-normal text-status-warning">
                        Mutating
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="font-normal text-muted-foreground">
                        Read-only
                      </Badge>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </div>
    </div>
  );
}
