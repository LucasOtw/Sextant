import "server-only";

/**
 * Limitation de débit minimale, en mémoire, par clé (identifiant utilisateur) et par instance serveur.
 * Suffisante pour freiner un script qui boucle ; ce n'est pas une protection globale.
 */
const buckets = new Map<string, { count: number; resetAt: number }>();

/** Intervalle du ménage des compteurs expirés : une clé (adresse IP ou compte) ne survit pas longtemps à sa fenêtre. */
const SWEEP_MS = 60_000;
let lastSweep = 0;

/** Retire les compteurs dont la fenêtre est terminée ; renvoie combien il en reste. */
export function sweepExpired(now = Date.now()): number {
  lastSweep = now;
  for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k);
  return buckets.size;
}

export function rateLimit(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  // Ménage au plus une fois par minute, et dès que la table grossit : un compteur n'est gardé que le temps de sa
  // fenêtre (une heure au plus, cf. RATE_LIMITS), plus une minute, tant que l'instance reçoit des requêtes.
  if (now - lastSweep >= SWEEP_MS || buckets.size > 10_000) sweepExpired(now);
  const b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  b.count++;
  return b.count <= limit;
}

/**
 * IP du client, ou « anon ». CLIENT_IP_HEADER nomme l'en-tête où la plateforme écrit elle-même l'IP du visiteur, en
 * écrasant celle qu'un client y mettrait : `x-fah-client-ip` sur Firebase App Hosting (apphosting.yaml). Là,
 * `x-forwarded-for` commence par ce que le client a envoyé et finit par des relais de Google dont le nombre n'est pas
 * documenté : relevé le 05/12/2026, « <client>, <IP du site>, <relais> ». Sans CLIENT_IP_HEADER, premier élément de
 * `x-forwarded-for` (en-tête réécrit par la plateforme, comme sur Vercel).
 */
export function clientIp(source: Request | Headers): string {
  const headers = source instanceof Headers ? source : source.headers;
  const platformHeader = process.env.CLIENT_IP_HEADER;
  if (platformHeader) return headers.get(platformHeader)?.trim() || "anon";
  return headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "anon";
}
