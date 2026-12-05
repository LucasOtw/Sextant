import "server-only";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { overLimit } from "@/lib/api/guard";
import { addToCollection, CollectionNotFoundError, CollectionsLimitError, createCollection, listCollections } from "@/lib/collections";
import { MAX_COLLECTION_DESCRIPTION, MAX_COLLECTION_NAME, sanitizeCollectionDescription, sanitizeCollectionName, type Collection } from "@/lib/collections-shared";
import { formatApa } from "@/lib/citation";
import { citationFromWork, type Favorite, type FavoriteSnapshot } from "@/lib/favorites-shared";
import {
  addFavorite,
  countFavorites,
  findFavorites,
  FavoritesLimitError,
  getFavoritesByIds,
  listFavoriteIds,
  listFavorites,
  snapshotById,
  snapshotsByIds,
  storedCheck,
} from "@/lib/favorites";
import { abstractFromInvertedIndex, formatAuthors, openAccessUrl, typeLabel, venueName, workTitle } from "@/lib/format";
import { citationBlock, sourceLabel, type Highlight } from "@/lib/highlights-shared";
import { findHighlights, listHighlights } from "@/lib/highlights";
import { getNote, listNotes } from "@/lib/notes";
import { logError } from "@/lib/log";
import { fold } from "@/lib/text";
import { BATCH_WORK_ID, shortId } from "@/lib/ids";
import { getRetractedIds, getSimilarWorks, getWork, searchWorks, type Work } from "@/lib/openalex";
import { SITE } from "@/lib/site";

/**
 * Outils du serveur MCP de Sextant : la recherche d'articles (OpenAlex, mêmes garde-fous que le site) et la bibliothèque
 * de l'utilisateur authentifié par sa clé (favoris, listes, citations, notes), en lecture. Trois outils d'ajout (favoris,
 * création de liste, rangement dans une liste) répondent seulement à une clé autorisée à écrire dans « Mon compte » :
 * aucun ne supprime ni ne modifie ce qui existe.
 */

/** Passages lus au plus pour un article donné (le tri par date se fait en mémoire, sans index composite). */
const MAX_ARTICLE_HIGHLIGHTS = 200;

/**
 * Éléments parcourus au plus par un filtre texte (favoris ou citations) : sans ce plafond, une requête
 * qui ne trouve rien lirait toute la bibliothèque (jusqu'à 2000 documents) à chaque appel.
 */
const MCP_SCAN_MAX = 600;

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
/** Ajouts seulement : un article déjà présent est laissé tel quel, d'où un nouvel appel sans effet. */
const ADD_ONLY = { readOnlyHint: false, destructiveHint: false, idempotentHint: true } as const;
const articleId = z.string().regex(new RegExp(BATCH_WORK_ID.source, "i"), "Identifiant OpenAlex attendu, par exemple W2741809807").describe("Identifiant OpenAlex de l'article (W…)");

/** Articles rangés au plus par appel : une transaction chacun, l'appel reste court (OpenAlex : une requête pour tous). */
const MAX_WRITE_BATCH = 25;
const articleIds = z.array(articleId).min(1).max(MAX_WRITE_BATCH).describe(`Identifiants OpenAlex des articles (${MAX_WRITE_BATCH} au plus)`);

const WRITE_REFUSED = `Cette clé est en lecture seule. Pour laisser l'assistant ajouter des favoris et remplir des listes, autorisez les ajouts sur cette clé dans Mon compte : ${SITE.url}/compte#assistants`;

type Ctx = { http?: { authInfo?: { scopes?: string[]; extra?: Record<string, unknown> } } };

function uidOf(ctx: Ctx): string {
  const uid = ctx.http?.authInfo?.extra?.uid;
  if (typeof uid !== "string") throw new Error("Clé Sextant manquante ou révoquée.");
  return uid;
}

function text(t: string) {
  return { content: [{ type: "text" as const, text: t }] };
}

/** Échec signalé comme tel à l'assistant (`isError`), qui ne le prend pas pour un résultat. */
function failure(t: string) {
  return { ...text(t), isError: true };
}

