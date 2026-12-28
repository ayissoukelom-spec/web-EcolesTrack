# EcoleTrack Web — Suivi de reprise

Dernière consolidation documentaire : 2026-12-28. Ce fichier consigne les éléments disponibles localement; il ne certifie pas l’état des services Render ni celui des bases distantes.

## État Git courant

- Branche de travail : `development`, HEAD `8b1f567129339f37f526a7f45926ca5979ccd84a`.
- `origin/staging` : `8b1f567129339f37f526a7f45926ca5979ccd84a` au dernier fetch documenté.
- `origin/main-corrigee-render` : `4798a3f136c3a5962aef68b2a4c776dfde9581fb` au dernier fetch documenté.
- La branche locale historique `main-corrigee-render` reste sur `c3d47f3838d9c6ded940e7c25d74ffdefdb44853`; elle n’a pas été modifiée.
- La correction ciblée de sécurité est locale et non publiée. Aucun changement de branche, commit, push ou déploiement n’a été fait.
- Les modifications de cette intervention ne sont pas indexées. `Logonew.png` reste non suivi et intact.

## Corrections de sécurité ciblées — 2026-12-28

### Configuration PostgreSQL

- Le `drizzle.config.json` racine a été retiré de l’arbre de travail après vérification qu’aucun script ni code du dépôt ne le référence. Les scripts `db:generate` et `db:migrate` sélectionnent explicitement `src/db/drizzle.config.ts`.
- Le host littéral de l’ancien fichier était loopback; cela semble correspondre à une configuration locale, mais un tunnel local ou une réutilisation ailleurs ne peut pas être exclu. La validité du compte/mot de passe n’a pas été établie.
- Le fichier supprimé reste présent dans l’historique Git et dans la version commitée jusqu’à une publication autorisée. Aucune réécriture d’historique ni rotation n’a été effectuée.
- Action manuelle : vérifier auprès du responsable DB si l’ancien compte est encore valide ou réutilisé, et s’il a été configuré dans un secret de service. S’il a pu être valide, créer/activer un compte de remplacement à privilèges minimaux, mettre à jour les variables d’environnement par environnement, valider la connexion selon la procédure autorisée, puis révoquer l’ancien compte. Ne pas transmettre les valeurs dans un ticket ou un rapport.

### TLS PostgreSQL

- `src/db/drizzle.config.ts` conserve `rejectUnauthorized: false` pour les commandes Drizzle, qui utilisent cette config TypeScript. Cette option chiffre la connexion TLS sans vérifier l’identité du serveur.
- La `Pool` d’exécution dans `src/db/index.ts` ne configure pas explicitement `ssl`. Le mode réseau effectif n’est pas vérifié.
- Aucune modification TLS n’a été faite : les scripts peuvent utiliser PostgreSQL local, une URL Render interne ou une URL externe. Render documente des certificats auto-signés pour TLS interne, incompatibles avec la vérification de chaîne, et des certificats gérés pour les connexions externes. Il faut identifier le mode effectivement configuré et la chaîne de confiance avant de choisir `verify-full`, `require` ou TLS désactivé localement.
- Action manuelle : identifier si chaque `SQL_HOST` est loopback, endpoint interne Render ou endpoint externe, sans copier de secret; confirmer la politique de certificat avec le responsable d’environnement. Ensuite seulement, définir une politique TLS explicite par environnement et la valider via une connexion autorisée.

### Cache HTTP API

- Un middleware placé avant l’authentification et les handlers applique `Cache-Control: private, no-store` aux chemins `/api` et `/api/**`, y compris refus d’accès, erreurs et documents.
- Le handler de logo d’établissement a été aligné sur `private, no-store`; les protections déjà `no-store` restent compatibles.
- Le middleware ne couvre pas les assets hors `/api`; `express.static(distPath)` reste inchangé. Aucun endpoint API n’avait de directive `public`/`max-age` à préserver dans le code inspecté.

### Tests et contrôles

- Réussis : `npm.cmd test -- src/lib/apiResponseCachePolicy.test.ts src/db/drizzleConfigSecurity.test.ts` — 2 fichiers, 7 tests passés.
- Réussi : `npm.cmd run lint` (`tsc --noEmit`).
- Tentative non concluante : l’ancien test d’intégration `src/serverSecurityHeaders.test.ts` appelle `createApp()`, qui exécute `ensureTokenBlacklistTableExists()` et tente une connexion PostgreSQL. Le test a tenté `127.0.0.1` avec des valeurs factices; l’authentification a échoué avant exécution du SQL. Aucun changement de schéma n’a eu lieu. Ce test n’a pas été relancé; les tests cache ajoutés utilisent Express/Supertest isolés, sans `server.ts` ni DB.
- Règle pour la suite : les tests doivent rester isolés de toute connexion PostgreSQL réelle, sauf autorisation explicite de l’utilisateur.
- Aucun autre test, scan actif, accès distant ou migration n’a été exécuté.
### Alertes ZAP et réserves

