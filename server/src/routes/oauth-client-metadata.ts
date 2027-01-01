import { Router } from "express";

/** Public origin used to build OAuth redirect URIs and the CIMD client id. Never hard-coded. */
export function configuredPublicOrigin(): string | null {
  const raw = (
    process.env.PAPERCLIP_PUBLIC_URL?.trim()
    || process.env.PAPERCLIP_AUTH_PUBLIC_BASE_URL?.trim()
    || process.env.BETTER_AUTH_URL?.trim()
    || process.env.BETTER_AUTH_BASE_URL?.trim()
  );
  if (!raw) return null;
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

export const OAUTH_CLIENT_METADATA_PATH = "/oauth/mcp-client.json";

/**
 * Client ID Metadata Document (CIMD) that hosted MCP authorization servers fetch to learn
 * about Agents Studio. Public and unauthenticated by design: the client_id is this URL.
 */
export function oauthClientMetadataRoutes() {
  const router = Router();
  router.get(OAUTH_CLIENT_METADATA_PATH, (_req, res) => {
    const origin = configuredPublicOrigin();
    if (!origin) {
      res.status(503).json({ error: "Public URL is not configured", code: "public_url_not_configured" });
      return;
    }
    res.set("Cache-Control", "public, max-age=300");
    res.json({
      client_id: new URL(OAUTH_CLIENT_METADATA_PATH, origin).toString(),
      client_name: "Agents Studio",
      client_uri: origin,
      redirect_uris: [new URL("/api/tools/oauth/callback", origin).toString()],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
  });
  return router;
}