type ToolResult = ReturnType<typeof text> & { isError?: boolean };

/**
 * Outil d'ajout : refusé sans la portée « write », que la route ne pose que pour une clé autorisée (app/api/mcp/route.ts).
 * Ne pas passer par `requireScopes` du SDK : un défi OAuth ne dit rien à une clé d'API, l'assistant doit lire où autoriser
 * les ajouts. Un outil d'ajout s'enregistre toujours par ici, jamais par `server.registerTool`.
 */
function registerWriteTool<S extends z.ZodObject>(
  server: McpServer,
  name: string,
  { openWorldHint, inputSchema, ...config }: { title: string; description: string; inputSchema: S; openWorldHint: boolean },
  handler: (args: z.output<S>, uid: string) => Promise<ToolResult>,
): void {
  // Schéma élargi pour le seul typage du SDK (son type de rappel reste indécis sur un générique) : la validation est la même.
  const schema: z.ZodObject = inputSchema;
  server.registerTool(name, { ...config, inputSchema: schema, annotations: { ...ADD_ONLY, openWorldHint } }, async (args, ctx) => {
    const c = ctx as Ctx;
    if (c.http?.authInfo?.scopes?.includes("write") !== true) return failure(WRITE_REFUSED);
    return handler(args as z.output<S>, uidOf(c));
  });
}

/** Liste de ce nom, accents et casse ignorés. */
function listNamed(lists: readonly Collection[], name: string): Collection | undefined {
  const q = fold(name);
  return lists.find((l) => fold(l.name) === q);
}

/**
 * Liste désignée par son identifiant, son nom, sinon une partie de son nom. Pour un ajout, une partie du nom ne vaut que
 * si elle ne désigne qu'une liste : un article rangé ailleurs ne s'enlève pas par ce serveur.
 */
function findList(lists: readonly Collection[], query: string, partial: "first" | "unique"): Collection | undefined {
  const raw = query.trim();
  const exact = lists.find((l) => l.id === raw) ?? listNamed(lists, raw);
  if (exact) return exact;
  const q = fold(raw);
  const matches = lists.filter((l) => fold(l.name).includes(q));
  return partial === "first" || matches.length === 1 ? matches[0] : undefined;
}

/** Bilan d'un ajout, article par article : ce qui reste à faire est nommé, l'assistant peut le relancer. */
interface AddReport {
  added: string[];
  already: string[];
  missing: string[];
  /** Phrase de cause, puis articles non traités pour elle. */
  pending: Map<string, string[]>;
}

/** Instantanés d'OpenAlex pour un appel ; `down` : OpenAlex n'a pas répondu, il n'est plus attendu. */
interface Lookup {
  works: Map<string, FavoriteSnapshot>;
  down: boolean;
}

/** Une requête à OpenAlex pour tous les articles de l'appel, au lieu d'une par article. */
async function lookUp(ids: readonly string[]): Promise<Lookup> {
  try {
    return { works: new Map((await snapshotsByIds(ids)).map((s) => [s.id, s])), down: false };
  } catch (e) {
    logError("mcp.write.openalex", e);
    return { works: new Map(), down: true };
  }
}

/**
 * Instantané d'un article à enregistrer : celui du lot, sinon OpenAlex pour lui seul (identifiant inconnu, ou fusionné
 * dans un autre), sinon l'instantané déjà stocké d'un favori, qui n'écrase rien (`storedCheck`) : comme sur le site, sans
 * instantané du client ici. OpenAlex en panne n'est plus attendu pour les articles suivants : l'appel reste court.
 */
async function snapshotFor(uid: string, id: string, l: Lookup): Promise<{ snapshot: FavoriteSnapshot; verified: boolean } | "missing" | "unavailable"> {
  let snapshot = l.works.get(id) ?? null;
  if (!snapshot && !l.down) {
    try {
      snapshot = await snapshotById(id);
    } catch (e) {
      logError("mcp.write.openalex", e, { work: id });
      l.down = true;
    }
  }
  if (snapshot) return { snapshot, verified: true };
  return (await storedCheck(uid, id)) ?? (l.down ? "unavailable" : "missing");
}

