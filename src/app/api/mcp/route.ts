import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { authenticate, publicOrigin, resourceMetadataUrl } from "@/lib/mcp/auth";
import { buildMcpServer } from "@/lib/mcp/server";
import { assertSupabaseEnv } from "@/lib/supabase/env";

// AI（Claude など）向けの MCP エンドポイント（Streamable HTTP, ステートレス）。
// 接続先 URL: https://<アプリのドメイン>/api/mcp

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function unauthorized(request: Request) {
  const origin = publicOrigin(request);
  return new Response(JSON.stringify({ error: "unauthorized", error_description: "ログインが必要です" }), {
    status: 401,
    headers: {
      "content-type": "application/json",
      "www-authenticate": `Bearer resource_metadata="${resourceMetadataUrl(origin)}"`,
    },
  });
}

async function handle(request: Request) {
  assertSupabaseEnv();
  const auth = await authenticate(request);
  if (!auth) return unauthorized(request);

  const server = buildMcpServer(auth.supabase, { userId: auth.user.id, appUrl: publicOrigin(request) });
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request, {
      authInfo: { token: auth.token, clientId: "", scopes: [], extra: { userId: auth.user.id } },
    });
  } finally {
    // ステートレスなので、1リクエストごとに片付ける（JSON 応答なので返す前に処理は終わっている）
    await transport.close();
    await server.close();
  }
}

export { handle as GET, handle as POST, handle as DELETE };
