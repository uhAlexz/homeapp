import { getIntegrationSecret } from "@/lib/integrations/service";
import { getGitProvider, type GitProvider } from "@/lib/git/providers";
import type { Integration } from "@/lib/db/schema";

/** Resolve an integration row to a configured git provider (token decrypted server-side). */
export async function providerForIntegration(id: string): Promise<{ integration: Integration; provider: GitProvider }> {
  const { integration, token } = await getIntegrationSecret(id);
  const provider = await getGitProvider(integration, token);
  return { integration, provider };
}