/**
 * Ajoute un à un les articles absents de `present`, au rythme des favoris du site (seau `mcp-write`, par article).
 * Plafond atteint, liste disparue ou panne de Firestore : arrêt, le reste est rendu comme non traité.
 */
async function addArticles(uid: string, ids: readonly string[], present: ReadonlySet<string>, write: (s: FavoriteSnapshot, verified: boolean) => Promise<unknown>): Promise<AddReport> {
  const report: AddReport = { added: [], already: ids.filter((id) => present.has(id)), missing: [], pending: new Map() };
  const todo = ids.filter((id) => !present.has(id));
  const hold = (reason: string, rest: string[]) => report.pending.set(reason, [...(report.pending.get(reason) ?? []), ...rest]);
  const fetched = await lookUp(todo);
  for (const [i, id] of todo.entries()) {
    if (overLimit("mcp-write", uid)) {
      hold("Trop d'ajouts en une minute : réessayez dans une minute.", todo.slice(i));
      break;
    }
    const found = await snapshotFor(uid, id, fetched);
    if (found === "missing") {
      report.missing.push(id);
      continue;
    }
    if (found === "unavailable") {
      hold("OpenAlex ne répond pas : réessayez plus tard.", [id]);
      continue;
    }
    try {
      await write(found.snapshot, found.verified);
      report.added.push(`${found.snapshot.title} — ${id}`);
    } catch (e) {
      const expected = e instanceof FavoritesLimitError || e instanceof CollectionsLimitError || e instanceof CollectionNotFoundError;
      if (!expected) logError("mcp.write", e, { work: id });
      hold(expected ? (e as Error).message : "Enregistrement momentanément impossible : réessayez.", todo.slice(i));
      break;
    }
  }
  return report;
}