- Alertes CORS/HSTS rapportées sur Google Fonts : elles concernent des ressources tierces. Aucune modification de fontes, CSP, HSTS, cartes ou graphiques n’a été faite.
- Commentaire Microsoft du bundle : notice de licence `tslib`, conservée.
- Timestamps : suites numériques du bundle local identifiées dans une constante `LN10` et un identifiant ASN.1/crypto; pas de timestamp secret confirmé. La preuve exacte ZAP reste nécessaire pour classer définitivement cette alerte.
- Le rapport ZAP seul ne valide pas la sécurité globale. Le statut de déploiement et les en-têtes réellement servis ne sont pas vérifiés dans cette intervention.

## Chantiers validés — portée documentaire

Les éléments ci-dessous sont des règles métier confirmées par l’utilisateur dans le contexte de reprise; ils ne signifient pas que chaque scénario vient d’être retesté :

- Périmètre EcoleTrack Web multifonction, architecture B; APK et API mobile hors périmètre.
- Isolation par établissement et par année scolaire; permissions appliquées côté serveur.
- Accès enseignant limité aux couples exacts classe + matière attribués dans son établissement.
- Conservation et consultation autorisée des années précédentes; pas de promotion automatique des élèves sans autorisation; création de classes d’établissement réservée au Super Admin.
- Règles de première émission, générations suivantes et vérification serveur des bulletins officiels, états de vérification et ajout physique des signatures/cachets.
- Contrôles de présence : emplacement configuré par le School Admin prioritaire, trois mesures fraîches et cohérentes, prévisualisation, confirmation, correction manuelle confirmée, sans suivi permanent.

Le journal Git local montre des commits récents portant sur les bulletins, évaluations et périmètres d’accès. Cela ne certifie pas à lui seul une qualification fonctionnelle ou un déploiement.

## Chantiers ouverts

- Aucun chantier ouvert n’est attesté par un registre projet consolidé dans les fichiers consultés.
- Les prochains travaux restent à préciser par l’utilisateur.

## Chantiers suspendus

- Passage automatique des élèves en classe supérieure : explicitement hors chantier sans autorisation.
- APK et API mobile : exclus des corrections Web sans autorisation explicite.

## Migrations PostgreSQL

- Le dépôt contient des migrations Drizzle et des scripts manuels/consolidés, avec numéros dupliqués, sauts et historique réparti entre répertoires.
- Le journal Drizzle ne décrit qu’une partie des fichiers présents.
- Aucune base distante n’a été consultée; les migrations appliquées, backfills et privilèges SQL de staging/production sont **non vérifiés**. Une tentative locale de démarrage de test a été refusée à l’authentification avant exécution SQL.
- Aucune migration PostgreSQL n’a été préparée ou exécutée pendant cette intervention.
- Toute migration future doit être autorisée, examinée, puis exécutée manuellement par l’utilisateur.

## Qualifications de la prise de connaissance initiale

- Aucun test ni qualification n’avait été exécuté pendant la prise de connaissance initiale.
- Les suites de tests présentes dans le dépôt n’avaient pas été relancées à cette date.
- État de qualification Render/staging et production : **non vérifié**.

## Commits et déploiements

- Aucun commit, push ou déploiement n’a été effectué pendant cette consolidation.
- Les références distantes ont été actualisées par fetch ciblé de `staging` et `main-corrigee-render`.
- Le fetch confirme les références Git distantes, pas le code effectivement servi par Render.

## Réserves de sécurité permanentes

- L’ancien `drizzle.config.json` a contenu des identifiants littéraux et demeure dans l’historique Git. Sa suppression locale ne révoque pas un compte actif; la validité et toute réutilisation restent à vérifier manuellement.
- La validation TLS du fichier Drizzle TypeScript reste ouverte jusqu’à identification du type d’endpoint PostgreSQL et de la chaîne de confiance.
- Aucune base distante ni configuration Render n’a été consultée.
- Les états de migration et de déploiement ne doivent pas être déduits de la seule présence de fichiers ou de références Git.
