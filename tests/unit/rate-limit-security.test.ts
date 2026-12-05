import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clientIp, rateLimit, sweepExpired } from "@/lib/rate-limit";
import { rejectCrossSite, rejectLargeBody } from "@/lib/security";

describe("rateLimit", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-25T12:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("laisse passer `limit` requêtes par fenêtre, puis refuse", () => {
    const key = "test:limite";
    const results = Array.from({ length: 5 }, () => rateLimit(key, 3, 60_000));
    expect(results).toEqual([true, true, true, false, false]);
  });

  it("repart à zéro à la fin de la fenêtre", () => {
    const key = "test:fenetre";
    rateLimit(key, 1, 60_000);
    expect(rateLimit(key, 1, 60_000)).toBe(false);
    vi.advanceTimersByTime(59_999);
    expect(rateLimit(key, 1, 60_000)).toBe(false);
    vi.advanceTimersByTime(1);
    expect(rateLimit(key, 1, 60_000)).toBe(true);
  });

  it("compte chaque clé séparément", () => {
    expect(rateLimit("test:a", 1, 60_000)).toBe(true);
    expect(rateLimit("test:b", 1, 60_000)).toBe(true);
    expect(rateLimit("test:a", 1, 60_000)).toBe(false);
  });

  it("le ménage (plus de 10 000 clés) ne supprime pas une clé encore active", () => {
    // Clé active, épuisée, dont la fenêtre court encore après le ménage.
    expect(rateLimit("test:actif", 1, 60_000)).toBe(true);
    expect(rateLimit("test:actif", 1, 60_000)).toBe(false);
    for (let i = 0; i < 10_001; i++) rateLimit(`test:masse:${i}`, 1, 1_000);
    vi.advanceTimersByTime(1_000);
    // Nouvelle clé : la table dépasse 10 000 entrées, le ménage des clés expirées se déclenche.
    expect(rateLimit("test:apres-menage", 1, 60_000)).toBe(true);
    // Supprimée à tort, la clé active repartirait de zéro et serait acceptée.
    expect(rateLimit("test:actif", 1, 60_000)).toBe(false);
    expect(rateLimit("test:apres-menage", 1, 60_000)).toBe(false);
    expect(rateLimit("test:masse:0", 1, 1_000)).toBe(true);
  });
});

describe("ménage des compteurs (durée annoncée par la politique de confidentialité)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-26T12:00:00Z"));
    sweepExpired(Date.now() + 24 * 3_600_000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sur une instance peu sollicitée, un compteur expiré est retiré à la requête suivante (une minute au plus après)", () => {
    rateLimit("pdf-head:203.0.113.7", 60, 60_000);
    vi.advanceTimersByTime(60_000);
    // Une autre adresse passe : le compteur de 203.0.113.7, fenêtre terminée, disparaît sans attendre 10 000 clés.
    rateLimit("pdf-head:198.51.100.2", 60, 60_000);
    expect(sweepExpired(Date.now())).toBe(1);
  });

  it("un compteur d'une heure (feedback-post) reste le temps de sa fenêtre, puis part", () => {
    rateLimit("feedback-post:uid", 5, 3_600_000);
    vi.advanceTimersByTime(3_599_999);
    rateLimit("pdf-head:x", 60, 60_000);
    expect(sweepExpired(Date.now())).toBe(2);
    vi.advanceTimersByTime(60_001);
    rateLimit("pdf-head:y", 60, 60_000);
    expect(sweepExpired(Date.now())).toBe(1);
  });
});