function addReportText(r: AddReport, done: string, alreadyLabel: string): string {
  return [
    r.added.length ? `${r.added.length} article(s) ${done} :\n${r.added.map((l) => `- ${l}`).join("\n")}` : "Aucun article ajouté.",
    r.already.length ? `${alreadyLabel} : ${r.already.join(", ")}.` : "",
    r.missing.length ? `Introuvables dans OpenAlex : ${r.missing.join(", ")}.` : "",
    ...[...r.pending].map(([reason, rest]) => `${reason} Non traités : ${rest.join(", ")}.`),
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Identifiants dédoublonnés, à la forme stockée (« W123 », quelle que soit la casse reçue : le schéma n'admet que celle-là). */
function uniqueIds(ids: readonly string[]): string[] {
  return [...new Set(ids.map((id) => id.toUpperCase()))];
}

function workLine(w: Work, i?: number): string {
  const id = shortId(w.id);
  const venue = venueName(w);
  const oa = openAccessUrl(w);
  return [
    `${i !== undefined ? `${i + 1}. ` : ""}${workTitle(w)} (${w.publication_year ?? "s. d."})`,
    `   ${formatAuthors(w, 3)}${venue ? ` — ${venue}` : ""} — ${typeLabel(w.type)} — cité ${w.cited_by_count} fois${w.open_access.is_oa ? " — accès ouvert" : ""}`,
    `   id ${id} · ${SITE.url}/article/${id}${oa ? ` · texte : ${oa.url}` : ""}`,
  ].join("\n");
}

function favoriteLine(f: Favorite, i: number, retracted: ReadonlySet<string>): string {
  return `${i + 1}. ${retracted.has(f.id) ? RETRACTED_TAG : ""}${f.title} (${f.year ?? "s. d."})\n   ${f.authors}${f.venue ? ` — ${f.venue}` : ""} — id ${f.id} · ${SITE.url}/article/${f.id}`;
}

const RETRACTED_TAG = "[RÉTRACTÉ] ";
const RETRACTED_WARNING = "ATTENTION : cet article a été rétracté (OpenAlex). Ne pas le citer comme source fiable.";

/**
 * Articles rétractés parmi ceux affichés (les instantanés de la bibliothèque datent de l'enregistrement).
 * Si OpenAlex ne répond pas, la réponse le dit plutôt que de laisser croire qu'aucun ne l'est.
 */
async function retractedAmong(ids: string[]): Promise<{ retracted: Set<string>; caveat: string }> {
  try {
    return { retracted: await getRetractedIds(ids), caveat: "" };
  } catch (e) {
    logError("mcp.retracted", e);
    return { retracted: new Set(), caveat: "\n\n(Vérification des articles rétractés momentanément indisponible.)" };
  }
}

export function registerSextantTools(server: McpServer) {
  server.registerTool(
    "search_articles",
    {
      title: "Chercher des articles",
      description:
        "Cherche des publications scientifiques vérifiées (articles évalués par les pairs, revues de littérature, thèses, ouvrages) dans OpenAlex, revues indexées par défaut. Renvoie titre, auteurs, revue, année, citations et identifiant.",
      inputSchema: z.object({
        query: z.string().min(2).max(300).describe("Mots-clés, titre ou auteur"),
        year_from: z.number().int().min(1800).max(2100).optional(),
        year_to: z.number().int().min(1800).max(2100).optional(),
        open_access_only: z.boolean().optional().describe("Seulement les articles en accès ouvert"),
        sort: z.enum(["relevance", "cited", "recent"]).optional(),
        limit: z.number().int().min(1).max(15).optional().describe("Nombre de résultats (5 par défaut)"),
      }),
      annotations: { ...READ_ONLY, openWorldHint: true },
    },
    async ({ query, year_from, year_to, open_access_only, sort, limit }) => {
      const page = await searchWorks({
        q: query,
        yearFrom: year_from,
        yearTo: year_to,
        oaOnly: open_access_only,
        perPage: limit ?? 5,
        sort,
      });
      if (page.results.length === 0) return text(`Aucun résultat pour « ${query} ».`);
      return text(`${page.meta.count} résultats pour « ${query} » (les ${page.results.length} premiers) :\n\n${page.results.map(workLine).join("\n\n")}`);
    },
  );

  server.registerTool(
    "get_article",
    {
      title: "Lire la fiche d'un article",
      description: "Fiche complète d'un article : auteurs et institutions, revue, date, DOI, résumé, sujets, lien vers le texte en accès ouvert s'il existe, et référence APA.",
      inputSchema: z.object({ id: articleId }),
      annotations: { ...READ_ONLY, openWorldHint: true },
    },
    async ({ id }) => {
      const w = await getWork(id);
      if (!w) return text(`Article ${id} introuvable.`);
      const abstract = abstractFromInvertedIndex(w.abstract_inverted_index);
      const oa = openAccessUrl(w);
      const authors = w.authorships.slice(0, 15).map((a) => `${a.author.display_name}${a.institutions[0] ? ` (${a.institutions[0].display_name})` : ""}`).join(", ");
      return text(
        [
          `# ${workTitle(w)}`,
          w.is_retracted ? RETRACTED_WARNING : "",
          `Auteurs : ${authors}${w.authorships.length > 15 ? ` et ${w.authorships.length - 15} autres` : ""}`,
          `Publication : ${venueName(w) ?? "—"}, ${w.publication_date ?? w.publication_year ?? "s. d."} — ${typeLabel(w.type)}${w.language ? ` — langue : ${w.language}` : ""}`,
          `Citations : ${w.cited_by_count}${w.doi ? ` — DOI : ${w.doi}` : ""}`,
          `Accès : ${oa ? `${w.open_access.is_oa ? "accès ouvert" : "lien"} ${oa.url}` : "pas de version libre connue"}`,
          w.topics?.length ? `Sujets : ${w.topics.slice(0, 3).map((t) => t.display_name).join(" ; ")}` : "",
          `Fiche Sextant : ${SITE.url}/article/${shortId(w.id)}`,
          "",
          `## Résumé`,
          abstract ?? "Résumé non disponible dans OpenAlex.",
          "",
          `## Référence APA`,
          formatApa(citationFromWork(w), Boolean(w.is_retracted)),
        ]
          .filter((l) => l !== "")
          .join("\n"),
      );
    },
  );

  server.registerTool(
    "get_related_articles",
    {
      title: "Articles proches",
      description: "Articles proches d'un article donné par le contenu (apparentés OpenAlex), complétés par les plus cités du même sujet.",
      inputSchema: z.object({ id: articleId, limit: z.number().int().min(1).max(15).optional() }),
      annotations: { ...READ_ONLY, openWorldHint: true },
    },
    async ({ id, limit }) => {
      const w = await getWork(id);
      if (!w) return text(`Article ${id} introuvable.`);
      const n = limit ?? 6;
      // L'outil promet `n` articles : complément par sujet dès qu'il en manque.
      const similar = await getSimilarWorks(w, n, n);
      const warning = w.is_retracted ? `${RETRACTED_WARNING}\n\n` : "";
      if (similar.length === 0) return text(`${warning}Pas d'article proche trouvé pour « ${workTitle(w)} ».`);
      return text(`${warning}Articles proches de « ${workTitle(w)} » :\n\n${similar.slice(0, n).map(workLine).join("\n\n")}`);
    },
  );

  server.registerTool(
    "get_my_favorites",
    {
      title: "Mes favoris",
      description: "Les articles enregistrés en favoris par l'utilisateur dans Sextant, du plus récent au plus ancien, filtrables par texte.",
      inputSchema: z.object({
        query: z.string().max(200).optional().describe("Filtre sur le titre, les auteurs, la revue ou le sujet"),
        limit: z.number().int().min(1).max(100).optional().describe("30 par défaut"),
      }),
      annotations: READ_ONLY,
    },
    async ({ query, limit }, ctx) => {
      const uid = uidOf(ctx as Ctx);
      const n = limit ?? 30;
      const q = query ? fold(query) : "";
      // Lectures bornées : sans filtre, seulement les `n` plus récents ; avec filtre, parcours par pages jusqu'à `n` résultats ou MCP_SCAN_MAX favoris lus.
      const [shown, total] = await Promise.all([
        q ? findFavorites(uid, (f) => fold(`${f.title} ${f.authors} ${f.venue ?? ""} ${f.topic ?? ""}`).includes(q), n, MCP_SCAN_MAX) : listFavorites(uid, n),
        countFavorites(uid),
      ]);
      const capped = q && total > MCP_SCAN_MAX ? ` (recherche limitée aux ${MCP_SCAN_MAX} favoris les plus récents)` : "";
      if (shown.length === 0) return text(q ? `Aucun favori ne correspond à « ${query} »${capped}.` : "Aucun favori pour l'instant.");
      const { retracted, caveat } = await retractedAmong(shown.map((f) => f.id));
      return text(`${total} favori(s) au total${q ? `, ${shown.length} pour « ${query} »${capped}` : ""} :\n\n${shown.map((f, i) => favoriteLine(f, i, retracted)).join("\n")}${caveat}`);
    },
  );

  server.registerTool(
    "list_my_lists",
    {
      title: "Mes listes",
      description: "Les listes de l'utilisateur (par exemple « Mémoire 2026 ») avec leur description et leur nombre d'articles.",
      inputSchema: z.object({}),
      annotations: READ_ONLY,
    },
    async (_args, ctx) => {
      const lists = await listCollections(uidOf(ctx as Ctx));
      if (lists.length === 0) return text("Aucune liste pour l'instant.");
      return text(lists.map((l) => `- ${l.name} (${l.articleIds.length} article${l.articleIds.length > 1 ? "s" : ""}) — id ${l.id}${l.description ? `\n  ${l.description}` : ""}`).join("\n"));
    },
  );

  server.registerTool(
    "get_list",
    {
      title: "Contenu d'une liste",
      description: "Les articles d'une liste de l'utilisateur, dans l'ordre choisi, avec leurs références. Accepte l'identifiant ou le nom de la liste.",
      inputSchema: z.object({ list: z.string().min(1).max(100).describe("Identifiant ou nom de la liste") }),
      annotations: READ_ONLY,
    },
    async ({ list }, ctx) => {
      const uid = uidOf(ctx as Ctx);
      // Les listes (≤ 50 lectures), puis seulement les favoris de la liste trouvée, pas toute la bibliothèque.
      const lists = await listCollections(uid);
      const found = findList(lists, list, "first");
      if (!found) return text(`Aucune liste « ${list} ». Listes existantes : ${lists.map((l) => l.name).join(", ") || "aucune"}.`);
      const items: Favorite[] = await getFavoritesByIds(uid, found.articleIds);
      const { retracted, caveat } = await retractedAmong(items.map((f) => f.id));
      return text(
        [
          `# ${found.name}`,
          found.description,
          `${items.length} article(s) :`,
          "",
          ...items.map((f, i) => `${favoriteLine(f, i, retracted)}\n   APA : ${formatApa(f, retracted.has(f.id))}`),
        ]
          .filter(Boolean)
          .join("\n") + caveat,
      );
    },
  );

  server.registerTool(
    "get_my_citations",
    {
      title: "Mes citations",
      description: "Les passages que l'utilisateur a surlignés ou notés à la main, avec leur article, leur page et la référence APA prête à coller. Filtrables par article ou par texte.",
      inputSchema: z.object({
        article_id: articleId.optional(),
        query: z.string().max(200).optional().describe("Filtre sur le passage, la note ou le titre de l'article"),
        limit: z.number().int().min(1).max(100).optional().describe("30 par défaut"),
      }),
      annotations: READ_ONLY,
    },
    async ({ article_id, query, limit }, ctx) => {
      const uid = uidOf(ctx as Ctx);
      const n = limit ?? 30;
      const q = query ? fold(query) : "";
      const matches = (h: Highlight) => !q || fold(`${h.text} ${h.note} ${h.article.title}`).includes(q);
      // Lectures bornées : un article (≤ 200 passages), les `n` plus récents, ou un parcours par pages jusqu'à `n` résultats ou MCP_SCAN_MAX passages lus.
      const shown = article_id
        ? (await listHighlights(uid, shortId(article_id).toUpperCase(), MAX_ARTICLE_HIGHLIGHTS)).filter(matches).slice(0, n)
        : q
          ? await findHighlights(uid, matches, n, MCP_SCAN_MAX)
          : await listHighlights(uid, undefined, n);
      // Le parcours filtré s'arrête après MCP_SCAN_MAX passages : on le dit quand il a pu ne pas tout voir.
      const capped = q && !article_id && shown.length < n ? `\n\n(Recherche limitée aux ${MCP_SCAN_MAX} passages les plus récents.)` : "";
      if (shown.length === 0) return text(`Aucune citation ne correspond.${capped}`);
      const { retracted, caveat } = await retractedAmong(shown.map((h) => h.workId));
      return text(
        shown
          .map((h, i) => `${i + 1}. ${retracted.has(h.workId) ? RETRACTED_TAG : ""}${citationBlock(h, retracted.has(h.workId))}\n   Source : ${sourceLabel(h)} — article ${h.workId}${h.note ? `\n   Note : ${h.note}` : ""}`)
          .join("\n\n") + capped + caveat,
      );
    },
  );

  server.registerTool(
    "get_my_notes",
    {
      title: "Mes notes",
      description: "Les notes personnelles de l'utilisateur sur des articles (ce qu'il en retient). Sans article précisé : les plus récentes.",
      inputSchema: z.object({ article_id: articleId.optional(), limit: z.number().int().min(1).max(100).optional() }),
      annotations: READ_ONLY,
    },
    async ({ article_id, limit }, ctx) => {
      const uid = uidOf(ctx as Ctx);
      if (article_id) {
        const note = await getNote(uid, shortId(article_id).toUpperCase());
        if (!note) return text(`Pas de note sur l'article ${article_id}.`);
        const { retracted, caveat } = await retractedAmong([note.workId]);
        return text(`${retracted.has(note.workId) ? `${RETRACTED_WARNING}\n\n` : ""}Note sur « ${note.article.title} » :\n\n${note.text}${caveat}`);
      }
      const notes = await listNotes(uid, limit ?? 30);
      if (notes.length === 0) return text("Aucune note pour l'instant.");
      const { retracted, caveat } = await retractedAmong(notes.map((n) => n.workId));
      return text(
        notes.map((n) => `## ${retracted.has(n.workId) ? RETRACTED_TAG : ""}${n.article.title} (${n.article.year ?? "s. d."}) — ${n.workId}\n${n.text}`).join("\n\n") + caveat,
      );
    },
  );

  // Ajouts : seulement pour une clé autorisée à écrire.

  registerWriteTool(
    server,
    "add_to_favorites",
    {
      title: "Ajouter aux favoris",
      description: `Enregistre des articles dans les favoris de l'utilisateur, ${MAX_WRITE_BATCH} au plus par appel. Un article déjà en favori est laissé tel quel ; rien n'est retiré. Exige une clé autorisée à écrire (Mon compte).`,
      inputSchema: z.object({ article_ids: articleIds }),
      openWorldHint: true,
    },
    async ({ article_ids }, uid) => {
      const present = new Set(await listFavoriteIds(uid));
      const report = await addArticles(uid, uniqueIds(article_ids), present, (s, verified) => addFavorite(uid, s, verified));
      return text(addReportText(report, "ajouté(s) aux favoris", "Déjà en favoris"));
    },
  );

  registerWriteTool(
    server,
    "create_list",
    {
      title: "Créer une liste",
      description:
        "Crée une liste dans la bibliothèque de l'utilisateur (par exemple « Sujet voix »), avec une description facultative. Si une liste porte déjà ce nom, la renvoie sans en créer une autre. Exige une clé autorisée à écrire (Mon compte).",
      inputSchema: z.object({
        name: z.string().min(1).max(MAX_COLLECTION_NAME).describe("Nom de la liste"),
        description: z.string().max(MAX_COLLECTION_DESCRIPTION).optional().describe("Une phrase sur le contenu de la liste"),
      }),
      openWorldHint: false,
    },
    async ({ name, description }, uid) => {
      const clean = sanitizeCollectionName(name);
      if (!clean) return failure("Nom de liste vide.");
      const existing = listNamed(await listCollections(uid), clean);
      if (existing) return text(`La liste « ${existing.name} » existe déjà (id ${existing.id}, ${existing.articleIds.length} article(s)). Rangez-y des articles avec add_to_list.`);
      if (overLimit("mcp-write", uid)) return failure("Trop d'ajouts en une minute : réessayez dans une minute.");
      try {
        const created = await createCollection(uid, clean, sanitizeCollectionDescription(description));
        return text(`Liste « ${created.name} » créée (id ${created.id}). Rangez-y des articles avec add_to_list.`);
      } catch (e) {
        if (e instanceof CollectionsLimitError) return failure(e.message);
        throw e;
      }
    },
  );

  registerWriteTool(
    server,
    "add_to_list",
    {
      title: "Ranger dans une liste",
      description: `Ajoute des articles à une liste de l'utilisateur, ${MAX_WRITE_BATCH} au plus par appel ; comme sur le site, ils sont aussi enregistrés en favoris. La liste se désigne par son identifiant ou son nom (create_list la crée si besoin). Rien n'est retiré. Exige une clé autorisée à écrire (Mon compte).`,
      inputSchema: z.object({
        list: z.string().min(1).max(100).describe("Identifiant ou nom de la liste"),
        article_ids: articleIds,
      }),
      openWorldHint: true,
    },
    async ({ list, article_ids }, uid) => {
      const lists = await listCollections(uid);
      const found = findList(lists, list, "unique");
      if (!found) {
        const names = lists.map((l) => `« ${l.name} »`).join(", ") || "aucune";
        return failure(`Aucune liste ne correspond à « ${list} » sans ambiguïté. Listes existantes : ${names}. Donnez le nom exact, ou créez la liste avec create_list.`);
      }
      const report = await addArticles(uid, uniqueIds(article_ids), new Set(found.articleIds), (s, verified) => addToCollection(uid, found.id, s, verified));
      return text(addReportText(report, `rangé(s) dans « ${found.name} » (et dans les favoris)`, "Déjà dans la liste"));
    },
  );
}
