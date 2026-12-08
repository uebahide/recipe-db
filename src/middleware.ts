import type { NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/middleware";

export async function middleware(request: NextRequest) {
  return updateSession(request);
}

export const config = {
  // /api/mcp と /.well-known は AI クライアント用（Bearer トークンで認証するので、ログイン画面へ飛ばさない）
  matcher: ["/((?!api/mcp|\\.well-known|_next/static|_next/image|favicon.ico|app-icon.svg|manifest.webmanifest|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
};
