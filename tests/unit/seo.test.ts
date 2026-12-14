import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { HTML_LIMITED_BOT_UA_RE } from "next/dist/shared/lib/router/utils/html-bots";
import { HTML_LIMITED_BOTS, NEXT_HTML_LIMITED_BOTS } from "@/lib/html-bots";
import { articleMetaDescription, metaDescription } from "@/lib/format";
import { sitemapEntries } from "@/lib/sitemap";
import { SITE } from "@/lib/site";
import { THEMES, themeCanonical, themeMetaDescription, themePageMeta } from "@/lib/themes";
import { parseSearchParams } from "@/lib/search-params";
import robots from "@/app/robots";
import { proxy } from "@/proxy";
import { homeJsonLd } from "@/lib/structured-data";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { JsonLd } from "@/components/json-ld";
import { makeWork } from "../fixtures";

const UA = {
  googlebot: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
  googlebotMobile: "Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
  inspection: "Mozilla/5.0 (compatible; Google-InspectionTool/1.0;)",
  twitter: "Twitterbot/1.0",
  chrome: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
  safari: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
};

describe("robots servis en rendu bloquant (QUAL-16)", () => {
  it("la copie de la liste de Next est à jour : sinon, reporter la nouvelle liste dans lib/html-bots.ts", () => {
    expect(NEXT_HTML_LIMITED_BOTS).toBe(HTML_LIMITED_BOT_UA_RE.source);
  });

  it("Googlebot s'ajoute à la liste de Next sans en retirer un robot", () => {
    for (const ua of [UA.googlebot, UA.googlebotMobile, UA.inspection, UA.twitter]) expect(HTML_LIMITED_BOTS.test(ua), ua).toBe(true);
  });

  it("« Google » seul (User-Agent posé par App Hosting sur toute requête) : rendu bloquant, sans attraper « Google » ailleurs", () => {
    expect(HTML_LIMITED_BOTS.test("Google")).toBe(true);
    for (const ua of ["Google Chrome", "Mozilla/5.0 (compatible; GoogleOther)"]) expect(HTML_LIMITED_BOTS.test(ua), ua).toBe(false);
  });

  it("les navigateurs gardent le rendu en flux", () => {
    for (const ua of [UA.chrome, UA.safari]) expect(HTML_LIMITED_BOTS.test(ua), ua).toBe(false);
  });
});

describe("metaDescription", () => {
  it("rend tel quel un texte court, espaces réduits", () => {
    expect(metaDescription("  Un   résumé\ncourt. ")).toBe("Un résumé court.");
  });

  it("coupe au dernier espace avant la limite, « … » compris dans la limite", () => {
    const text = "Lorem ipsum dolor sit amet, consectetur adipiscing elit. ".repeat(6);
    const out = metaDescription(text, 60);
    expect(Array.from(out).length).toBeLessThanOrEqual(60);
    expect(out.endsWith("…")).toBe(true);
    expect(text.replace(/\s+/g, " ").startsWith(out.slice(0, -1))).toBe(true);
    // Ni mot coupé ni ponctuation pendante avant les points de suspension.
    expect(out).toBe("Lorem ipsum dolor sit amet, consectetur adipiscing elit…");
  });

  it("coupe net un mot unique trop long", () => {
    expect(metaDescription("x".repeat(200), 10)).toBe(`${"x".repeat(9)}…`);
  });
});

describe("articleMetaDescription", () => {
  it("début du résumé quand il existe", () => {
    expect(articleMetaDescription(makeWork(), "Nous étudions l'avantage de citation des articles en accès ouvert.")).toBe(
      "Nous étudions l'avantage de citation des articles en accès ouvert.",
    );
  });

  it("sans résumé : type, auteurs, revue et année, au lieu de la description du site", () => {
    expect(articleMetaDescription(makeWork(), null)).toBe("Article de Heather Piwowar et Jason Priem. PeerJ, 2018.");
    expect(articleMetaDescription(makeWork({ type: "dissertation", primary_location: null, publication_year: null }), "  ")).toBe(
      "Thèse de Heather Piwowar et Jason Priem.",
    );
    expect(articleMetaDescription(makeWork({ type: "other", authorships: [] }), null)).toBe("Publication. PeerJ, 2018.");
  });
});

