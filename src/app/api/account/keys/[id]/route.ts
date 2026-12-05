import { NextResponse } from "next/server";
import { PRIVATE, requireFreshLogin, requireUser, serverError } from "@/lib/api/guard";
import { revokeKey, setKeyWrite } from "@/lib/api-keys";
import { API_KEY_ID } from "@/lib/api-keys-shared";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Accorde ou retire l'écriture (ajouts de favoris et de listes par les outils MCP). Corps : { canWrite }. L'accorder
 * exige, comme la création d'une clé, une connexion Google récente (SEC-09) : la clé survit à la session, un cookie copié
 * ne doit pas suffire à l'étendre. La retirer ne demande rien de plus.
 */
export async function PATCH(req: Request, ctx: Ctx) {
  const { user, refused } = await requireUser(req, { bucket: "keys", maxBody: 1_024 });
  if (refused) return refused;
  const { id } = await ctx.params;
  if (!API_KEY_ID.test(id)) return NextResponse.json({ error: "Clé invalide." }, { status: 400 });
  let canWrite: unknown;
  try {
    canWrite = ((await req.json()) as { canWrite?: unknown }).canWrite;
  } catch {
    /* corps invalide */
  }
  if (typeof canWrite !== "boolean") return NextResponse.json({ error: "Corps invalide." }, { status: 400 });
  if (canWrite) {
    const stale = await requireFreshLogin(user, "account.keys.id.recheck");
    if (stale) return stale;
  }
  try {
    if (!(await setKeyWrite(user.uid, id, canWrite))) return NextResponse.json({ error: "Clé introuvable." }, { status: 404 });
    return NextResponse.json({ ok: true, canWrite }, { headers: PRIVATE });
  } catch (e) {
    return serverError("account.keys.id.PATCH", e, "La modification a échoué.");
  }
}

/** Révoque une clé : elle cesse de fonctionner immédiatement. */
export async function DELETE(req: Request, ctx: Ctx) {
  const { user, refused } = await requireUser(req);
  if (refused) return refused;
  const { id } = await ctx.params;
  if (!API_KEY_ID.test(id)) return NextResponse.json({ error: "Clé invalide." }, { status: 400 });
  try {
    if (!(await revokeKey(user.uid, id))) return NextResponse.json({ error: "Clé introuvable." }, { status: 404 });
    return NextResponse.json({ ok: true }, { headers: PRIVATE });
  } catch (e) {
    return serverError("account.keys.id.DELETE", e, "La révocation a échoué.");
  }
}
