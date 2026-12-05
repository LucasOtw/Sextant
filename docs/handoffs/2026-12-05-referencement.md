# Référencement : plan et mise en place (05/12/2026)

## Constat

- Aucune page de sextant.site dans les moteurs. Causes : domaine récent (29/09), site hors ligne du 24/10 au 05/12
  (équipe Vercel en pause), jamais déclaré à Google ni à Bing, aucun lien entrant (la fiche GitHub pointait encore vers
  `sextant-psi.vercel.app`, supprimée).
- La base technique est saine (QUAL-16 à QUAL-18) : titre, description et adresse canonique par page, plan du site
  (accueil, 16 thèmes, pages d'information, sélection du moment), robots.txt, pages personnelles en `noindex`, fiches
  articles en « index, nofollow » (pas de parcours sans fin d'OpenAlex), pas de soft 404.
- « Sextant » seul désigne d'abord l'instrument de navigation (Wikipédia, Britannica, musées, dictionnaires) et, en
  France, les fonds Sextant d'Amiral Gestion.

## Objectifs réalistes

| Requête | Objectif | Délai |
|---|---|---|
| « sextant.site », « Sextant articles scientifiques », « Sextant recherche scientifique », « Sextant OpenAlex » | 1er résultat | quelques jours à trois semaines après la déclaration à Google |
| « informatique articles scientifiques » et les autres thèmes | présence, sans garantie | plusieurs mois |
| « Sextant » seul | première page, sans garantie | plusieurs mois ; dépend des liens et des recherches de la marque, pas du code |

## Dans le code

- Données structurées de l'accueil (`lib/structured-data.ts`, schema.org `WebSite` et `Organization`) : Google affiche
  « Sextant » comme nom du site au-dessus du résultat et relie la marque au logo et au dépôt GitHub.
- Titre de l'accueil « Sextant — recherche d'articles scientifiques, sans détour » (l'ancien, « la littérature
  scientifique », ne contenait pas ce que l'on tape) ; description « Moteur de recherche gratuit d'articles
  scientifiques… » (`SITE.description`). Le slogan reste sur l'image de partage et dans le manifeste.
- Titres des thèmes : « Informatique : articles scientifiques ».
- robots.txt : moteurs de réponse des assistants (OAI-SearchBot, Claude-SearchBot, PerplexityBot) admis sur l'accueil,
  les thèmes et les pages d'information, jamais sur les fiches articles ; robots d'entraînement des IA toujours refusés.

## Hors du code

- Fiche du dépôt GitHub : adresse https://sextant.site, description, sujets (openalex, search-engine…).
- Google Search Console : propriété de domaine `sextant.site`, validée par un enregistrement TXT de la zone Cloud DNS
  `sextant-site` (à garder, comme celui d'App Hosting `fah-claim` à côté) ; plan du site lu le 05/12 (28 adresses).
- Bing Webmaster Tools : site importé depuis Search Console le 05/12, plan du site envoyé. L'import donne à Bing un accès
  en lecture à Search Console, qui lui sert à revérifier la propriété : le retirer ferait perdre le site dans Bing. Bing
  sert aussi DuckDuckGo, Qwant, Ecosia et la recherche de ChatGPT.

## Notoriété (Lucas)

Pour « Sextant » seul, ce sont les liens vers le site et les recherches de la marque qui comptent :

1. Partager le lien : profil et publication LinkedIn, README du profil GitHub, réseaux.
2. Là où l'on cherche ce genre d'outil : groupes de doctorants, page « outils » de la BU, enseignants du master,
   forums (r/france, r/AskAcademia), Discord ou Slack de laboratoire.
3. Annuaires : AlternativeTo (alternative à Google Scholar), puis Product Hunt.
4. Écrire « Sextant » avec « articles scientifiques » près du lien, pour que la marque reste attachée au sujet.

## Suivi

- Le jour de la mise en ligne : demander l'indexation de l'accueil, d'« À propos » et des thèmes (Search Console →
  Inspection de l'URL ; Bing → Envoyer des URL).
- Trois jours après la mise en ligne : Search Console → Pages, l'accueil doit être indexé (sinon : inspection de
  l'adresse, demande d'indexation).
- À une semaine, puis un mois : Search Console → Performances (requêtes de la marque, clics), pages indexées, signaux
  web essentiels ; même lecture dans Bing Webmaster Tools.

## Pistes écartées

- Balisage `ScholarlyArticle` ou balises Google Scholar sur les fiches articles : pas de résultat enrichi propre chez
  Google, et Google Scholar indexe les sites qui publient les articles, pas ceux qui reprennent leurs notices.
- FAQ balisée : ses résultats enrichis sont réservés aux sites officiels de santé et d'administration depuis 2023.
- IndexNow : le plan du site envoyé à Bing suffit pour une trentaine d'adresses.
- Pages écrites pour le référencement (guides) : utiles plus tard pour des recherches hors marque, pas pour la marque.
