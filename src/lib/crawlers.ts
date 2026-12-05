/**
 * Robots refusés ou bornés. Une fiche article mène à ses articles similaires, et ainsi de suite dans les 250 millions de
 * notices d'OpenAlex : un robot qui suit tous les liens ne s'arrête jamais, et chaque page lui coûte un rendu et un appel
 * à OpenAlex. C'est ce qui a épuisé le quota de calcul gratuit de Vercel en octobre 2026 (plus d'un million de requêtes
 * en un mois). Pure, sans import serveur : lue par src/proxy.ts et src/app/robots.ts.
 *
 * Refusés : collecteurs pour l'entraînement des IA et robots des outils de référencement. Bornés aux pages qui
 * présentent le site, sans les fiches articles : moteurs de réponse des assistants (`AI_SEARCH_CRAWLERS`), pour que
 * ChatGPT, Claude ou Perplexity sachent ce qu'est Sextant. Restent admis : moteurs de recherche classiques, aperçus de
 * liens (réseaux sociaux, messageries) et lectures demandées par une personne depuis un assistant (ChatGPT-User,
 * Claude-User, Perplexity-User).
 *
 * Sur Firebase App Hosting, le serveur reçoit « Google » pour tout User-Agent : le refus de src/proxy.ts n'y voit
 * jamais ces robots, seul robots.txt les écarte (ceux qui le respectent).
 */
export const BLOCKED_CRAWLERS = [
  "GPTBot",
  "ClaudeBot",
  "Claude-Web",
  "anthropic-ai",
  "CCBot",
  "Bytespider",
  "TikTokSpider",
  "Amazonbot",
  "meta-externalagent",
  "FacebookBot",
  "cohere-ai",
  "cohere-training-data-crawler",
  "AI2Bot",
  "Diffbot",
  "ImagesiftBot",
  "Omgilibot",
  "Timpibot",
  "YouBot",
  "PanguBot",
  "PetalBot",
  "AhrefsBot",
  "SemrushBot",
  "MJ12bot",
  "DotBot",
  "DataForSeoBot",
  "BLEXBot",
  "Barkrowler",
  "SeekportBot",
  "Scrapy",
  "img2dataset",
] as const;

/** Moteurs de réponse des assistants (ChatGPT, Claude, Perplexity) : admis hors des fiches articles (app/robots.ts). */
export const AI_SEARCH_CRAWLERS = ["OAI-SearchBot", "Claude-SearchBot", "PerplexityBot"] as const;

/**
 * Jetons sans robot propre (ils ne paraissent jamais dans un User-Agent) : refus d'entraînement des IA de Google et
 * d'Apple, honoré par leurs robots habituels, qui continuent d'indexer le site pour la recherche.
 */
export const AI_TRAINING_TOKENS = ["Google-Extended", "Applebot-Extended"] as const;

// Noms faits de lettres, chiffres et tirets seulement : utilisables tels quels dans l'expression.
const BLOCKED_RE = new RegExp(BLOCKED_CRAWLERS.join("|"), "i");

/** Vrai si le User-Agent est celui d'un robot refusé (comparaison sans casse, n'importe où dans la chaîne). */
export function isBlockedCrawler(userAgent: string | null | undefined): boolean {
  return Boolean(userAgent && BLOCKED_RE.test(userAgent));
}