describe("pages de thème (QUAL-18)", () => {
  it("chaque thème a sa propre description, sous 160 caractères", () => {
    const all = THEMES.map(themeMetaDescription);
    expect(new Set(all).size).toBe(THEMES.length);
    for (const d of all) expect(d.length).toBeLessThanOrEqual(160);
  });

  it("canonique : sans ?q, ?sort ni ?from, mais avec le numéro de page au-delà de la première", () => {
    const canonical = (sp: Record<string, string>) => themeCanonical("informatique", parseSearchParams(sp).page);
    expect(canonical({})).toBe("/theme/informatique");
    expect(canonical({ page: "1", sort: "recent" })).toBe("/theme/informatique");
    expect(canonical({ q: "réseaux", sort: "cited", from: "2020" })).toBe("/theme/informatique");
    expect(canonical({ page: "2" })).toBe("/theme/informatique?page=2");
    expect(canonical({ page: "3", q: "réseaux", sort: "cited" })).toBe("/theme/informatique?page=3");
    expect(canonical({ page: "0" })).toBe("/theme/informatique");
    expect(canonical({ page: "abc" })).toBe("/theme/informatique");
  });

  it("canonique d'un sujet (?topic) : gardé, avec la page au-delà de la première ; sujet mal formé ignoré", () => {
    const canonical = (sp: Record<string, string>) => {
      const { page, topic } = parseSearchParams(sp);
      return themeCanonical("informatique", page, topic);
    };
    expect(canonical({ topic: "T10028" })).toBe("/theme/informatique?topic=T10028");
    expect(canonical({ topic: "T10028", page: "3", sort: "recent" })).toBe("/theme/informatique?topic=T10028&page=3");
    expect(canonical({ topic: "../x", page: "2" })).toBe("/theme/informatique?page=2");
  });

  it("page d'un sujet : titre et description propres au sujet (pas des doublons du thème) ; sujet hors du domaine → canonique du thème", () => {
    const theme = THEMES.find((t) => t.slug === "informatique")!;
    const topics = [{ id: "https://openalex.org/T10028", display_name: "Topic Modeling" }, { id: "https://openalex.org/T10001", display_name: "Autre" }];
    const meta = (sp: Record<string, string>, list: typeof topics | null = topics) => {
      const { page, topic } = parseSearchParams(sp);
      return themePageMeta(theme, page, topic, list);
    };
    const plain = meta({});
    expect(plain).toEqual({ name: "Informatique : articles scientifiques", description: themeMetaDescription(theme), canonical: "/theme/informatique" });
    const onTopic = meta({ topic: "T10028", page: "3" });
    expect(onTopic.name).toBe("Topic Modeling — Informatique");
    expect(onTopic.description).toContain("« Topic Modeling » (Informatique)");
    expect(onTopic.description).not.toBe(plain.description);
    expect(onTopic.canonical).toBe("/theme/informatique?topic=T10028&page=3");
    // Sujet absent des sujets du domaine : la page n'est pas déclarée comme distincte.
    expect(meta({ topic: "T99999", page: "2" })).toEqual({ ...plain, canonical: "/theme/informatique" });
    // Liste des sujets indisponible (OpenAlex en panne) : canonique inchangée, nom du thème.
    expect(meta({ topic: "T10028" }, null)).toEqual({ ...plain, canonical: "/theme/informatique?topic=T10028" });
  });

  it("?page=1 (ou 0, vide, illisible) d'un thème : 301 vers l'adresse sans page, autres paramètres gardés", () => {
    const origin = "https://sextant.test";
    const answer = (path: string) => {
      const res = proxy(new NextRequest(`${origin}${path}`));
      return { status: res.status, location: res.headers.get("location")?.replace(origin, "") ?? null };
    };
    for (const [path, to] of [
      ["/theme/informatique?page=1", "/theme/informatique"],
      ["/theme/informatique?page=1&sort=recent", "/theme/informatique?sort=recent"],
      ["/theme/informatique?topic=T10028&page=0", "/theme/informatique?topic=T10028"],
      ["/theme/informatique?page=", "/theme/informatique"],
      ["/theme/informatique?page=-3", "/theme/informatique"],
      ["/theme/informatique?page=abc", "/theme/informatique"],
    ]) {
      expect(answer(path), path).toEqual({ status: 301, location: to });
    }
    // Pages suivantes, thème sans numéro de page, recherche et thème inconnu : servis tels quels.
    for (const path of ["/theme/informatique?page=2", "/theme/informatique", "/theme/informatique?sort=recent", "/search?q=climat&page=1", "/theme/inconnu?page=1"]) {
      expect(answer(path), path).toEqual({ status: 200, location: null });
    }
  });
});

