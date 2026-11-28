import { NextResponse, type NextRequest } from "next/server";
import type { z } from "zod";
import { assertSameOrigin, isAuthError, requireApiUser } from "@/lib/auth/guards";
import type { User } from "@/lib/db/schema";
import { ServiceError } from "@/lib/errors";

/** Shared helpers for v3 route handlers: `{ error, code?, hint?, field? }` everywhere. */

export const NO_STORE = { "Cache-Control": "no-store" } as const;

export function errorJson(
  status: number,
  error: string,
  details: { code?: string; hint?: string; field?: string } = {},
): NextResponse {
  return NextResponse.json(
    {
      error,
      ...(details.code ? { code: details.code } : {}),
      ...(details.hint ? { hint: details.hint } : {}),
      ...(details.field ? { field: details.field } : {}),
    },
    { status },
  );
}

/** Session guard (+ same-origin check for mutations). Returns the user or an error response. */
export async function guard(req: NextRequest, opts: { mutating?: boolean } = {}): Promise<User | NextResponse> {
  if (opts.mutating) {
    const forbidden = assertSameOrigin(req);
    if (forbidden) return forbidden;
  }
  return requireApiUser(req);
}

export { isAuthError };

/** Parse a JSON body with a zod schema. Returns data or a 400 response naming the field. */
export async function parseBody<T extends z.ZodType>(
  req: NextRequest,
  schema: T,
): Promise<{ data: z.infer<T> } | { response: NextResponse }> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return { response: errorJson(400, "Invalid JSON", { code: "invalid_json" }) };
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path?.length ? issue.path.join(".") : undefined;
    return {
      response: errorJson(400, issue?.message ?? "Invalid request", { code: "invalid_request", field }),
    };
  }
  return { data: parsed.data };
}

/** Map thrown errors to JSON. Unknown errors are logged and become a generic 500. */
export function handleError(err: unknown, fallback: string): NextResponse {
  if (err instanceof ServiceError) {
    return errorJson(err.status, err.message, { code: err.code, hint: err.hint, field: err.field });
  }
  console.error(fallback, err);
  return errorJson(500, fallback, { code: "internal" });
}
