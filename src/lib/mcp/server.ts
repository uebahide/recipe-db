import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { CATEGORIES, CUISINES, MASTERY, SEASONS, SITUATION_SUGGESTIONS, TASTES, WEATHERS, label, totalMinutes } from "@/lib/labels";
import { loadRecipe } from "@/lib/load-recipe";
import { loadStats } from "@/lib/recipes";
import type { Recipe } from "@/lib/types";

// AI（Claude など）からレシピDBを読み書きするための MCP ツール。
// supabase は「ログインしたユーザーとして」動くクライアントなので、RLS で自分のレシピだけが見える・書ける。

type Db = SupabaseClient<any, "recipe">;

const values = (list: [string, string][]) => list.map(([v]) => v) as [string, ...string[]];
const legend = (list: [string, string][]) => list.map(([v, l]) => `${v}=${l}`).join(", ");

const Category = z.enum(values(CATEGORIES)).describe(`料理の種類: ${legend(CATEGORIES)}`);
const Cuisine = z.enum(values(CUISINES)).describe(`ジャンル: ${legend(CUISINES)}`);
const Season = z.enum(values(SEASONS)).describe(legend(SEASONS));
const Weather = z.enum(values(WEATHERS)).describe(legend(WEATHERS));
const Level = z.number().int().min(0).max(5);
const Minutes = z.number().int().min(0).max(32767);

const ingredientSchema = z.object({
  name: z.string().min(1).describe("材料名。例: 豚バラ肉"),
  amount: z.string().optional().describe("分量。例: 200g、大さじ1、少々"),
  group_label: z.string().optional().describe("まとめる見出し。例: A、タレ、下味"),
  note: z.string().optional().describe("補足。例: 室温に戻す"),
});

const stepSchema = z.union([
  z.string().min(1),
  z.object({
    body: z.string().min(1).describe("手順の本文"),
    timer_sec: z.number().int().min(1).optional().describe("この手順で使うタイマー（秒）。例: 中火で5分なら 300"),
    caution: z.string().optional().describe("この手順の注意点"),
  }),
]);

const addRecipeShape = {
  title: z.string().min(1).describe("料理名"),
  description: z.string().optional().describe("ひとことメモ・どんな料理か"),
  category: Category.default("main"),
  cuisine: Cuisine.optional(),
  difficulty: z.number().int().min(1).max(5).default(2).describe("難易度 1（かんたん）〜5（むずかしい）"),
  servings: z.number().int().min(1).max(100).optional().describe("何人分か"),
  prep_min: Minutes.optional().describe("下ごしらえの時間（分）"),
  cook_min: Minutes.optional().describe("加熱・調理の時間（分）"),
  taste: z
    .object({
      sweet: Level.optional(),
      salty: Level.optional(),
      sour: Level.optional(),
      spicy: Level.optional(),
      umami: Level.optional(),
      rich: Level.optional(),
    })
    .optional()
    .describe(`味の傾向をそれぞれ 0〜5 で: sweet=甘い, salty=しょっぱい, sour=酸っぱい, spicy=辛い, umami=旨み, rich=こってり`),
  seasons: z.array(Season).optional().describe(`作りたくなる季節: ${legend(SEASONS)}`),
  weathers: z.array(Weather).optional().describe(`合う天気: ${legend(WEATHERS)}`),
  situations: z.array(z.string()).optional().describe(`合うシチュエーション（自由入力）。よく使う言葉: ${SITUATION_SUGGESTIONS.join("、")}`),
  tags: z.array(z.string()).optional().describe("タグ（自由入力）"),
  tips: z.string().optional().describe("全体のコツ・注意点"),
  source_url: z.string().url().optional().describe("参考にしたページのURL"),
  is_favorite: z.boolean().optional().describe("お気に入りにするか"),
  ingredients: z.array(ingredientSchema).default([]).describe("材料（上から順に）"),
  steps: z.array(stepSchema).default([]).describe("作り方の手順（上から順に）。文字列だけでもよい"),
  allow_duplicate: z
    .boolean()
    .optional()
    .describe("同じ名前のレシピがすでにあっても追加するとき true。ふだんは指定しない（重複を見つけたら追加せずに知らせる）"),
};

const tasteColumn: Record<string, (typeof TASTES)[number][0]> = {
  sweet: "taste_sweet",
  salty: "taste_salty",
  sour: "taste_sour",
  spicy: "taste_spicy",
  umami: "taste_umami",
  rich: "taste_rich",
};

const text = (s: string) => ({ content: [{ type: "text" as const, text: s }] });
const fail = (s: string) => ({ content: [{ type: "text" as const, text: s }], isError: true });

/** PostgREST の or() フィルタや ilike を壊す文字を取り除く */
const cleanQuery = (q: string) => q.replace(/[,()*%_\\"]/g, " ").trim();

const PAGE = 1000;

/** PostgREST の1回の取得上限を超えても取りこぼさないよう、ページをめくって集める */
async function fetchAll<T>(
  page: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>,
  enough: (rows: T[]) => boolean = () => false,
): Promise<{ rows: T[] } | { error: string }> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) return { error: error.message };
    rows.push(...((data ?? []) as T[]));
    if (!data || data.length < PAGE || enough(rows)) return { rows };
  }
}

