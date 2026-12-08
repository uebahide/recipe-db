import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

// AI（Claude など）が「レシピDBに接続していいですか」と聞いてきたときの確認画面。
// Supabase の OAuth サーバーが authorization_id を付けてここへ送ってくる。
export const dynamic = "force-dynamic";

const SCOPE_LABELS: Record<string, string> = {
  openid: "あなたのアカウントであることの確認",
  email: "メールアドレス",
  profile: "プロフィール",
};

export default async function ConsentPage({ searchParams }: { searchParams: Promise<{ authorization_id?: string }> }) {
  const { authorization_id: authorizationId } = await searchParams;
  if (!authorizationId) {
    return (
      <main className="login">
        <h1>接続の確認</h1>
        <p className="err">リンクが正しくありません。AI アプリから接続をやり直してください。</p>
      </main>
    );
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(`/oauth/consent?authorization_id=${authorizationId}`)}`);

  const { data, error } = await supabase.auth.oauth.getAuthorizationDetails(authorizationId);
  if (error || !data) {
    return (
      <main className="login">
        <h1>接続の確認</h1>
        <p className="err">この接続リクエストは無効か、期限が切れています。AI アプリから接続をやり直してください。</p>
        {error && <p className="muted">{error.message}</p>}
      </main>
    );
  }
  // 以前に許可済みなら、そのまま AI アプリへ戻す
  if (!("authorization_id" in data)) redirect(data.redirect_url);

  const scopes = (data.scope ?? "").split(" ").filter(Boolean);
  return (
    <main className="login">
      <h1>接続の確認</h1>
      <p>
        <strong>{data.client.name || "AI アプリ"}</strong> が、あなたのレシピDBに接続しようとしています。
        許可すると、この AI があなたとしてレシピを探したり、新しいレシピを追加したりできるようになります。
      </p>
      <form method="post" action="/oauth/consent/decision">
        <input type="hidden" name="authorization_id" value={authorizationId} />
        <p className="label">アカウント</p>
        <p>{user.email}</p>
        {scopes.length > 0 && (
          <>
            <p className="label">渡す情報</p>
            <ul style={{ margin: 0, paddingLeft: 20 }}>
              {scopes.map((s) => (
                <li key={s}>{SCOPE_LABELS[s] ?? s}</li>
              ))}
            </ul>
          </>
        )}
        <p className="label">戻り先</p>
        <p className="muted" style={{ wordBreak: "break-all", fontSize: ".85rem" }}>{data.redirect_uri}</p>
        <button className="btn primary" name="decision" value="approve" style={{ justifyContent: "center", padding: "10px 16px" }}>
          許可する
        </button>
        <button className="btn ghost" name="decision" value="deny" style={{ justifyContent: "center", padding: "10px 16px" }}>
          許可しない
        </button>
      </form>
    </main>
  );
}
