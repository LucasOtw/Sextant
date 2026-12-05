# Assistants IA : ajouts par le serveur MCP (05/12/2026)

## Pourquoi

Un assistant branché sur Sextant (connecteur Claude) voulait ranger douze articles sur la voix dans les favoris ou dans
une liste « Sujet voix ». Le serveur MCP n'offrait que la lecture (8 outils).

## Ce qui est en place

- Droit par clé : champ `canWrite` de `apiKeys/{empreinte}`, absent = lecture seule (toutes les clés existantes).
  Interrupteur « Autoriser les ajouts » sur chaque clé de Mon compte (`PATCH /api/account/keys/[id]`, corps
  `{ canWrite }`). L'accorder exige une connexion Google récente et relit l'état du compte (`requireFreshLogin`, comme
  la création d'une clé, SEC-09) ; le retirer, non.
- La route MCP pose la portée `write` pour une clé autorisée. Trois outils d'ajout, refusés sinon avec un message qui
  renvoie à Mon compte : `add_to_favorites`, `create_list`, `add_to_list` (range aussi en favoris, comme le site). Rien
  ne se supprime ni ne se modifie par le serveur. Un outil d'ajout s'enregistre par `registerWriteTool`
  (`lib/mcp-tools.ts`), qui porte le refus.
- Garde-fous : 25 articles au plus par appel ; seau `mcp-write` à 90 ajouts par minute et par compte, compté par
  article ; une liste désignée par une partie de son nom doit être la seule à correspondre ; OpenAlex lu en une requête
  pour tout l'appel (`getWorksForSnapshots`), et plus attendu après une panne ; le bilan nomme les articles déjà
  présents, introuvables et non traités.
- Textes : politique de confidentialité (le droit d'ajout est stocké avec la clé et figure dans l'export), annonce MCP,
  aide de Mon compte, consignes du serveur.

## Pour s'en servir

1. Mon compte → Assistants IA (MCP) → « Autoriser les ajouts » sur la clé du connecteur (reconnexion Google demandée).
2. Rafraîchir le connecteur dans Claude, ou ouvrir une nouvelle conversation : le client garde la liste des outils en
   mémoire.

## Vérification

- Lint, typage, 750 tests unitaires, 62 sur émulateur, build ; banc d'accessibilité de `/confidentialite`.
- Bout en bout sur émulateurs (Playwright, vrais appels MCP, vrai OpenAlex) : clé en lecture seule refusée ; droit
  accordé ; 11 outils listés ; ajout en favoris ; liste créée puis remplie ; droit retiré (sombre, mobile) puis refus.

## Pistes écartées

- `requireScopes` du SDK (défi OAuth) : une clé d'API ne sait pas y répondre, l'assistant doit lire où autoriser les
  ajouts.
- Une transaction pour tout le lot : le bilan deviendrait tout ou rien en cas de panne de Firestore, et `addFavoriteIn`
  serait à refondre.
