export type JsonSchemaType = "string" | "number" | "integer" | "boolean" | "object" | "array" | "null";

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** Subset of JSON Schema (draft 2020-12) used to describe tool inputs. */
export interface JsonSchema {
  type?: JsonSchemaType | JsonSchemaType[];
  title?: string;
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean | JsonSchema;
  items?: JsonSchema;
  enum?: JsonValue[];
  const?: JsonValue;
  default?: JsonValue;
  oneOf?: JsonSchema[];
  anyOf?: JsonSchema[];
  allOf?: JsonSchema[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  format?: string;
  minItems?: number;
  maxItems?: number;
}

export interface McpToolContext {
  userId: string;
  dryRun: boolean;
  /** Explicit user confirmation for tools with `requiresConfirmation`. */
  confirmed?: boolean;
  signal?: AbortSignal;
}

export interface McpToolDefinition<TInput = unknown, TOutput = unknown> {
  /** snake_case, unique within a registry. */
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  /** Mutates or deletes state. */
  destructive: boolean;
  /** When true, non-dry-run invocations require `ctx.confirmed`. */
  requiresConfirmation?: boolean;
  handler: (input: TInput, ctx: McpToolContext) => Promise<TOutput>;
}

export type McpToolSummary = Omit<McpToolDefinition, "handler">;

export interface McpToolInvocation<TInput = unknown> {
  name: string;
  input: TInput;
  ctx: McpToolContext;
}

export type McpToolResult<TOutput = unknown> = { ok: true; output: TOutput } | { ok: false; error: string };

export interface McpToolRegistry {
  register<TInput, TOutput>(tool: McpToolDefinition<TInput, TOutput>): void;
  unregister(name: string): void;
  list(): McpToolSummary[];
  get(name: string): McpToolSummary | undefined;
  invoke(name: string, input: unknown, ctx: McpToolContext): Promise<McpToolResult>;
}

const SNAKE_CASE = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;

export function isSnakeCase(name: string): boolean {
  return SNAKE_CASE.test(name);
}

/** Handler input is erased to `never` so tools with any input type can share one map. */
type StoredTool = McpToolDefinition<never, unknown>;

function summarize(tool: StoredTool): McpToolSummary {
  const { name, title, description, inputSchema, destructive, requiresConfirmation } = tool;
  const summary: McpToolSummary = { name, title, description, inputSchema, destructive };
  if (requiresConfirmation !== undefined) summary.requiresConfirmation = requiresConfirmation;
  return summary;
}

export function createMcpToolRegistry(): McpToolRegistry {
  const tools = new Map<string, StoredTool>();

  return {
    register(tool) {
      if (!isSnakeCase(tool.name)) {
        throw new Error(`Tool name "${tool.name}" must be snake_case`);
      }
      if (tools.has(tool.name)) {
        throw new Error(`Tool "${tool.name}" is already registered`);
      }
      tools.set(tool.name, tool);
    },
    unregister(name) {
      tools.delete(name);
    },
    list() {
      return [...tools.values()].map(summarize);
    },
    get(name) {
      const tool = tools.get(name);
      return tool ? summarize(tool) : undefined;
    },
    async invoke(name, input, ctx) {
      const tool = tools.get(name);
      if (!tool) return { ok: false, error: `Unknown tool "${name}"` };
      if (tool.destructive && tool.requiresConfirmation && !ctx.dryRun && !ctx.confirmed) {
        return { ok: false, error: `Tool "${name}" requires confirmation` };
      }
      if (ctx.signal?.aborted) return { ok: false, error: "Aborted" };
      try {
        const output = await tool.handler(input as never, ctx);
        return { ok: true, output };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  };
}
