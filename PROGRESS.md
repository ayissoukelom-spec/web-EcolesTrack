# EcoleTrack Web — Suivi de reprise

Dernière consolidation documentaire : 2026-12-28. Ce fichier consigne les éléments disponibles localement; il ne certifie pas l’état des services Render ni celui des bases distantes.

## Références Git vérifiées

- Branche courante : `development`, HEAD `4798a3f136c3a5962aef68b2a4c776dfde9581fb`.
- `origin/staging` après fetch ciblé : même commit que HEAD. `development` est alignée (0 en avance, 0 en retard).
- Branche locale `staging` : `cabe6dcbce8810523648f2693993a7f066fa2e01`, 21 commits derrière `origin/staging`, aucun en avance.
- Branche distante de production `origin/main-corrigee-render` après fetch ciblé : même commit que `origin/staging` et HEAD.
- Branche locale `main-corrigee-render` : `c3d47f3838d9c6ded940e7c25d74ffdefdb44853`, 1 commit en avance et 20 en retard par rapport à `origin/main-corrigee-render`.
- Aucun changement de branche n’a été effectué. L’état de l’index est vide. Aucun changement suivi non indexé n’a été relevé.
- `Logonew.png` est non suivi; il a été préservé, non indexé et non supprimé.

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
- Aucune base n’a été consultée; les migrations appliquées, backfills et privilèges SQL de staging/production sont **non vérifiés**.
- Aucune migration n’a été préparée ou exécutée pendant cette consolidation.
- Toute migration future doit être autorisée, examinée, puis exécutée manuellement par l’utilisateur.

## Qualifications

- Aucun test ni qualification n’a été exécuté pendant cette consolidation.
- Les suites de tests présentes dans le dépôt n’ont pas été relancées; leurs résultats actuels sont **non vérifiés**.
- État de qualification Render/staging et production : **non vérifié**.

## Commits et déploiements

- Aucun commit, push ou déploiement n’a été effectué pendant cette consolidation.
- Les références distantes ont été actualisées par fetch ciblé de `staging` et `main-corrigee-render`.
- Le fetch confirme les références Git distantes, pas le code effectivement servi par Render.

## Réserves de sécurité

- `drizzle.config.json` suivi par Git contient des identifiants PostgreSQL en clair. Les valeurs ne sont pas reproduites ici et la configuration n’a pas été modifiée. Vérifier la gestion de ces identifiants selon le processus autorisé du propriétaire du dépôt.
- Aucune base distante ni configuration Render n’a été consultée.
- Les états de migration et de déploiement ne doivent pas être déduits de la seule présence de fichiers ou de références Git.
