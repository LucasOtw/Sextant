# Hébergement : de Vercel à Firebase App Hosting (05/12/2026)

## Pourquoi

L'équipe Vercel « Lucas Torres' projects » est en pause depuis le 24/10/2026 : quota Fluid Active CPU du plan Hobby
dépassé (robots qui suivaient les articles similaires sans fin, plus d'un million de requêtes en un mois, cf.
`src/lib/crawlers.ts`). Déploiements et modifications DNS y sont refusés tant que l'équipe n'est pas passée en Pro.

## Ce qui est en place

| Élément | Valeur |
|---|---|
| Projet | Firebase `sextant-ba71a`, offre Blaze, alerte de budget à 5 € |
| Backend | App Hosting `sextant`, europe-west4, Node 24, branche `main` déployée à chaque push (PR #69) |
| Adresses | https://sextant.site et https://sextant--sextant-ba71a.europe-west4.hosted.app |
| GitHub | connexion Developer Connect `apphosting-github-conn-41h0m`, autorisée par LucasOtw ; application GitHub installée sur `LucasOtw/Sextant` seulement |
| Secrets | `OPENALEX_API_KEY` (Secret Manager, version `latest`) ; pas de clé d'IA : condensé éteint |
| Comptes | SDK Admin par le compte de service du serveur (`FIREBASE_ADMIN_ADC=1`), sans clé exportée |
| Capacité | `maxInstances: 1`, `minInstances: 0` (`apphosting.yaml`) |

### Domaine

- `sextant.site` reste enregistré chez Vercel (bureau d'enregistrement), renouvellement automatique coupé, expiration
  le 29/09/2027. Seuls ses serveurs de noms ont changé (Vercel l'accepte malgré la pause).
- DNS : zone Cloud DNS `sextant-site` dans `sextant-ba71a`, serveurs `ns-cloud-d1` à `d4.googledomains.com`
  (environ 0,20 € par mois). Enregistrements : `A 35.219.200.111`, `TXT fah-claim=…` (preuve de propriété pour App
  Hosting), `CNAME _acme-challenge_5mj7aaoouifxmt2p` (certificat). Pas de DNSSEC, pas de courriel, pas de `www`.
- Certificat Google Trust Services émis le 05/12, renouvelé par App Hosting tant que le CNAME reste en place.

### Pièges rencontrés

- Un secret créé dans Secret Manager, et non depuis la console App Hosting, n'est pas lisible par le backend : le
  build échoue en 20 s (« Misconfigured Secret », `secretmanager.versions.get` refusé). Correctif : rôles
  « Accesseur de secrets » et « Lecteur Secret Manager » sur le secret pour
  `firebase-app-hosting-compute@sextant-ba71a.iam.gserviceaccount.com` (ou `firebase apphosting:secrets:grantaccess`).
- Un déploiement manuel depuis une autre branche (console, « Créer un déploiement ») passe en production sans changer
  la branche par défaut ; le push suivant sur `main` le remplace.

## Constats sur la plateforme

Relevé le 05/12 avec une route qui renvoyait les en-têtes reçus, déployée quelques minutes depuis une branche
jetable (supprimée depuis), puis vérifié de l'extérieur (ce poste et Cloud Shell, deux IP différentes).

| En-tête reçu par le serveur | Valeur |
|---|---|
| `user-agent` | toujours « Google », navigateurs et robots confondus ; l'original n'est transmis nulle part |
| `x-fah-client-ip` | IP du visiteur ; une valeur envoyée par le client est écrasée |
| `x-forwarded-for` | `[valeur du client,] IP du visiteur, IP du site, relais Google` (IP du site : `35.219.200.121` pour hosted.app, `.111` pour sextant.site ; relais variable) |
| transmis tels quels | cookies, `origin`, `referer`, `sec-fetch-*`, `sec-ch-ua`, `accept-language`, `range` |

Conséquences, et ce que fait la PR de cette note :

1. **Limites de débit par IP communes à tous** : `TRUSTED_PROXY_HOPS=1` retenait l'IP du site. Mesuré : depuis Cloud
   Shell, une liste partagée répondait « Trop de requêtes » dès que ce poste avait épuisé son quota. Correctif :
   `CLIENT_IP_HEADER=x-fah-client-ip` (`src/lib/rate-limit.ts`, `apphosting.yaml`).
2. **Métadonnées en fin de page** : « Google » n'est pas un robot pour Next, qui envoyait le titre et les balises de
   partage des pages rendues à la demande vers 90 à 130 Ko, dans le corps. Les aperçus de liens et les moteurs qui
   n'exécutent pas le JavaScript ne les trouvaient pas. Correctif : « Google » seul ajouté à `htmlLimitedBots`
   (`src/lib/html-bots.ts`) ; tout le monde attend donc `generateMetadata` sur ces pages.
3. **Refus des robots par User-Agent inopérant** (`src/proxy.ts`) : rien à corriger dans l'appli. Restent
   `robots.txt` (respecté par GPTBot, ClaudeBot, CCBot…), la balise `robots` des fiches article (`follow: false`) et
   une instance au plus.

Vérifié en production le 05/12, sur un déploiement de la branche de cette PR :

- Limites de débit : ce poste a épuisé le quota d'une liste partagée. Dans la même minute, Cloud Shell a été servi
  normalement, et des `x-fah-client-ip` ou `x-forwarded-for` falsifiés n'ont rien débloqué.
- Métadonnées : titre et balises de partage sont dans le `<head>` sur six fiches article jamais chargées.

Autres points :

- Cloud Run n'est pas joignable en direct (403) : tout passe par le CDN d'App Hosting.
- `after()` (`src/lib/summaries.ts`, `api/auth/sessions`) : Cloud Run réduit le processeur après la réponse, le
  travail différé peut traîner. Cas rares aujourd'hui (condensé éteint, nouvel essai de suppression des clés).

## Reste à faire

1. **Fusionner la PR** de cette note dans `dev` puis `main` (le push sur `main` redéploie).
2. **Condensé IA** : la clé Mistral ne marche plus (offre gratuite sans clé d'API). Pour le rallumer : secret
   `MISTRAL_API_KEY` et variable `AI_MODEL` dans la console App Hosting (Paramètres → Environnement), puis l'accès au
   secret (piège ci-dessus).
3. **Pages légales** : `LEGAL_PUBLISHER_NAME` et `LEGAL_CONTACT_EMAIL` ne sont posées nulle part (pages en « [à
   compléter] ») ; l'avertissement de build de `next.config.ts` ne se déclenche plus (il lit `VERCEL_ENV`).
4. **Domaine** : renouvellement automatique coupé chez Vercel, expiration le 29/09/2027. Renouveler ou transférer
   avant (vérifier que la pause de l'équipe ne bloque pas le transfert).
5. **Coût** : l'alerte de 5 € prévient sans rien couper. Une instance au plus borne le calcul ; surveiller l'onglet
   Utilisation d'App Hosting les premières semaines. Si un robot ignore `robots.txt` : limite par IP sur les pages
   rendues (`src/proxy.ts`), possible maintenant que l'IP est fiable.
6. **Restes de Vercel** :
   - contrôle « Vercel » en échec sur chaque PR : déconnecter le dépôt du projet Vercel ;
   - banc a11y (`.github/workflows/a11y.yml`) lié aux aperçus Vercel : il ne tourne plus ;
   - tâche de rétention (`src/lib/retention.ts`) prévue dans `vercel.json` : Cloud Scheduler le jour où les durées
     sont fixées ;
   - `sextant-psi.vercel.app` encore dans les domaines autorisés de Firebase Auth : à retirer ;
   - commentaires qui citent les journaux ou le pare-feu de Vercel : à reprendre au fil des modifications.
7. **Clés du compte de service** `firebase-adminsdk` (créées le 23/09 pour Vercel) : inutiles en production
   (identifiants du serveur) ; supprimer celle qui ne sert pas en local.
8. **`www.sextant.site`** : pas configuré (il n'existait que par l'enregistrement joker de Vercel).
