import { PageBody, PageHeader } from "@/components/page-header";
import { McpClient } from "@/components/mcp/mcp-client";
import { getHomeMcpRegistry } from "@/lib/mcp/tools";

export const dynamic = "force-dynamic";

export function generateMetadata() {
  return { title: "MCP tools" };
}

export default function McpPage() {
  const tools = getHomeMcpRegistry().list();
  return (
    <>
      <PageHeader
        title="MCP tools"
        description="Let AI assistants operate your homelab through typed tools."
      />
      <PageBody className="max-w-4xl">
        <McpClient tools={tools} tokenConfigured={!!process.env.HOME_MCP_TOKEN} />
      </PageBody>
    </>
  );
}
