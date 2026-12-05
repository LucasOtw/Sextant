import { afterEach, describe, expect, it, vi } from "vitest";
import type { McpServer } from "@modelcontextprotocol/server";
import { overLimit } from "@/lib/api/guard";
import { createCollection, listCollections } from "@/lib/collections";
import { addFavorite, listFavoriteIds } from "@/lib/favorites";
import { makeWork } from "../fixtures";
import { newUid, snap } from "./helpers";

/**
 * OpenAlex simulé. La requête groupée renvoie tout article, sauf W404 (inconnu), W503 et W504 ; relus un à un, W404
 * n'existe pas et W503, W504 font tomber OpenAlex.
 */
const OUT_OF_BATCH = new Set(["W404", "W503", "W504"]);
const openalex = vi.hoisted(() => ({ getWork: vi.fn(), getWorksForSnapshots: vi.fn() }));
vi.mock("@/lib/openalex", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/openalex")>()), ...openalex }));

type Result = { content: { text: string }[]; isError?: boolean };
type Handler = (args: Record<string, unknown>, ctx: unknown) => Promise<Result>;
const tools = new Map<string, { annotations?: { readOnlyHint?: boolean }; handler: Handler }>();
const { registerSextantTools } = await import("@/lib/mcp-tools");
registerSextantTools({
  registerTool: (name: string, def: { annotations?: { readOnlyHint?: boolean } }, handler: Handler) => tools.set(name, { ...def, handler }),
} as unknown as McpServer);

/** Contexte d'appel tel que la route le prépare (app/api/mcp/route.ts) : portée « write » pour une clé autorisée. */
const ctx = (uid: string, write: boolean) => ({ http: { authInfo: { scopes: write ? ["read", "write"] : ["read"], extra: { uid } } } });

async function call(name: string, args: Record<string, unknown>, c: unknown) {
  const r = await tools.get(name)!.handler(args, c);
  return { text: r.content.map((x) => x.text).join("\n"), isError: r.isError === true };
}

const work = (id: string) => makeWork({ id: `https://openalex.org/${id}`, title: `Titre ${id}`, display_name: `Titre ${id}` });

function stubOpenAlex() {
  openalex.getWorksForSnapshots.mockImplementation(async (ids: string[]) => ids.filter((id) => !OUT_OF_BATCH.has(id)).map(work));
  openalex.getWork.mockImplementation(async (id: string) => {
    if (id === "W503" || id === "W504") throw new Error("OpenAlex 503");
    return id === "W404" ? null : work(id);
  });
}

describe("outils MCP d'ajout (émulateur)", () => {
  afterEach(() => {
    openalex.getWork.mockReset();
    openalex.getWorksForSnapshots.mockReset();
  });

  it("clé en lecture seule : tout outil qui écrit refuse, et rien n'est écrit", async () => {
    stubOpenAlex();
    const uid = newUid();
    await createCollection(uid, "Sujet voix");
    const writers = [...tools].filter(([, t]) => t.annotations?.readOnlyHint === false).map(([name]) => name);
    expect(writers.sort()).toEqual(["add_to_favorites", "add_to_list", "create_list"]);
    const args = { article_ids: ["W11"], name: "Autre", list: "Sujet voix" };
    for (const name of writers) {
      const r = await call(name, args, ctx(uid, false));
      expect(r.isError, name).toBe(true);
      expect(r.text, name).toContain("lecture seule");
    }
    expect(await listFavoriteIds(uid)).toEqual([]);
    expect((await listCollections(uid)).map((l) => [l.name, l.articleIds])).toEqual([["Sujet voix", []]]);
    expect(openalex.getWorksForSnapshots).not.toHaveBeenCalled();
  });

  it("add_to_favorites : ajoute, nomme les déjà présents, les introuvables et ceux qu'OpenAlex n'a pas servis", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stubOpenAlex();
    const uid = newUid();
    await addFavorite(uid, snap(10));
    const r = await call("add_to_favorites", { article_ids: ["w20", "W10", "W404", "W503", "W504", "W20"] }, ctx(uid, true));
    expect(r.isError).toBe(false);
    expect(r.text).toContain("1 article(s) ajouté(s) aux favoris :\n- Titre W20 — W20");
    expect(r.text).toContain("Déjà en favoris : W10.");
    expect(r.text).toContain("Introuvables dans OpenAlex : W404.");
    expect(r.text).toContain("OpenAlex ne répond pas : réessayez plus tard. Non traités : W503, W504.");
    expect(await listFavoriteIds(uid)).toEqual(["W10", "W20"]);
    // Une requête groupée, sans le favori déjà présent ; relus seuls ensuite : les absents, jusqu'à la panne.
    expect(openalex.getWorksForSnapshots).toHaveBeenCalledExactlyOnceWith(["W20", "W404", "W503", "W504"]);
    expect(openalex.getWork.mock.calls.map(([id]) => id)).toEqual(["W404", "W503"]);
  });

  it("OpenAlex en panne : une seule tentative, un favori déjà stocké se range quand même", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    openalex.getWorksForSnapshots.mockRejectedValue(new Error("OpenAlex 503"));
    const uid = newUid();
    await addFavorite(uid, snap(12));
    const list = await createCollection(uid, "Sujet voix");
    const r = await call("add_to_list", { list: "Sujet voix", article_ids: ["W12", "W13"] }, ctx(uid, true));
    expect(r.text).toContain("1 article(s) rangé(s) dans « Sujet voix » (et dans les favoris) :\n- Article 12 — W12");
    expect(r.text).toContain("OpenAlex ne répond pas : réessayez plus tard. Non traités : W13.");
    expect((await listCollections(uid)).find((l) => l.id === list.id)?.articleIds).toEqual(["W12"]);
    expect(openalex.getWork).not.toHaveBeenCalled();
  });

  it("add_to_favorites : au-delà du rythme des favoris du site, le reste est rendu comme non traité", async () => {
    stubOpenAlex();
    const uid = newUid();
    for (let i = 0; i < 89; i++) overLimit("mcp-write", uid);
    const r = await call("add_to_favorites", { article_ids: ["W31", "W32", "W33"] }, ctx(uid, true));
    expect(r.text).toContain("1 article(s) ajouté(s) aux favoris");
    expect(r.text).toContain("Trop d'ajouts en une minute : réessayez dans une minute. Non traités : W32, W33.");
    expect(await listFavoriteIds(uid)).toEqual(["W31"]);
  });

  it("create_list : crée la liste, puis la renvoie au lieu d'un doublon (accents et casse ignorés)", async () => {
    const uid = newUid();
    const first = await call("create_list", { name: "Sujet voix", description: "Articles sur la voix" }, ctx(uid, true));
    expect(first.text).toContain("Liste « Sujet voix » créée");
    const again = await call("create_list", { name: "  sujet VOIX " }, ctx(uid, true));
    expect(again.text).toContain("existe déjà");
    const lists = await listCollections(uid);
    expect(lists.map((l) => [l.name, l.description])).toEqual([["Sujet voix", "Articles sur la voix"]]);
  });

  it("add_to_list : range dans la liste et dans les favoris ; un nom partiel ambigu ne désigne aucune liste", async () => {
    stubOpenAlex();
    const uid = newUid();
    const voice = await createCollection(uid, "Sujet voix");
    await createCollection(uid, "Voix chantée");

    const ambiguous = await call("add_to_list", { list: "voix", article_ids: ["W3"] }, ctx(uid, true));
    expect(ambiguous.isError).toBe(true);
    expect(ambiguous.text).toContain("« Sujet voix », « Voix chantée »");
    expect(await listFavoriteIds(uid)).toEqual([]);

    const r = await call("add_to_list", { list: "sujet voix", article_ids: ["W3", "W4"] }, ctx(uid, true));
    expect(r.text).toContain("2 article(s) rangé(s) dans « Sujet voix » (et dans les favoris)");
    const again = await call("add_to_list", { list: voice.id, article_ids: ["W3"] }, ctx(uid, true));
    expect(again.text).toContain("Déjà dans la liste : W3.");

    const lists = await listCollections(uid);
    expect(lists.find((l) => l.id === voice.id)?.articleIds).toEqual(["W3", "W4"]);
    expect(lists.find((l) => l.name === "Voix chantée")?.articleIds).toEqual([]);
    expect(await listFavoriteIds(uid)).toEqual(["W3", "W4"]);
  });
});
