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
- `drizzle.config.json` contient un risque d’identifiants PostgreSQL en clair suivi dans Git. Ne jamais afficher, copier ou réutiliser ces valeurs; signaler le risque sans modifier la configuration sans autorisation.
