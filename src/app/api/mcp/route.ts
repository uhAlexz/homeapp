import { NextResponse, type NextRequest } from "next/server";
import { assertSameOrigin, isAuthError, requireApiUser } from "@/lib/auth/guards";
import { NO_STORE } from "@/lib/api/http";
import { APP_VERSION } from "@/lib/constants";
import { getHomeMcpRegistry } from "@/lib/mcp/tools";
import type { McpToolContext, McpToolSummary } from "@/lib/adapters";

export const dynamic = "force-dynamic";

/**
 * MCP server over a single JSON-RPC POST endpoint (streamable-http style, no
 * SSE): `initialize`, `notifications/initialized`, `tools/list`, `tools/call`,
 * plus batch arrays. Auth: the session cookie (same-origin checked, like every
 * other API route) or `Authorization: Bearer $HOME_MCP_TOKEN` when the env var
 * is set — for external MCP clients that can't carry the session cookie.
 */

const PROTOCOL_VERSION = "2024-11-05";
const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

type RpcId = string | number | null;

interface RpcRequest {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

interface RpcResult {
  id: RpcId;
  result: unknown;
}

interface RpcError {
  id: RpcId;
  error: { code: number; message: string; data?: unknown };
}

function rpcResult(id: RpcId, result: unknown): RpcResult {
  return { id, result };
}

function rpcError(id: RpcId, code: number, message: string, data?: unknown): RpcError {
  return { id, error: { code, message, ...(data !== undefined ? { data } : {}) } };
}

function toMcpTool(tool: McpToolSummary) {
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: tool.inputSchema,
    annotations: {
      title: tool.title,
      readOnlyHint: !tool.destructive,
      destructiveHint: tool.destructive,
    },
  };
}

async function handle(rpc: unknown, ctx: McpToolContext, signal?: AbortSignal): Promise<RpcResult | RpcError | null> {
  if (!rpc || typeof rpc !== "object" || Array.isArray(rpc)) {
    return rpcError(null, INVALID_REQUEST, "Invalid JSON-RPC request");
  }
  const req = rpc as RpcRequest;
  const id: RpcId = typeof req.id === "string" || typeof req.id === "number" ? req.id : null;
  const isNotification = req.id === undefined;
  const method = typeof req.method === "string" ? req.method : null;

  if (req.jsonrpc !== "2.0" || !method) {
    if (isNotification) return null;
    return rpcError(id, INVALID_REQUEST, "Invalid JSON-RPC request");
  }

  // Notifications never produce a response.
  if (method.startsWith("notifications/")) return null;

  switch (method) {
    case "initialize": {
      if (isNotification) return null;
      return rpcResult(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: "home", version: APP_VERSION },
      });
    }
    case "ping": {
      if (isNotification) return null;
      return rpcResult(id, {});
    }
    case "tools/list": {
      if (isNotification) return null;
      return rpcResult(id, { tools: getHomeMcpRegistry().list().map(toMcpTool) });
    }
    case "tools/call": {
      if (isNotification) return null;
      const params = req.params;
      if (!params || typeof params !== "object" || Array.isArray(params)) {
        return rpcError(id, INVALID_PARAMS, "Missing params: { name, arguments? }");
      }
      const name = (params as Record<string, unknown>).name;
      if (typeof name !== "string" || !name) {
        return rpcError(id, INVALID_PARAMS, '"name" is required and must be a string.');
      }
      const args = (params as Record<string, unknown>).arguments;
      if (args !== undefined && args !== null && (typeof args !== "object" || Array.isArray(args))) {
        return rpcError(id, INVALID_PARAMS, '"arguments" must be an object of named arguments.');
      }
      const input = (args ?? {}) as Record<string, unknown>;
      const result = await getHomeMcpRegistry().invoke(name, input, {
        ...ctx,
        confirmed: input.confirm === true,
        dryRun: input.dryRun === true,
        ...(signal ? { signal } : {}),
      });
      if (result.ok) {
        return rpcResult(id, {
          content: [{ type: "text", text: JSON.stringify(result.output ?? null) }],
        });
      }
      return rpcResult(id, {
        content: [{ type: "text", text: result.error }],
        isError: true,
      });
    }
    default: {
      if (isNotification) return null;
      return rpcError(id, METHOD_NOT_FOUND, `Unknown method "${method}"`);
    }
  }
}

/** Bearer token (HOME_MCP_TOKEN) or session cookie. Returns the user id or a 401/403 response. */
async function authenticate(req: NextRequest): Promise<{ userId: string } | { response: NextResponse }> {
  const token = process.env.HOME_MCP_TOKEN;
  const authorization = req.headers.get("authorization");
  if (authorization) {
    if (token && authorization === `Bearer ${token}`) {
      // Token clients carry no ambient credentials — no same-origin check needed.
      return { userId: "mcp-token" };
    }
    return { response: NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE }) };
  }
  const forbidden = assertSameOrigin(req);
  if (forbidden) return { response: forbidden };
  const user = await requireApiUser(req);
  if (isAuthError(user)) return { response: user };
  return { userId: user.id };
}

export async function POST(req: NextRequest) {
  const auth = await authenticate(req);
  if ("response" in auth) return auth.response;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { jsonrpc: "2.0", id: null, error: { code: PARSE_ERROR, message: "Parse error" } },
      { status: 400, headers: NO_STORE },
    );
  }

  const batch = Array.isArray(body);
  const requests = batch ? (body as unknown[]) : [body];
  if (requests.length === 0) {
    return NextResponse.json(
      { jsonrpc: "2.0", id: null, error: { code: INVALID_REQUEST, message: "Empty batch" } },
      { status: 400, headers: NO_STORE },
    );
  }

  const ctx: McpToolContext = { userId: auth.userId, dryRun: false };
  const out: (RpcResult | RpcError)[] = [];
  for (const rpc of requests) {
    const res = await handle(rpc, ctx, req.signal);
    if (res) out.push(res);
  }

  // All notifications → 202 with no body (JSON-RPC: no responses expected).
  if (out.length === 0) {
    return new NextResponse(null, { status: 202, headers: NO_STORE });
  }
  const payload = batch ? out.map((r) => ({ jsonrpc: "2.0", ...r })) : { jsonrpc: "2.0", ...out[0] };
  return NextResponse.json(payload, { headers: NO_STORE });
}

/** MCP clients may probe with GET; the transport is POST-only. */
export async function GET() {
  return NextResponse.json({ error: "Use POST with a JSON-RPC body." }, { status: 405, headers: NO_STORE });
}
