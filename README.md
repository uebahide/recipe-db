# レシピDB

作った料理を忘れないためのレシピ帳です。Next.js で作り、Vercel で動かし、iPhone のホーム画面に追加して使えます。

- 材料、手順（タイマー・注意点つき）、コツ、難易度、種類、季節・天気・シチュエーション、味（甘い・辛い・酸っぱい…）を記録
- 季節・種類・味・時間・お気に入りで絞り込み、迷ったときに探せる
- 作った回数から熟練度（未挑戦 → 初挑戦 → 練習中 → 得意 → 十八番）を表示
- AI（Claude など）から MCP でレシピを追加・検索できる（下の「AI から使う（MCP）」）
- 今後: 調理モードと調理記録（STEP 2）、天気や気分から AI が今日の一品を選ぶ・料理の傾向分析（STEP 3）

## データベース

Supabase の **uchinooshi** プロジェクトを「うちの推し」アプリと共有しています。

- このアプリのテーブルはすべて `recipe` スキーマにあります（`recipes` / `ingredients` / `steps` / `cook_logs` / `ai_picks` / `ai_insights`、熟練度はビュー `recipe_stats`）
- ログインは共通（`auth.users`）。うちの推しのアカウントでそのまま入れます
- 写真は Storage の `recipe-photos` バケット（非公開）に `<user_id>/<recipe_id>.jpg` で保存
- テーブルの変更は **このリポジトリではなく** [uebahide/supabase-db](https://github.com/uebahide/supabase-db) の `supabase/migrations` に追加します

アプリ側は `src/lib/supabase/env.ts` の `supabaseSchema = "recipe"` で、どのスキーマを読むかを決めています。

## 動かし方

```bash
cp .env.example .env.local   # uchinooshi の URL と anon (publishable) キーを入れる
npm install
npm run dev
```

## Vercel

1. Vercel でこのリポジトリを Import
2. Environment Variables に `NEXT_PUBLIC_SUPABASE_URL` と `NEXT_PUBLIC_SUPABASE_ANON_KEY`（uchinooshi の値）を設定
3. Supabase の Authentication > URL Configuration > Redirect URLs に `https://<vercel のドメイン>/**` を追加

## AI から使う（MCP）

`https://<vercel のドメイン>/api/mcp` が MCP サーバーです。Claude などの AI に「このレシピを登録して」と頼むと、レシピDBに直接保存されます。

| ツール | できること |
| --- | --- |
| `add_recipe` | レシピを1件登録（材料・手順・難易度・味・季節・天気・シチュエーション・タグ・コツ）。同じ名前のレシピがあれば登録せずに知らせる |
| `search_recipes` | キーワード（料理名・説明・材料名）や種類・季節・天気・時間・お気に入りで探す |
| `get_recipe` | 1件の材料・手順・熟練度などをすべて返す |

ログインは Supabase Auth の OAuth 2.1 サーバーを使います。AI アプリが接続するとレシピDBの「接続の確認」画面（`/oauth/consent`）が開き、許可するとそのアカウントのレシピだけを読み書きできます（RLS がそのまま効きます）。

### 最初に一度だけ: Supabase の設定

1. Authentication > OAuth Server で OAuth 2.1 サーバーを有効にする
   - Authorization Path: `/oauth/consent`
   - Dynamic client registration（動的クライアント登録）を有効にする（Claude はこれで自分を登録します）
2. Authentication > URL Configuration の **Site URL** を、このアプリの Vercel のドメインにする
   - 確認画面の URL は「Site URL + Authorization Path」になります。Site URL がうちの推しのドメインのままだと、確認画面が開きません

### Claude につなぐ

- Claude（claude.ai / アプリ）: 設定 > コネクタ > カスタムコネクタを追加 で URL に `https://<vercel のドメイン>/api/mcp` を入れ、「接続」から許可する
- Claude Code: `claude mcp add --transport http recipe-db https://<vercel のドメイン>/api/mcp` のあと、`/mcp` から認証する

### しくみ（開発メモ）

- `src/app/api/mcp/route.ts`: Streamable HTTP（ステートレス）。`Authorization: Bearer <Supabase のアクセストークン>` がないと 401 と `WWW-Authenticate` を返す
- `src/app/.well-known/oauth-protected-resource/[[...path]]/route.ts`: 認可サーバー（`<SUPABASE_URL>/auth/v1`）の場所を AI クライアントに教える
- `src/lib/mcp/server.ts`: ツールの中身。ログインしたユーザーとして動く Supabase クライアントで読み書きする
- `src/app/oauth/consent`: 接続の確認画面と、許可・拒否の処理
