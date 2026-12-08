import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

// 確認画面の「許可する／許可しない」を Supabase に伝え、AI アプリへ戻す
export async function POST(request: Request) {
  const form = await request.formData();
  const authorizationId = String(form.get("authorization_id") ?? "");
  const decision = form.get("decision");
  const origin = new URL(request.url).origin;
  if (!authorizationId) return NextResponse.redirect(`${origin}/oauth/consent`, 303);

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.redirect(`${origin}/login?next=${encodeURIComponent(`/oauth/consent?authorization_id=${authorizationId}`)}`, 303);
  }

  const { data, error } =
    decision === "approve"
      ? await supabase.auth.oauth.approveAuthorization(authorizationId, { skipBrowserRedirect: true })
      : await supabase.auth.oauth.denyAuthorization(authorizationId, { skipBrowserRedirect: true });

  if (error || !data?.redirect_url) {
    return NextResponse.redirect(`${origin}/oauth/consent?authorization_id=${encodeURIComponent(authorizationId)}`, 303);
  }
  return NextResponse.redirect(data.redirect_url, 303);
}
