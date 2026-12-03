# Mes-Mots — notes vocales synthétisées

PWA personnelle : un gros bouton pour parler, l'IA (Gemini, gratuit) transcrit, nettoie les « euh », trouve un titre, un thème et fait un compte-rendu court ou détaillé.

## Mise en route (une seule fois, ~10 min, sur ordinateur c'est plus simple)

Dans la [console Firebase](https://console.firebase.google.com) :

1. **Projet** : crée un projet nommé « mes-mots ». Google Analytics inutile.
2. **App Web** : Paramètres du projet (roue dentée) → « Tes applications » → icône `</>` → nom « Mes-Mots » → copie le bloc `const firebaseConfig = { … }`.
3. **Authentication** → Commencer → Méthode de connexion → **Adresse e-mail/Mot de passe** → Activer.
4. **Firestore Database** → Créer une base → mode production → région `europe-west`. Onglet **Règles** → colle le contenu de `firestore.rules` → Publier.
5. **AI Logic** → Commencer → choisis **Gemini Developer API** (gratuit, sans carte bancaire).
6. Ouvre l'app, colle le bloc `firebaseConfig` à l'écran « Configuration », puis **Créer mon compte**.
7. Sur iPhone : Safari → Partager → **Sur l'écran d'accueil**. Connecte-toi une fois dans l'app installée. (Si l'ancienne icône « Idées » est déjà sur l'écran d'accueil, supprime-la et ajoute-la de nouveau pour voir le nouveau nom.)

## Bon à savoir

- Les notes (titres, synthèses, transcriptions) sont dans Firestore : elles survivent à un effacement de Safari et sont visibles depuis un ordi.
- L'audio reste uniquement sur l'iPhone (IndexedDB). Il peut être supprimé note par note, ou tout d'un coup dans Réglages.
- Chaque enregistrement est sauvegardé toutes les 5 s pendant qu'on parle : si l'app se ferme, il est proposé à la récupération.
- Garde l'écran allumé pendant l'enregistrement (l'app empêche la mise en veille automatique, mais verrouiller l'iPhone coupe le micro).
- Limite pratique : ~50 min par enregistrement (on peut ensuite « Compléter l'idée »).
- Version gratuite de Gemini : quotas quotidiens largement suffisants pour un usage perso ; Google peut utiliser les données du niveau gratuit pour améliorer ses modèles.

## Projets
Menu « 📁 » en haut de l'accueil : filtre par projet ou crée-en un. Une note enregistrée pendant qu'un projet est sélectionné y est rangée ; dans une note, le menu 📁 permet de la déplacer.

## Accès de Claude (lecture seule, gratuit)
1. Firestore → Règles : colle le contenu de `firestore.rules` → Publier.
2. App → Réglages → « Autoriser Claude à lire mes notes » → Copier la clé → colle-la dans Claude.
3. Pour couper : Réglages → « Retirer l'accès de Claude ».
