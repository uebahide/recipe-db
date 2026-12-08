import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

// メールのログインリンクから戻ってきたときに、コードをセッションに交換する
export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  // 確認メールから戻ったあと、元のページ（AI 接続の確認画面など）へ戻す。サイト内のパスだけ受け付ける
  const nextParam = searchParams.get("next") ?? "/";
  const next = /^\/(?![\/\\])/.test(nextParam) ? nextParam : "/";

  if (code) {
    const supabase = await createClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) return NextResponse.redirect(`${origin}${next}`);
  }
  return NextResponse.redirect(`${origin}/login?error=link`);
}
