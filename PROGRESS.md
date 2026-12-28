# EcoleTrack Web — Suivi de reprise

Dernière consolidation documentaire : 2026-12-28. Ce fichier consigne les éléments disponibles localement; il ne certifie pas l’état des services Render ni celui des bases distantes.

## Cohérence date d’évaluation et période scolaire — chantier local

- Cause : `resolveSchoolTermForClass` acceptait un `requestedTermId` compatible avec le cycle de classe sans vérifier que la date fournie appartenait à ses bornes.
- Correction locale : quand un appel fournit une date et un `termId`, le service exige que la date résolve vers ce même terme; sinon il renvoie `La période sélectionnée ne correspond pas à la date de l’évaluation.` La sélection automatique sans `termId` conserve sa résolution par date.
- Les appelants qui vérifient uniquement la disponibilité d’un terme transmettent encore une date vide et ne sont pas soumis à ce contrôle. Les publications groupées continuent d’imposer qu’un seul terme couvre toute leur période.
- La correction ne modifie aucune donnée historique, note, bulletin ou instantané et ne requiert aucune migration.
- Périmètre des fichiers modifiés : `src/lib/educationStructure.ts`, son test unitaire, `AGENTS.md` et ce suivi. Aucun fichier APK ou API mobile visé.
- Tests ciblés isolés réussis : 98 tests au total — 61 dans `educationStructure`, publications groupées et bulletins mensuels, puis 37 dans `bulletinService`. Les tests de `educationStructure` remplacent le module DB par un mock. Aucun accès PostgreSQL n’a été effectué.
- Contrôle TypeScript ciblé réussi pour `educationStructure.ts` et son test. Le premier contrôle global a identifié deux TS1127 préexistantes; elles sont corrigées et requalifiées ci-dessous.
- La vérification de conservation du trimestre à la saisie tardive repose sur le code de la route des notes : les notes référencent l’évaluation et cette route ne met pas à jour son `termId`. Aucune qualification HTTP de cette route avec une base n’a été effectuée.
- Correction préalable au commit : deux suffixes littéraux `\n` (U+005C U+006E) causaient TS1127 dans `LoginView.test.tsx` et `passwordChangeValidation.test.ts`. Ils étaient déjà présents à l’identique dans `HEAD`; seuls ces suffixes ont été retirés et les fermetures de blocs du premier test ont été remises sur des lignes distinctes, sans changement d’assertion.
- Tests ciblés réussis : 26 au total — `LoginView.test.tsx` (18) et `passwordChangeValidation.test.ts` (8). `npm.cmd run lint` (`tsc --noEmit`) a ensuite réussi globalement. `git diff --check` réussi.
- L’utilisateur a validé la correction date/trimestre et ses résultats de tests, puis autorisé le commit et le push normal de ce chantier vers `origin/staging`. Le déploiement automatique staging est autorisé; son état Render n’est pas affirmé ici.

## État Git courant

- Avant le chantier date/trimestre, `development`, `origin/staging` et `origin/main-corrigee-render` étaient à `078a4f92b9e320d8fde22734947223dd428eb76e`, confirmé par fetch ciblé du 2026-12-28.
- La référence Git de production a donc bien reçu la promotion du changement volontaire de mot de passe. Cela confirme la promotion de branche, pas le commit réellement servi par Render; ce dernier n’a pas été vérifié dans cette intervention.
- La branche locale historique `main-corrigee-render` n’a pas été modifiée lors de la promotion.
- Le chantier date/trimestre et les corrections TS1127 sont autorisés pour publication vers `origin/staging`; l’état Render reste à confirmer séparément.
- `Logonew.png` reste non suivi et intact.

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

## Changement volontaire de mot de passe — implémentation locale

- Ajouté au menu profil commun pour les six rôles Web authentifiés existants; aucun parcours étudiant n’a été ajouté.
- Le formulaire partagé transmet le mot de passe actuel, le nouveau et sa confirmation; les valeurs restent en mémoire du composant et sont effacées après succès ou démontage/fermeture.
- `POST /api/auth/change-password` conserve `requireAuth`, prend exclusivement `req.user.id`, valide les types/tailles, la confirmation, le mot de passe actuel, la différence ancien/nouveau et la politique existante (8 caractères, majuscule, chiffre). Le champ `email` n’est plus utilisé par le client ni par la route; l’unique consommateur de code source trouvé était le formulaire Web.
- Vérification par `verifyLocalPassword`; les paramètres PBKDF2 restent inchangés. Aucun mot de passe n’est journalisé ou écrit dans un stockage navigateur.
- Limiteur séparé : 5 échecs par compte authentifié sur 15 minutes, succès exclus du compteur. La clé est l’ID serveur du compte afin que des utilisateurs partageant une IP ne se bloquent pas mutuellement. Le compteur `express-rate-limit` est en mémoire du processus; son état se réinitialise au redémarrage et n’est pas partagé entre plusieurs instances.
- Le changement réussi réutilise la révocation globale des sessions et la transaction de mise à jour existantes, y compris la révocation parent mobile déjà présente. Le poste courant est nettoyé et redirigé; le parcours obligatoire de première connexion garde son obtention de nouveau jeton.
- L’utilisateur a validé la recette locale de la fonctionnalité et des corrections ergonomiques; aucun scénario manuel plus précis n’est consigné comme qualification.
- Séries de tests, non cumulatives : (1) 54 tests initiaux sur 7 fichiers lors de l’implémentation, (2) 4 tests de formulaire après la première correction des icônes, (3) 23 tests ciblés sur formulaire et connexion après l’ergonomie et le message de réussite. Aucun de ces tests n’importe `server.ts` ni ne se connecte à PostgreSQL.
- `npm.cmd run lint` (`tsc --noEmit`) a réussi après les changements UI de cette recette. `git diff --check` est vérifié avant indexation.
- Le handler HTTP complet n’a pas été exercé avec une base réelle; les tests couvrent ses règles via helpers isolés, le formulaire, la limite et la primitive transactionnelle existante.
- Recette manuelle restante : valider le parcours avec les six comptes Web réels sur staging, la reconnexion avec le nouveau mot de passe, le refus avec l’ancien, les sessions parallèles et le parcours obligatoire/admin. Aucun test réel avec base n’a été effectué.
- Correction ergonomique locale : en-tête compact avec titre et fermeture, annulation à contraste explicite, retrait du padding modal doublé, et bascule automatique vers la page de connexion après confirmation serveur. La page de connexion consomme un marqueur temporaire de succès, jamais un mot de passe.
- Révocation multiposte : l’incrément global de génération serveur invalide immédiatement les anciennes sessions pour toute nouvelle requête protégée. Le poste courant est nettoyé/redirigé immédiatement; les autres onglets du même navigateur reçoivent l’événement `storage`. Sur un autre appareil, la redirection existante par réponse HTTP 401 attend la prochaine requête authentifiée. Aucun polling/WebSocket/SSE n’est ajouté; un appareil inactif ne peut donc pas être visuellement déconnecté immédiatement sans mécanisme de détection supplémentaire.
- Le contrôle HTTP complet avec une base réelle n’a pas été qualifié; aucun accès PostgreSQL n’a été effectué et aucune migration n’est nécessaire.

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
