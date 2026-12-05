import "server-only";
import type { App } from "firebase-admin/app";
import type { Auth } from "firebase-admin/auth";
import type { Firestore } from "firebase-admin/firestore";
import { logError } from "@/lib/log";

/**
 * Firebase côté serveur (SDK Admin). Identifiants, au choix :
 * - FIREBASE_ADMIN_ADC=1 (Firebase App Hosting, cf. apphosting.yaml) : le compte de service du serveur, sans clé
 *   exportée (identifiants par défaut de Google Cloud) ;
 * - FIREBASE_SERVICE_ACCOUNT : le JSON de la clé de compte de service, sur une seule ligne. Jamais exposé au client,
 *   jamais committé.
 *
 * Les modules firebase-admin sont importés à la demande : si leur chargement échoue dans un
 * environnement donné, l'erreur est attrapable et le reste du site continue de fonctionner sans comptes.
 */
let app: App | undefined;

interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

/** Résultat mémorisé de la lecture de FIREBASE_SERVICE_ACCOUNT (la variable ne change pas pendant la vie du processus). */
let parsed: { ok: true; sa: ServiceAccount } | { ok: false; reason: string } | undefined;

function readServiceAccount(): { ok: true; sa: ServiceAccount } | { ok: false; reason: string } {
  if (parsed) return parsed;
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) return (parsed = { ok: false, reason: "FIREBASE_SERVICE_ACCOUNT manquant." });
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    // Jamais l'erreur d'origine : le message de JSON.parse peut citer un extrait de la valeur (le compte de service).
    parsed = { ok: false, reason: "FIREBASE_SERVICE_ACCOUNT invalide : JSON illisible (vérifier le collage sur une ligne)." };
    console.error(`[firebase-admin] ${parsed.reason} Comptes désactivés.`);
    return parsed;
  }
  const sa = value as Partial<Record<keyof ServiceAccount, unknown>> | null;
  const missing = (["project_id", "client_email", "private_key"] as const).filter(
    (k) => typeof sa?.[k] !== "string" || !(sa[k] as string).trim(),
  );
  if (missing.length > 0) {
    // Seuls les noms des champs absents sont journalisés, jamais leur valeur.
    parsed = { ok: false, reason: `FIREBASE_SERVICE_ACCOUNT incomplet : ${missing.join(", ")} manquant(s).` };
    console.error(`[firebase-admin] ${parsed.reason} Comptes désactivés.`);
    return parsed;
  }
  return (parsed = { ok: true, sa: value as ServiceAccount });
}

/**
 * Vrai si le compte de service est présent ET exploitable. Un JSON mal collé masque le bouton « Se connecter »
 * (et laisse une ligne dans les journaux) au lieu de faire échouer chaque connexion après le passage par Google.
 */
export function isAdminConfigured(): boolean {
  if (emulatorProjectId() !== null) return true;
  return !devProdBlocked() && (usesRuntimeCredentials() || readServiceAccount().ok);
}

/** Compte de service du serveur plutôt qu'une clé (App Hosting). Lu aussi au build : le layout prérendu en dépend (isAuthEnabled). */
function usesRuntimeCredentials(): boolean {
  return process.env.FIREBASE_ADMIN_ADC === "1";
}

let devWarned = false;

/**
 * Garde-fou de développement (NEW-4) : `npm run dev` n'utilise pas la clé de production sans accord explicite. Sans
 * émulateur (`npm run dev:emu`) ni `ALLOW_PROD_DB=1`, les comptes sont désactivés en local au lieu de lire et d'écrire
 * la base réelle ; le reste du site fonctionne. Sans effet hors développement (build, production, aperçus, tests).
 */