describe("clientIp", () => {
  it("premier élément de x-forwarded-for, depuis une requête ou des en-têtes", () => {
    expect(clientIp(new Request("https://s.test/", { headers: { "x-forwarded-for": " 203.0.113.7 , 10.0.0.1" } }))).toBe("203.0.113.7");
    expect(clientIp(new Headers({ "x-forwarded-for": "198.51.100.2" }))).toBe("198.51.100.2");
  });

  it("« anon » sans en-tête exploitable", () => {
    expect(clientIp(new Headers())).toBe("anon");
    expect(clientIp(new Headers({ "x-forwarded-for": " ,1.2.3.4" }))).toBe("anon");
  });

  it("App Hosting (CLIENT_IP_HEADER) : l'en-tête écrit par la plateforme, jamais x-forwarded-for que le client remplit", () => {
    vi.stubEnv("CLIENT_IP_HEADER", "x-fah-client-ip");
    // En-têtes relevés en production : le client a envoyé x-forwarded-for: 6.6.6.6, Google a ajouté l'IP vue, l'IP du
    // site et un relais, et a réécrit x-fah-client-ip.
    const relayed = { "x-fah-client-ip": " 203.0.113.7 ", "x-forwarded-for": "6.6.6.6,203.0.113.7,35.219.200.121,74.125.208.100" };
    expect(clientIp(new Headers(relayed))).toBe("203.0.113.7");
    expect(clientIp(new Request("https://s.test/", { headers: relayed }))).toBe("203.0.113.7");
    expect(clientIp(new Headers({ "x-forwarded-for": "203.0.113.7" }))).toBe("anon");
  });
});

describe("rejectCrossSite (CSRF)", () => {
  const post = (headers: Record<string, string>) => new Request("https://sextant.test/api/favorites", { method: "POST", headers });

  it("laisse passer une requête du même site", () => {
    expect(rejectCrossSite(post({ "sec-fetch-site": "same-origin", origin: "https://sextant.test", host: "sextant.test" }))).toBeNull();
  });

  it("laisse passer une requête sans Origin (client non navigateur, pas de risque CSRF)", () => {
    expect(rejectCrossSite(post({ host: "sextant.test" }))).toBeNull();
  });

  it("refuse Sec-Fetch-Site: cross-site", async () => {
    const res = rejectCrossSite(post({ "sec-fetch-site": "cross-site", host: "sextant.test" }));
    expect(res?.status).toBe(403);
    expect(await res?.json()).toEqual({ error: "Requête refusée." });
  });

  it("refuse une Origin qui ne correspond pas à l'hôte (navigateur sans Sec-Fetch-Site)", () => {
    expect(rejectCrossSite(post({ origin: "https://attaquant.test", host: "sextant.test" }))?.status).toBe(403);
  });

  it("compare Origin à x-forwarded-host en priorité (derrière le proxy Vercel)", () => {
    expect(rejectCrossSite(post({ origin: "https://sextant.test", "x-forwarded-host": "sextant.test", host: "interne.vercel" }))).toBeNull();
    expect(rejectCrossSite(post({ origin: "https://interne.vercel", "x-forwarded-host": "sextant.test", host: "interne.vercel" }))?.status).toBe(403);
  });

  it("refuse une Origin illisible (« null » des iframes sandbox)", () => {
    expect(rejectCrossSite(post({ origin: "null", host: "sextant.test" }))?.status).toBe(403);
  });
});

describe("rejectLargeBody", () => {
  const withLength = (n?: number) => new Request("https://sextant.test/api/x", { method: "POST", headers: n === undefined ? {} : { "content-length": String(n) } });

  it("refuse un corps annoncé au-delà de la borne (413)", () => {
    expect(rejectLargeBody(withLength(16_385))?.status).toBe(413);
    expect(rejectLargeBody(withLength(40_000), 32_768)?.status).toBe(413);
  });

  it("accepte un corps dans la borne ou sans taille annoncée", () => {
    expect(rejectLargeBody(withLength(16_384))).toBeNull();
    expect(rejectLargeBody(withLength())).toBeNull();
  });

  it("refuse une longueur annoncée illisible ou négative", () => {
    const withHeader = (v: string) => new Request("https://sextant.test/api/x", { method: "POST", headers: { "content-length": v } });
    expect(rejectLargeBody(withHeader("abc"))?.status).toBe(413);
    expect(rejectLargeBody(withHeader("-1"))?.status).toBe(413);
  });
});
