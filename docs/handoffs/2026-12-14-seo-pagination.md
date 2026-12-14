# Pagination des thèmes, robots.txt et budget OpenAlex (14/12/2026)

Déclencheur : Search Console signale le 14/12 un nouveau motif, « Autre page avec balise canonique correcte ».
`/theme/<slug>?page=1` répondait 200 avec le contenu de la page du thème : Google regroupait ce doublon.

## Changements

- `src/proxy.ts` : un thème demandé avec un `?page=` qui vaut la première page (1, 0, vide, illisible) est redirigé
  en 301 vers la même adresse sans `page`, les autres paramètres gardés. Next envoie l'adresse en relatif
  (`location: /theme/informatique`). Pages 2 et suivantes, `/search` et thèmes inconnus : inchangés. Next 16 :
  `proxy.ts` remplace `middleware.ts`.
- `src/lib/search-params.ts` : `pageNumber()`, la règle de lecture du numéro de page, partagée par la page et le proxy.
- `src/app/robots.ts` : `Disallow: /theme/*page=` retiré des deux groupes (tous les robots, moteurs de réponse des
  assistants). Les pages 2 et suivantes ont leur titre (« … — page N ») et leur canonique : Google peut les lire.
  Les autres exclusions restent (`/api/`, `/search`, `/article/*/lire`, `/__/auth/`).
- Aucun lien interne ne produisait `?page=1` : la pagination et les filtres retiraient déjà le paramètre.

## Vérifié, sans changement

- Canoniques : thème → lui-même ; `?page=N` (N ≥ 2) → lui-même ; filtres (`?sort`, `?q`, `?from`…) → thème ; sujet
  (`?topic`) → lui-même, liste distincte (QUAL-18) ; article → `/article/W…`, jamais un thème.
- Plan du site : accueil, 16 thèmes, `/retours` et 4 pages d'information (22 adresses), plus jusqu'à 6 articles de la
  sélection de l'accueil. Ces articles manquent quand OpenAlex ne répond pas à la régénération (cas du 14/12).
- Cache des appels OpenAlex : déjà en place (`fetch` avec `next.revalidate`, `src/lib/openalex.ts`) : listes 10 min,
  sujets 24 h, notices 1 h. Next ne garde que les réponses 200 et sert l'ancienne version pendant qu'il la rafraîchit :
  un 429 n'est jamais mis en cache. Une relance après 1,2 s existe aussi. Mesuré avec `next start` en local : 1,5 s au
  premier affichage d'un thème, 20 ms aux suivants.

## Cause des messages « OpenAlex est très sollicité »

- Le 14/12 vers 19 h 30, toutes les pages de thème en ligne affichaient ce message, sans aucun article.
- La clé OpenAlex de `.env.local` (a priori celle de la production) répondait 429 `daily_budget` : 10 000 crédits
  (1 $) par jour, tous consommés, remise à zéro à minuit UTC (1 h à Paris). Chaque liste ou notice coûte un crédit ;
  une fiche article en coûte 2 à 3.
- Le cache vit dans l'instance App Hosting et disparaît quand le serveur se met en veille (`minInstances: 0`). Il ne
  protège donc pas d'un budget épuisé.
- Consommateurs inconnus sans les journaux. Piste : des robots sur les fiches articles. Sur App Hosting, le User-Agent
  vaut toujours « Google » : le proxy ne peut pas refuser un robot par son nom.
- Ouvrir `?page=` aux robots ajoute de l'exploration, donc des appels à OpenAlex.

## Reste à faire

1. Avant de mettre le robots.txt en production : regarder la consommation (journaux App Hosting : nombre de
   « OpenAlex 429 », adresses les plus demandées ; utilisation de la clé sur openalex.org). Le commit du robots.txt
   est séparé : il peut attendre.
2. `www.sextant.site` : ajouter le domaine dans App Hosting, avec redirection vers `sextant.site`, puis poser les
   enregistrements indiqués dans la zone Cloud DNS `sextant-site` du projet `sextant-ba71a` (le DNS n'est plus chez
   Vercel).
3. `OPENALEX_MAILTO` : aucune adresse de contact dans le code ni la configuration (`LEGAL_CONTACT_EMAIL` vide), rien
   d'ajouté.

## Vérification après déploiement

```bash
curl -sI "https://sextant.site/theme/informatique?page=1" | grep -i "^HTTP\|^location"
```
Attendu : `301`, `location: /theme/informatique`.

```bash
curl -s "https://sextant.site/theme/informatique?page=2" | grep -o '<link rel="canonical"[^>]*>'
```
Attendu : `https://sextant.site/theme/informatique?page=2`.

```bash
curl -s "https://sextant.site/theme/informatique" | grep -o '<link rel="canonical"[^>]*>'
```
Attendu : `https://sextant.site/theme/informatique`.

```bash
curl -s https://sextant.site/robots.txt | grep -c "theme"
```
Attendu : `0`.

Une page de thème sans le message d'OpenAlex dépend du budget du jour, pas du cache. Search Console : ouvrir 2 ou 3
adresses du motif (des variantes), puis « Valider la correction ».
