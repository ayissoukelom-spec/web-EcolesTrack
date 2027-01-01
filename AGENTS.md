# EcoleTrack Web — Instructions de travail

## Périmètre et références

- Dépôt : `D:\Projet AYISSOU\web ecoles`.
- Le chantier concerne exclusivement EcoleTrack Web multifonction (architecture B).
- Référence distante de développement : `origin/staging`.
- Référence distante de production : `origin/main-corrigee-render` (Render).
- Exclure entièrement l’APK et l’API mobile des corrections Web, sauf autorisation explicite.
- Le checkout local peut porter un autre nom. Vérifier l’état Git sans changer de branche automatiquement.

## Règles permanentes

- Préserver les fonctionnalités déjà validées, l’isolation entre établissements et l’isolation entre années scolaires.
- Appliquer les permissions côté serveur; une restriction d’interface seule ne constitue pas un contrôle d’accès.
- Ne pas reconstruire un module ni modifier l’architecture sans autorisation et justification.
- Ne jamais appliquer automatiquement une migration PostgreSQL. L’utilisateur exécute manuellement toute migration après validation.
- Isoler les tests de toute connexion PostgreSQL réelle, sauf autorisation explicite de l’utilisateur.
- Pour un changement personnel de mot de passe, dériver le compte cible exclusivement de la session serveur, exiger le mot de passe actuel et ne persister aucun mot de passe en clair.
- Ne jamais conserver les mots de passe dans le stockage navigateur; après un changement réussi, invalider les anciennes sessions selon le mécanisme serveur existant.
- Ne préparer des scripts SQL qu’après autorisation explicite. Ne jamais accéder aux bases distantes sans autorisation.
- Ne modifier directement ni la production ni sa configuration. Aucun commit, push ou déploiement sans autorisation explicite.
- Préserver les fichiers locaux non suivis; ne pas indexer ni supprimer `Logonew.png` sans instruction.
- Signaler les incohérences et distinguer les faits vérifiés des hypothèses; ne pas inventer de validations historiques.

## Règles métier confirmées

### Enseignants

- Un enseignant accède uniquement aux couples exacts classe + matière qui lui sont attribués dans son établissement.
- Une affectation Anglais/5ème et Français/4ème n’autorise ni Anglais/4ème ni Français/5ème.
- Préserver cette règle dans les interfaces, les routes API et les contrôles côté serveur.

### Établissements et années scolaires

- Préserver les informations des années précédentes et permettre la consultation des années disponibles selon les droits de l’utilisateur.
- Ne pas recréer inutilement les classes à chaque année.
- La création d’une nouvelle classe dans un établissement relève du Super Admin.
- Ne pas ouvrir le chantier de passage automatique des élèves en classe supérieure sans autorisation.

### Bulletins officiels

- La première génération officielle n’affiche ni `ORIGINAL` ni `DUPLICATA`; préserver les règles existantes pour les générations suivantes.
- L’établissement télécharge et imprime le PDF; il ajoute les signatures et cachets physiques.
- Chaque QR code est vérifié côté serveur contre une référence officielle réellement enregistrée. Une référence inexistante ne doit jamais être validée.
- Distinguer les états valide, remplacé, révoqué, non reconnu et service temporairement indisponible.

### Évaluations et périodes scolaires

- Une évaluation est rattachée au trimestre ou semestre dont les bornes calendaires contiennent sa date, selon le calendrier de son établissement et de son année scolaire.
- Un `termId` explicitement fourni doit correspondre à la date de l’évaluation; le serveur refuse une incohérence au lieu de corriger silencieusement le trimestre.
- La date de saisie ou de publication des notes ne modifie jamais le rattachement de l’évaluation.
- Préserver les chemins qui vérifient seulement la disponibilité d’une période sans date d’évaluation.

### Localisation et présence

- Priorité à l’emplacement configuré par le School Admin.
- Exiger trois mesures GPS fraîches (âge maximal : 10 secondes) avec un écart maximal de cohérence de 100 mètres.
- En cas de mesures contradictoires, proposer une nouvelle tentative courte.
- Montrer une prévisualisation sur carte avant sauvegarde et exiger une confirmation.
- Une correction manuelle est autorisée avec confirmation.
- Aucun suivi GPS permanent.

## Schéma et migrations

- Le dépôt contient des migrations Drizzle et des scripts SQL manuels/consolidés. Leur présence ne prouve pas qu’ils ont été exécutés dans un environnement.
- Vérifier le contexte et les procédures manuelles de l’utilisateur avant de préparer un changement SQL autorisé.
- Un ancien `drizzle.config.json` racine contenant des identifiants PostgreSQL littéraux a été retiré de l’arbre de travail après confirmation que les scripts du projet utilisent `src/db/drizzle.config.ts`. Son contenu antérieur reste dans l’historique Git jusqu’à un commit autorisé; ne jamais l’afficher ni le réutiliser. S’il a pu être valide, le traiter comme exposé et organiser sa rotation avec le propriétaire DB autorisé. Ne pas réécrire l’historique Git sans autorisation.

## Evaluation grade lifecycle (0174)

- The user reports that migration 0174 was manually applied on staging and its independent postcheck succeeded. Codex must not reapply it or connect to PostgreSQL.
- Evaluation grade history is monotone: current grades or positive application/technical audit references prove `ever`; an empty legacy evaluation without positive proof remains `unknown`, never `never`.
- The 0174 functions use SECURITY DEFINER with a pinned `pg_catalog, public` search_path and schema-qualified application relations. PUBLIC must not execute any of the four functions. Only recognized server database roles may execute the boolean official-bulletin-reference helper; trigger routines remain trigger-only.
- Preserve evaluation-grade advisory locking and official bulletin guards. No test or maintenance path may remove audit evidence, alter signed snapshots, or reset a history marker.

## Evaluation transfer row-lock rule

- When an evaluation query has an outer join, use an explicit Drizzle lock target list that excludes the nullable side. The notes transfer locks `evaluations` and `classes` with `FOR UPDATE OF`; do not lock optional `subjects` rows. Preserve sorted advisory locks before row locks.