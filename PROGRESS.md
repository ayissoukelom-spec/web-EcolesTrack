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

## Gestion Super Admin du cycle de vie des notes d'évaluation — préparation isolée staging

- Trois routes protégées Super Admin sont préparées : transfert intégral des notes vers une évaluation de même école/classe/année/période et de barème identique; remise à zéro des notes courantes avec maintien de l'évaluation; suppression d'une évaluation seulement si l'état persistant est `never`, aucune note courante et aucune référence officielle/dépendance bloquante.
- Le transfert conserve les notes et identités d'élèves sans conversion, autorise matière/type/coefficient différents, refuse toute destination non vide, et ne remplace pas une participation `absent` ou `graded` incompatible. Les participations `graded` source redeviennent `pending`; les destinations correspondantes deviennent `graded`. Les transactions verrouillent les évaluations et notes et utilisent le niveau `serializable`.
- La remise à zéro laisse les absences intactes et réinitialise uniquement les participations `graded` des notes supprimées. Les triggers de la migration marquent définitivement l'évaluation `ever`; aucune action ne peut revenir à `never`. Tous les chemins sensibles exigent confirmation explicite et motif, avec journal d'audit applicatif et audit technique existant.
- L'ancien endpoint DELETE collectif renvoie désormais un refus explicite; l'endpoint individuel est réservé au Super Admin. Les suppressions en cascade depuis une classe ou une école sont précontrôlées et refusées en présence d'un historique `ever`/`unknown` ou d'un bulletin officiel; les violations référentielles restantes retournent un conflit métier. La désactivation d'un compte enseignant reste une désactivation logique, pas une suppression de ses évaluations.
- Migration manuelle préparée : `drizzle/manual/0174_evaluation_grade_lifecycle_protection.sql`. Elle ajoute l'état `never`/`ever`/`unknown`, n'infère `ever` que depuis des preuves positives (notes présentes et références d'audit), laisse les historiques ambigus à `unknown`, ajoute l'unicité `(evaluation_id, student_id)`, des triggers monotones et remplace les FK d'évaluations `ON DELETE CASCADE` par `NO ACTION`. Elle s'arrête si des doublons existent; aucune ligne n'est nettoyée. Les contrôles pré/post sont dans les deux fichiers `0174_*_precheck.sql` et `0174_*_postcheck.sql`.
- La suppression protégée inspecte les instantanés officiels directs ainsi que le rattachement indirect bulletin-source / identité officielle. Les opérations de transfert et de remise à zéro sont bloquées dès qu'une référence officielle courante est détectée; aucun snapshot officiel n'est réécrit.
- Tests isolés réellement exécutés : `evaluationGradeLifecycle.test.ts` et `EvaluationGradeLifecyclePanel.test.tsx`, 15/15 réussis. `npm.cmd run lint` / TypeScript réussit. `git diff --check` réussit à la dernière vérification avant la présente mise à jour documentaire.
- Aucun accès ni SQL PostgreSQL n'a été effectué; aucun test HTTP contre une base ni aucune course PostgreSQL réelle ne sont qualifiés. La génération officielle prend un verrou de session par évaluation avant le calcul et le conserve jusqu'à la fin de l'émission; les écritures applicatives prennent le verrou transactionnel correspondant avant de verrouiller l'évaluation, et le trigger de notes rejoint le même verrou. Les lectures de bulletin prennent aussi un verrou FOR SHARE avant de charger les notes. Cela impose un ordre entre émission, saisie, transfert et remise à zéro; la concurrence réelle reste à confirmer manuellement après sauvegarde, précontrôle et application utilisateur de 0174.
- Déploiement applicatif à ordonner après application manuelle et postcontrôle de 0174 : le code lit `evaluations.grade_history_state` et appelle `public.evaluation_has_official_bulletin_reference`; il ne doit donc pas être déployé avant que le schéma et la fonction existent.
- Aucun commit, push, migration exécutée, opération PostgreSQL, modification mobile ou changement de development effectué dans cette intervention.
- La création applicative d'une évaluation ne crée pas de participation: la route POST évaluations insère seulement l'évaluation, tandis que les lignes de participation sont écrites par la route de saisie explicite et par le transfert. Une ligne pending existante est donc traitée comme une dépendance explicite et bloque la suppression; une participation absence, les notes et les notifications historiques ne sont jamais supprimées en cascade. Les FK vers évaluations sont passées à NO ACTION par 0174.
- Plan transactionnel après précontrôle: sur une fixture synthétique dédiée, vérifier sous Super Admin le transfert intégral (notes identiques, source vide, destination remplie), la remise à zéro (zéro note, évaluation conservée, absence intacte, marqueur ever), le refus de suppression pour ever et unknown, et la suppression d'une évaluation
ever sans participation ni notification. Vérifier également le refus pour autre rôle, autre école/classe/année/période, barème différent, destination non vide et course avec une saisie. Terminer chaque scénario par ROLLBACK; aucune qualification ne doit utiliser une émission officielle réelle. Une fixture de course avec première émission exige une émission synthétique et doit être isolée de toute identité réelle.

## Staging follow-up — evaluation-grade lifecycle qualification (2027-01-01)

- Automatic individual and class official issuance now acquires the shared per-evaluation advisory locks before reading grade rows and keeps them through the issuance transaction. Grade entry, transfer, reset, participation updates, deletion and the database grade trigger use the same lock namespace and sorted lock order where multiple evaluations are involved. Evaluation grade reads in the snapshot persistence use `FOR SHARE`.
- A fresh never-graded evaluation has no automatically-created participation row. Creating an evaluation can create parent notification rows; migration 0174 now changes only the nullable `notifications.evaluation_id` FK to `ON DELETE SET NULL`, preserving notification rows and delivery history while permitting an otherwise-safe evaluation deletion. Existing participation, note, audit and official-bulletin dependencies still block deletion; no cascade deletion is introduced.
- Migration 0174 and its precheck fail closed on missing required staging schema, unsupported FK properties and pre-existing duplicate grade pairs; they do not depend on annual migrations 0170–0173. The postcheck verifies marker/default, uniqueness, triggers, audit-proof backfill, function ACLs, security mode and pinned search_path.
- Compatibility order: run and review precheck, take/verify backup, manually apply 0174, run postcheck, then deploy this application. The old application remains schema-compatible: grade triggers mark positive writes and guard unsafe deletes; the old bulk-delete route remains refused. The new application must not be deployed before 0174 because it reads the new marker and calls the new official-reference function.
- Isolated tests: NotesView, lifecycle panel/helper, evaluation access/grade validation, bulletin snapshot/generation, official issuance/lifecycle/automatic guard: 10 files, 213/213 tests passed. `npm.cmd run lint` passed. No SQL or PostgreSQL connection was executed. The PostgreSQL race behavior remains unqualified until the user's manual transaction-based qualification.
- Staging migration status: the user reports that 0174 was manually applied, COMMIT completed, and the independent postcheck succeeded. Codex did not connect to PostgreSQL or run SQL.
- Remaining limit: the reported migration/postcheck result does not qualify application races. Route concurrency still needs a separate, authorized synthetic qualification on staging; timeouts and deadlocks are failures, not passes. Deleting a never-graded evaluation detaches existing notification rows from the evaluation while preserving their text/read/delivery history.
- No commit, push, migration execution, PostgreSQL operation, mobile edit, production change, or change to the annual A-C development worktree was performed.

## 0174 targeted review — historical evidence and function privileges (2027-01-01)

- Review of the prepared 0174 backfill confirms positive evidence is taken from current `grades`, application `audit_events` (`resource_type='grade'`, before/after evaluation ID), and `technical_audit.db_change_events` for `public.grades`. Existing rows without positive evidence remain `unknown`; absence of current grades alone is not treated as proof of never being graded.
- The reported `1860` current grade rows and `63 ever` / `152 unknown` counts do not by themselves show how many `ever` evaluations were recognized from audit-only evidence. The postcheck now rechecks both audit sources, fails if a matching positive reference is not `ever`, and reports positive and audit-only counts when those optional sources are available.
- The four 0174 functions are declared `SECURITY DEFINER` with pinned `search_path = pg_catalog, public`; trigger-table and registry accesses in their bodies are schema-qualified. PUBLIC execution on all four is revoked. Only the boolean official-bulletin-reference helper is granted to recognized Web database roles (`ecole_admin` and/or `ecoletrack_web_runtime`); trigger functions remain trigger-only. This avoids exposing the helper's cross-evaluation boolean probe to arbitrary PUBLIC callers while keeping the application's server check available.
- The final postcheck checks positive references in both available audit sources, effective PUBLIC ACLs, recognized Web-role function privileges, SECURITY DEFINER/search_path settings and the four-function inventory. The user reports staging application and independent postcheck success. Codex did not connect to PostgreSQL or execute SQL.

- Final local verification before commit preparation: 14 targeted evaluation, lifecycle UI, notes, bulletin-generation, snapshot, issuance, archive, verification, antifraud, grade-route and participation-route suites passed 250/250; npm.cmd run lint and git diff --check passed. These are isolated tests, not PostgreSQL race qualification.

## Staging follow-up — evaluation transfer lock target (2027-01-01)

- Fixed the transfer scope query: its `LEFT JOIN subjects` remains for optional display metadata, while Drizzle now emits `FOR UPDATE OF evaluations, classes`. This retains row locks on the evaluation and class scope without trying to lock the nullable subject side.
- Review of the reset, evaluation delete, ordinary grade write, participation write, and bulletin generation queries found no other row-lock clause applied to a query with an outer join. Existing advisory lock namespace and sorted source/destination acquisition order are unchanged.
- Added a no-connection SQL-generation assertion against Drizzle's mock database. Targeted evaluation, route, NotesView, bulletin and antifraud suites pass 250/250 across 14 files; lint and `git diff --check` pass. PostgreSQL itself was not contacted; an optional manual transaction/ROLLBACK check remains available for staging.
- The user manually qualified the generated lock query on staging inside a transaction and confirmed ROLLBACK. All 60 notes remain in source evaluation 226 and destination evaluation 225 remains empty. Codex did not connect to or modify PostgreSQL.
- No migration changes or database operations by Codex were performed for this correction.

## Staging evaluation-grade permissions (2027-01-01)

- Repository review found no historical `REVOKE` or explicit ACL policy forbidding updates to `grades.evaluation_id` or `grades.updated_at`. The 0158 `grades` column list is the technical audit capture configuration, and it includes both fields; it does not define application privileges. 0174's `AFTER UPDATE OF evaluation_id` trigger and grade-history marker are consistent with a controlled transfer.
- The user reports manually executing on staging, as the authorized database administrator:
  `GRANT UPDATE (evaluation_id, updated_at) ON TABLE public.grades TO ecoletrack_web_runtime;`
  The transaction committed successfully and the two effective column privileges were verified as granted. No table-wide `UPDATE`, `GRANT ALL`, mobile-role change, or Codex database operation was performed.
- The user canceled the 0175 migration preparation. Its migration, precheck, and postcheck files have been removed from the worktree. The existing local commit `0475826ebc9a7462cfdcfd8a3c3ebbe74b44be33` already contains those files; that commit was not rewritten. The worktree therefore records their deletion as uncommitted changes. No push was performed.
- Reproduce this permission correction manually in production and local only after checking the actual Web database role in each environment; do not assume the staging role name applies there.

## Staging qualification — evaluation lifecycle completion (2027-01-01)

- The user reports the staging recipe succeeded for grade transfer, grade reset, and deletion of an evaluation proven never graded.
- The user manually granted the two required grade-column UPDATE privileges on staging, committed the transaction, and verified the effective privileges. No 0174/0175 migration was applied or rerun for this permission change by Codex.
- Final isolated verification: 13 relevant evaluation, grade-route, participation, notes and bulletin/antifraud suites passed, 394/394 tests; `npm.cmd run lint` and `git diff --check` passed. The separate `bulletinSecurity.integration.test.ts` suite requires `SQL_HOST` and was not run with a real database connection.
