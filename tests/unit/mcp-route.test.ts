import { describe, expect, it, vi } from "vitest";

/**
 * Route MCP de bout en bout, clé et bibliothèque simulées : la portée « write » d'une clé autorisée traverse withMcpAuth
 * et le SDK jusqu'aux outils d'ajout ; sans elle, ils refusent sans rien écrire.
 */
const keys = vi.hoisted(() => ({ verifyKey: vi.fn() }));
const favorites = vi.hoisted(() => ({
  listFavoriteIds: vi.fn(async () => [] as string[]),
  addFavorite: vi.fn(async () => undefined),
  snapshotsByIds: vi.fn(async (ids: readonly string[]) => ids.map((id) => ({ id, title: `Titre ${id}` }))),
  snapshotById: vi.fn(async (id: string) => ({ id, title: `Titre ${id}` })),
  storedCheck: vi.fn(async () => null),
}));
vi.mock("@/lib/api-keys", () => keys);
vi.mock("@/lib/favorites", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/favorites")>()), ...favorites }));

const { POST } = await import("@/app/api/mcp/route");

let id = 0;
async function rpc(method: string, params: Record<string, unknown> = {}) {
  const res = await POST(
    new Request("https://sextant.test/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer sxt_${"a".repeat(43)}`,
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
    }),
  );
  const raw = await res.text();
  // JSON, ou flux SSE (« data: {…} ») selon la négociation du transport.
  const json = raw.trim().startsWith("{") ? raw : (raw.split("\n").find((l) => l.startsWith("data: "))?.slice(6) ?? "null");
  return { status: res.status, body: JSON.parse(json) as { result?: Record<string, unknown>; error?: unknown } };
}

const asKey = (canWrite: boolean) => keys.verifyKey.mockResolvedValue({ uid: `u${id}`, keyId: "k".repeat(64), canWrite });

describe("route MCP : outils d'ajout et droit de la clé", () => {
  it("tools/list annonce les trois outils d'ajout comme écritures non destructives", async () => {
    asKey(false);
    const { status, body } = await rpc("tools/list");
    expect(status).toBe(200);
    const tools = (body.result?.tools ?? []) as { name: string; annotations?: Record<string, boolean> }[];
    for (const name of ["add_to_favorites", "create_list", "add_to_list"]) {
      expect(tools.find((t) => t.name === name)?.annotations, name).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    }
    expect(tools.find((t) => t.name === "get_my_favorites")?.annotations).toMatchObject({ readOnlyHint: true });
  });

  it("clé en lecture seule : refus signalé comme erreur, rien n'est lu ni écrit", async () => {
    asKey(false);
    const { body } = await rpc("tools/call", { name: "add_to_favorites", arguments: { article_ids: ["W123"] } });
    expect(body.result).toMatchObject({ isError: true });
    expect(JSON.stringify(body.result)).toContain("lecture seule");
    expect(favorites.listFavoriteIds).not.toHaveBeenCalled();
    expect(favorites.addFavorite).not.toHaveBeenCalled();
  });

  it("clé autorisée : l'article est enregistré pour le compte de la clé", async () => {
    asKey(true);
    const uid = `u${id}`;
    const { body } = await rpc("tools/call", { name: "add_to_favorites", arguments: { article_ids: ["W123"] } });
    expect(body.result?.isError).not.toBe(true);
    expect(JSON.stringify(body.result)).toContain("1 article(s) ajouté(s) aux favoris");
    expect(favorites.addFavorite).toHaveBeenCalledWith(uid, expect.objectContaining({ id: "W123" }), true);
  });
});
