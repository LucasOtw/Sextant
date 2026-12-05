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
 * IP du client d'après `x-forwarded-for`, ou « anon ». Par défaut le premier élément (en-tête réécrit par la
 * plateforme, comme sur Vercel). Derrière l'équilibreur de Google (App Hosting), l'en-tête envoyé par le client est
 * gardé et complété : seuls les derniers éléments sont fiables. TRUSTED_PROXY_HOPS = nombre d'éléments ajoutés après
 * l'IP du client (1 pour l'adresse de l'équilibreur) ; l'IP retenue est alors celle qui les précède.
 */
export function clientIp(source: Request | Headers): string {
  const headers = source instanceof Headers ? source : source.headers;
  const entries = headers.get("x-forwarded-for")?.split(",").map((s) => s.trim()) ?? [];
  const hops = Number(process.env.TRUSTED_PROXY_HOPS ?? 0);
  if (Number.isInteger(hops) && hops > 0) return entries[entries.length - 1 - hops] || "anon";
  return entries[0] || "anon";
}
