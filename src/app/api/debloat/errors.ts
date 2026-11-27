import { NextResponse } from "next/server";
import type { DockerClient } from "@/lib/docker/types";
import { dockerUnreachableMessage, isDockerUnreachable } from "./service";

export function dockerErrorResponse(client: DockerClient, err: unknown): NextResponse {
  if (client.mode === "docker" && isDockerUnreachable(err)) {
    return NextResponse.json({ error: dockerUnreachableMessage() }, { status: 503 });
  }
  console.error("debloat: docker request failed", err);
  const message = err instanceof Error && err.message ? err.message : "Docker request failed";
  return NextResponse.json({ error: `Docker returned an error: ${message}` }, { status: 500 });
}
