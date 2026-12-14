import type { MetadataRoute } from "next";
import { AI_SEARCH_CRAWLERS, AI_TRAINING_TOKENS, BLOCKED_CRAWLERS } from "@/lib/crawlers";
import { SITE } from "@/lib/site";

/**
 * /robots.txt prérendu en statique (au lieu d'un 404 rendu à chaque passage de robot), avec l'adresse du plan du site
 * (QUAL-17). Tout le site est fermé aux robots refusés de lib/crawlers.ts (pourquoi : voir ce module), et les fiches
 * articles aux moteurs de réponse des assistants. Pour tous, exclus de l'exploration :
 * - /api/ : routes d'API, rien à indexer ;
 * - /search : espace de recherche infini (?q, ?topic, ?cites, ?author, pages…), chaque adresse coûte un rendu et un
 *   appel à OpenAlex. Pas de noindex sur la page en plus : un robot qui n'a pas le droit de la lire ne le verrait pas.
 *   Les articles restent atteignables par l'accueil, les thèmes et le plan du site ;
 * - le lecteur PDF (/article/…/lire, déjà en noindex) : même raison ;
 * - /__/auth/ : pages d'aide de Firebase Auth relayées (cf. next.config.ts).
 * Les pages suivantes des thèmes (?page=2…) restent explorables : titrées « page N » et canoniques d'elles-mêmes
 * (lib/themes.ts), elles mènent aux articles au-delà des vingt premiers ; ?page=1 est redirigée vers le thème
 * (src/proxy.ts). Les pages personnelles (/favoris, /citations, /compte) et les listes partagées (/liste/…) restent
 * explorables mais portent `noindex` : c'est ce qui les retire des résultats, y compris quand un lien y mène depuis un
 * autre site. Le délai entre deux pages ne vaut que pour Bing et Yandex : Google règle seul son rythme.
 */
const DISALLOWED = ["/api/", "/search", "/article/*/lire", "/__/auth/"];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: [...BLOCKED_CRAWLERS, ...AI_TRAINING_TOKENS], disallow: "/" },
      // Un robot ne lit que le groupe qui le nomme : les exclusions communes y sont donc répétées.
      { userAgent: [...AI_SEARCH_CRAWLERS], allow: "/", disallow: [...DISALLOWED, "/article/"], crawlDelay: 5 },
      { userAgent: "*", allow: "/", disallow: DISALLOWED, crawlDelay: 5 },
    ],
    sitemap: `${SITE.url}/sitemap.xml`,
  };
}