export function buildMcpServer(supabase: Db, opts: { userId: string; appUrl: string }) {
  const server = new McpServer(
    { name: "recipe-db", version: "1.0.0" },
    {
      instructions:
        "レシピDB（自分専用のレシピ帳）です。レシピを登録する前に search_recipes で同じ料理がないか確かめ、" +
        "add_recipe では材料と手順をできるだけ具体的に入れてください。値は英語のコード（category=main など）で渡します。",
    },
  );
  const recipeUrl = (id: string) => `${opts.appUrl}/recipes/${id}`;

  server.registerTool(
    "add_recipe",
    {
      title: "レシピを追加",
      description:
        "レシピDBに新しいレシピを1件登録する。材料・手順・難易度・味の傾向・季節・天気・シチュエーションなどをまとめて保存できる。" +
        "同じ名前のレシピがすでにある場合は登録せずに知らせる（allow_duplicate=true で強制登録）。",
      inputSchema: addRecipeShape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async (args) => {
      const title = args.title.trim();

      if (!args.allow_duplicate) {
        const { data: same } = await supabase.from("recipes").select("id, title").eq("title", title).limit(1);
        if (same && same.length > 0) {
          return text(
            `「${same[0].title}」はすでに登録されています（id: ${same[0].id}, ${recipeUrl(same[0].id)}）。` +
              "別のレシピとして追加するなら allow_duplicate=true を付けてもう一度呼んでください。",
          );
        }
      }

      const row: Record<string, unknown> = {
        user_id: opts.userId,
        title,
        description: args.description ?? null,
        category: args.category,
        cuisine: args.cuisine ?? null,
        difficulty: args.difficulty,
        servings: args.servings ?? null,
        prep_min: args.prep_min ?? null,
        cook_min: args.cook_min ?? null,
        seasons: [...new Set(args.seasons ?? [])],
        weathers: [...new Set(args.weathers ?? [])],
        situations: [...new Set((args.situations ?? []).map((s) => s.trim()).filter(Boolean))],
        tags: [...new Set((args.tags ?? []).map((s) => s.trim()).filter(Boolean))],
        tips: args.tips ?? null,
        source_url: args.source_url ?? null,
        is_favorite: args.is_favorite ?? false,
      };
      for (const [k, v] of Object.entries(args.taste ?? {})) {
        if (v !== undefined) row[tasteColumn[k]] = v;
      }

      const { data: created, error } = await supabase.from("recipes").insert(row).select("id").single();
      if (error || !created) return fail(`レシピを保存できませんでした: ${error?.message ?? "不明なエラー"}`);
      const id = created.id as string;

      const ingRows = args.ingredients.map((i, n) => ({
        recipe_id: id,
        user_id: opts.userId,
        position: n + 1,
        name: i.name.trim(),
        amount: i.amount?.trim() || null,
        group_label: i.group_label?.trim() || null,
        note: i.note?.trim() || null,
      }));
      const stRows = args.steps.map((s, n) => {
        const st = typeof s === "string" ? { body: s } : s;
        return {
          recipe_id: id,
          user_id: opts.userId,
          position: n + 1,
          body: st.body.trim(),
          timer_sec: "timer_sec" in st ? st.timer_sec ?? null : null,
          caution: "caution" in st ? st.caution?.trim() || null : null,
        };
      });
      const [ing, st] = await Promise.all([
        ingRows.length ? supabase.from("ingredients").insert(ingRows) : Promise.resolve({ error: null }),
        stRows.length ? supabase.from("steps").insert(stRows) : Promise.resolve({ error: null }),
      ]);
      const childError = ing.error ?? st.error;
      if (childError) {
        // 材料や手順が欠けたレシピを残さない
        await supabase.from("recipes").delete().eq("id", id);
        return fail(`材料・手順を保存できなかったため、登録を取り消しました: ${childError.message}`);
      }

      return text(
        `「${title}」を登録しました（材料 ${ingRows.length} 件、手順 ${stRows.length} 件）。\n` +
          `id: ${id}\n${recipeUrl(id)}`,
      );
    },
  );

  server.registerTool(
    "search_recipes",
    {
      title: "レシピを探す",
      description:
        "登録済みのレシピを探す。キーワードは料理名・説明・材料名に当たる。種類・季節・天気・シチュエーション・時間・お気に入りで絞り込める。" +
        "何も指定しなければ新しい順に一覧を返す。",
      inputSchema: {
        query: z.string().optional().describe("キーワード。料理名・説明・材料名から探す（例: 鶏もも、カレー）"),
        category: Category.optional(),
        cuisine: Cuisine.optional(),
        season: Season.optional(),
        weather: Weather.optional(),
        situation: z.string().optional().describe("シチュエーション（完全一致）"),
        favorite_only: z.boolean().optional(),
        max_total_min: z.number().int().min(1).optional().describe("下ごしらえ＋調理の合計がこの分数以内"),
        limit: z.number().int().min(1).max(100).default(20),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      const kw = args.query ? cleanQuery(args.query) : "";

      // キーワードは「料理名・説明」と「材料名」の2本の検索に分け、あとで合わせる（材料が何件当たっても取りこぼさない）
      const base = (by: "text" | "ingredient" | "none") => {
        let q =
          by === "ingredient"
            ? supabase.from("recipes").select("*, ingredients!inner(name)").ilike("ingredients.name", `%${kw}%`)
            : supabase.from("recipes").select("*");
        if (by === "text") q = q.or(`title.ilike.%${kw}%,description.ilike.%${kw}%`);
        if (args.category) q = q.eq("category", args.category);
        if (args.cuisine) q = q.eq("cuisine", args.cuisine);
        if (args.season) q = q.contains("seasons", [args.season]);
        if (args.weather) q = q.contains("weathers", [args.weather]);
        if (args.situation) q = q.contains("situations", [args.situation]);
        if (args.favorite_only) q = q.eq("is_favorite", true);
        return q.order("updated_at", { ascending: false }).order("id");
      };
      const modes = kw ? (["text", "ingredient"] as const) : (["none"] as const);

      const max = args.max_total_min;
      const fits = (r: Recipe) => {
        if (!max) return true;
        const t = totalMinutes(r);
        return t !== null && t <= max;
      };

      const results = await Promise.all(
        modes.map((m) =>
          max
            ? // 合計時間は DB で絞り込めないので、条件に合うものが上限まで集まるまでページをめくる
              fetchAll<Recipe>((from, to) => base(m).range(from, to), (rows) => rows.filter(fits).length >= args.limit)
            : base(m)
                .limit(args.limit)
                .then(({ data, error }) => (error ? { error: error.message } : { rows: (data ?? []) as Recipe[] })),
        ),
      );
      const failed = results.find((r): r is { error: string } => "error" in r);
      if (failed) return fail(`検索できませんでした: ${failed.error}`);

      const byId = new Map<string, Recipe>();
      for (const r of results.flatMap((x) => ("rows" in x && x.rows ? x.rows : []))) {
        if (fits(r) && !byId.has(r.id)) byId.set(r.id, r);
      }
      let recipes = [...byId.values()].sort((x, y) => (x.updated_at < y.updated_at ? 1 : x.updated_at > y.updated_at ? -1 : 0));
      recipes = recipes.slice(0, args.limit);
      if (recipes.length === 0) return text("条件に合うレシピは見つかりませんでした。");

      const stats = await loadStats(supabase);
      const list = recipes.map((r) => {
        const s = stats.get(r.id);
        return {
          id: r.id,
          title: r.title,
          category: label(CATEGORIES, r.category),
          cuisine: label(CUISINES, r.cuisine) || null,
          difficulty: r.difficulty,
          total_min: totalMinutes(r),
          seasons: r.seasons.map((v) => label(SEASONS, v)),
          situations: r.situations,
          favorite: r.is_favorite,
          mastery: MASTERY[s?.mastery ?? "untried"].label,
          cook_count: s?.cook_count ?? 0,
          url: recipeUrl(r.id),
        };
      });
      return text(`${list.length} 件見つかりました。\n${JSON.stringify(list, null, 2)}`);
    },
  );

  server.registerTool(
    "get_recipe",
    {
      title: "レシピの詳細",
      description: "レシピ1件の材料・手順・コツ・熟練度などをすべて返す。id は search_recipes で調べる。",
      inputSchema: { id: z.string().uuid().describe("レシピの id") },
      annotations: { readOnlyHint: true },
    },
    async ({ id }) => {
      const found = await loadRecipe(supabase, id);
      if (!found) return fail("そのレシピは見つかりませんでした。");
      const { recipe: r, ingredients, steps, stats } = found;
      const detail = {
        id: r.id,
        title: r.title,
        description: r.description,
        category: label(CATEGORIES, r.category),
        cuisine: label(CUISINES, r.cuisine) || null,
        difficulty: r.difficulty,
        servings: r.servings,
        prep_min: r.prep_min,
        cook_min: r.cook_min,
        taste: Object.fromEntries(TASTES.map(([k, l]) => [l, r[k]])),
        seasons: r.seasons.map((v) => label(SEASONS, v)),
        weathers: r.weathers.map((v) => label(WEATHERS, v)),
        situations: r.situations,
        tags: r.tags,
        tips: r.tips,
        source_url: r.source_url,
        favorite: r.is_favorite,
        mastery: MASTERY[stats?.mastery ?? "untried"].label,
        cook_count: stats?.cook_count ?? 0,
        avg_rating: stats?.avg_rating ?? null,
        last_cooked_on: stats?.last_cooked_on ?? null,
        ingredients,
        steps,
        url: recipeUrl(r.id),
      };
      return text(JSON.stringify(detail, null, 2));
    },
  );

  return server;
}