function devProdBlocked(): boolean {
  if (process.env.NODE_ENV !== "development" || process.env.ALLOW_PROD_DB === "1") return false;
  if (!devWarned && process.env.FIREBASE_SERVICE_ACCOUNT) {
    devWarned = true;
    console.warn(
      "[firebase-admin] Développement : comptes désactivés pour ne pas toucher la base de production. " +
        "Lancer `npm run dev:emu` (émulateurs), ou ajouter ALLOW_PROD_DB=1 à .env.local pour travailler sur la production.",
    );
  }
  return true;
}

/**
 * Projet de l'émulateur local (`npm run dev:emu`, tests `npm run test:emulator`), ou null hors émulateur. Si FIRESTORE_EMULATOR_HOST est
 * défini, aucun identifiant n'est chargé : le SDK parle à l'émulateur. Seul un projet `demo-…` est accepté (Firebase
 * garantit qu'un tel projet n'atteint jamais un service réel), jamais celui de .firebaserc (la production).
 */
function emulatorProjectId(): string | null {
  if (!process.env.FIRESTORE_EMULATOR_HOST) return null;
  const projectId = process.env.GCLOUD_PROJECT || "demo-sextant";
  if (!projectId.startsWith("demo-")) {
    throw new Error(`Émulateur Firestore : projet « ${projectId} » refusé, seul un projet demo-… est accepté.`);
  }
  return projectId;
}

async function adminApp(): Promise<App> {
  if (app) return app;
  const emulated = emulatorProjectId();
  if (emulated) {
    const { getApps, initializeApp } = await import("firebase-admin/app");
    app = getApps()[0] ?? initializeApp({ projectId: emulated });
    return app;
  }
  if (devProdBlocked()) throw new Error("Base de production refusée en développement (ALLOW_PROD_DB=1 ou npm run dev:emu).");
  if (usesRuntimeCredentials()) {
    const { applicationDefault, getApps, initializeApp } = await import("firebase-admin/app");
    const projectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT;
    app = getApps()[0] ?? initializeApp({ credential: applicationDefault(), projectId });
    return app;
  }
  const read = readServiceAccount();
  if (!read.ok) throw new Error(read.reason);
  const { sa } = read;
  const { cert, getApps, initializeApp } = await import("firebase-admin/app");
  app =
    getApps()[0] ??
    initializeApp({
      credential: cert({
        projectId: sa.project_id,
        clientEmail: sa.client_email,
        // Les sauts de ligne de la clé arrivent échappés quand le JSON est collé sur une ligne.
        privateKey: sa.private_key.replace(/\\n/g, "\n"),
      }),
      projectId: sa.project_id,
    });
  return app;
}

export async function adminAuth(): Promise<Auth> {
  const { getAuth } = await import("firebase-admin/auth");
  return getAuth(await adminApp());
}

let db: Firestore | undefined;

/**
 * Firestore en REST plutôt qu'en gRPC (PERF-24) : démarrage à froid plus léger (~40 à 120 ms par instance), et le
 * serveur n'écoute aucun flux (ni onSnapshot ni listen, seuls usages qui exigent gRPC). Transactions, batch et
 * recursiveDelete fonctionnent en REST. `initializeFirestore` renvoie l'instance existante si les réglages sont les
 * mêmes ; ne jamais appeler `settings()` ici (« You can only call settings() once » dès la 2e requête).
 */
export async function adminDb(): Promise<Firestore> {
  if (db) return db;
  const { getFirestore, initializeFirestore } = await import("firebase-admin/firestore");
  const firebaseApp = await adminApp();
  try {
    // Sur l'émulateur (tests), gRPC : en REST, le SDK Firestore exige des identifiants Google même pour l'émulateur.
    db = initializeFirestore(firebaseApp, { preferRest: !process.env.FIRESTORE_EMULATOR_HOST });
  } catch (e) {
    // Instance déjà créée avec d'autres réglages dans ce processus (rechargement à chaud en dev) : on la reprend.
    // Journalisé : un repli inattendu en gRPC (en production) doit rester visible.
    logError("firebase.adminDb", e);
    db = getFirestore(firebaseApp);
  }
  return db;
}