describe("accueil", () => {
  it("adresse canonique « / » : les variantes ?utm_source, ?ref ou /?q s'y rattachent", async () => {
    const { metadata } = await import("@/app/page");
    expect(metadata.alternates?.canonical).toBe("/");
    expect(metadata.title).toBeUndefined();
  });

  it("description du site : « articles scientifiques », sous 160 caractères (au-delà, Google la coupe)", () => {
    expect(SITE.description).toContain("articles scientifiques");
    expect(SITE.description.length).toBeLessThanOrEqual(160);
  });

  it("données structurées : nom du site « Sextant », adresse de l'accueil, logo et dépôt en adresses absolues", () => {
    const [site, org] = homeJsonLd()["@graph"];
    expect(site).toMatchObject({ "@type": "WebSite", name: "Sextant", url: `${SITE.url}/`, inLanguage: "fr", description: SITE.description });
    expect(org).toMatchObject({ "@type": "Organization", name: "Sextant", url: `${SITE.url}/`, logo: `${SITE.url}/icon-512.png` });
    expect(site.publisher).toEqual({ "@id": org["@id"] });
    for (const url of org.sameAs ?? []) expect(url).toMatch(/^https:\/\//);
  });

  it("bloc JSON-LD : « < » échappé, la balise ne se ferme pas sur un texte reçu", () => {
    const html = renderToStaticMarkup(createElement(JsonLd, { data: { name: "</script><script>alert(1)</script>" } }));
    expect(html.startsWith('<script type="application/ld+json">')).toBe(true);
    expect(html.match(/<\/script>/g)).toHaveLength(1);
    expect(JSON.parse(html.replace(/^<script[^>]*>|<\/script>$/g, ""))).toEqual({ name: "</script><script>alert(1)</script>" });
  });
});

describe("robots.txt et sitemap.xml (QUAL-17)", () => {
  it("robots.txt : recherche, API, lecteur et pages d'aide Firebase exclues, pages suivantes des thèmes ouvertes ; adresse du plan du site", () => {
    const r = robots();
    expect(r.sitemap).toBe(`${SITE.url}/sitemap.xml`);
    const rules = [r.rules].flat();
    expect(rules).toContainEqual({
      userAgent: "*",
      allow: "/",
      disallow: ["/api/", "/search", "/article/*/lire", "/__/auth/"],
      crawlDelay: 5,
    });
  });

  it("robots.txt : site fermé aux robots d'entraînement des IA et des outils de référencement, ouvert aux moteurs de recherche", () => {
    const closed = [robots().rules].flat().find((rule) => rule.disallow === "/");
    const agents = [closed?.userAgent].flat();
    for (const name of ["GPTBot", "ClaudeBot", "CCBot", "Bytespider", "meta-externalagent", "Google-Extended", "Applebot-Extended"]) {
      expect(agents).toContain(name);
    }
    for (const name of ["Googlebot", "Bingbot", "Applebot", "OAI-SearchBot", "Claude-SearchBot", "PerplexityBot", "*"]) expect(agents).not.toContain(name);
  });

  it("robots.txt : moteurs de réponse des assistants admis sur l'accueil, les thèmes et les pages d'information, jamais sur les fiches articles", () => {
    const rules = [robots().rules].flat();
    const general = rules.find((rule) => rule.userAgent === "*")!;
    const search = rules.find((rule) => [rule.userAgent].flat().includes("OAI-SearchBot"))!;
    expect([search.userAgent].flat().sort()).toEqual(["Claude-SearchBot", "OAI-SearchBot", "PerplexityBot"]);
    expect(search.allow).toBe("/");
    expect(search.disallow).toEqual([...[general.disallow].flat(), "/article/"]);
  });

  it("plan du site : accueil, thèmes, pages légales, articles donnés (dédoublonnés), adresses absolues", () => {
    const urls = sitemapEntries(["https://openalex.org/W1", "W2", "https://openalex.org/W1"]).map((e) => e.url);
    expect(urls).toContain(`${SITE.url}/`);
    for (const t of THEMES) expect(urls).toContain(`${SITE.url}/theme/${t.slug}`);
    for (const p of ["/a-propos", "/conditions", "/confidentialite", "/mentions-legales", "/retours"]) expect(urls).toContain(`${SITE.url}${p}`);
    expect(urls.filter((u) => u.includes("/article/"))).toEqual([`${SITE.url}/article/W1`, `${SITE.url}/article/W2`]);
    expect(urls.every((u) => u.startsWith("https://"))).toBe(true);
    expect(new Set(urls).size).toBe(urls.length);
  });

  it("plan du site : jamais de page personnelle, de liste partagée ni de recherche", () => {
    const urls = sitemapEntries([]).map((e) => e.url);
    expect(urls.filter((u) => /\/(favoris|citations|compte|liste|search|api)\b/.test(u))).toEqual([]);
  });
});
