import { protectedResourceMetadata, publicOrigin } from "@/lib/mcp/auth";

// MCP クライアントが「どこでログインすればいいか」を見つけるための情報（RFC 9728）
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return Response.json(protectedResourceMetadata(publicOrigin(request)), {
    headers: { "access-control-allow-origin": "*", "cache-control": "public, max-age=3600" },
  });
}
