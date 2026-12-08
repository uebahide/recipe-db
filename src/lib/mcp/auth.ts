import { createClient } from "@supabase/supabase-js";
import { supabaseKey, supabaseSchema, supabaseUrl } from "@/lib/supabase/env";

// MCP の認証は Supabase Auth の OAuth 2.1 サーバーに任せる。
// AI クライアントが受け取るアクセストークンは普通の Supabase のユーザー用 JWT なので、
// それをそのまま付けて DB を読むと RLS が効き、本人のレシピだけを扱える。

export const MCP_PATH = "/api/mcp";
export const authServerUrl = () => `${supabaseUrl.replace(/\/$/, "")}/auth/v1`;

/** Vercel などのプロキシ越しでも、外から見た URL の origin を返す */
export function publicOrigin(request: Request) {
  const url = new URL(request.url);
  const host = request.headers.get("x-forwarded-host") ?? url.host;
  const proto = request.headers.get("x-forwarded-proto")?.split(",")[0] ?? url.protocol.replace(":", "");
  return `${proto}://${host}`;
}

export const resourceMetadataUrl = (origin: string) => `${origin}/.well-known/oauth-protected-resource${MCP_PATH}`;

export function protectedResourceMetadata(origin: string) {
  return {
    resource: `${origin}${MCP_PATH}`,
    authorization_servers: [authServerUrl()],
    bearer_methods_supported: ["header"],
    scopes_supported: ["openid", "email", "profile"],
    resource_name: "レシピDB",
  };
}

/** Authorization: Bearer <token> を確かめ、そのユーザーとして動く Supabase クライアントを返す */
export async function authenticate(request: Request) {
  const header = request.headers.get("authorization") ?? "";
  const token = header.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  if (!token) return null;

  const supabase = createClient(supabaseUrl, supabaseKey, {
    db: { schema: supabaseSchema },
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user) return null;
  return { supabase, user: data.user, token };
}
