# Memento Mori — mise en ligne sur Render

Ce dossier contient tout ce qu'il faut pour que ton jeu soit accessible à tout le monde via un lien.

| Fichier | À quoi il sert |
|---|---|
| `index.html` | Le jeu lui-même (c'est la même version que dans claude.ai) |
| `server.js` | Le petit serveur : il fait le lien entre les joueurs en temps réel |
| `package.json`, `package-lock.json` | La liste de ce que le serveur utilise (Render s'en sert tout seul) |
| `render.yaml` | Réglages optionnels pour Render |

Tu n'as rien à installer sur ton ordinateur.

## Étape 1 — Mettre les fichiers sur GitHub

1. Va sur https://github.com et crée un compte si tu n'en as pas (gratuit).
2. Clique sur **+** (en haut à droite) puis **New repository**.
3. Nom : `memento-mori`. Laisse **Public** ou choisis **Private** (les deux fonctionnent). Clique **Create repository**.
4. Sur la page du dépôt vide, clique sur **uploading an existing file**.
5. Glisse-dépose les **5 fichiers de ce dossier** (pas le dossier lui-même, ses fichiers) : `index.html`, `server.js`, `package.json`, `package-lock.json`, `render.yaml`. Tu peux aussi ajouter ce `README.md`.
6. Clique **Commit changes** (bouton vert, en bas).

## Étape 2 — Créer le service sur Render

1. Va sur https://render.com et connecte-toi avec **Sign in with GitHub** (le plus simple).
2. Clique sur **+ New** (en haut à droite) puis **Web Service**.
3. Choisis ton dépôt `memento-mori` et clique **Connect** (si Render ne le voit pas, autorise-le à accéder à GitHub quand il te le propose).
4. Remplis le formulaire :
   - **Language** : `Node`
   - **Branch** : `main`
   - **Build Command** : `npm install`
   - **Start Command** : `npm start`
   - **Instance Type / Compute** : **Free**
5. Clique **Deploy**. Attends quelques minutes : quand le statut passe à **Live**, c'est en ligne.
6. L'adresse de ton jeu est affichée en haut de la page du service (elle finit par `.onrender.com`).

## Étape 3 — Tester

1. Ouvre l'adresse dans un onglet : clique sur **Jouer en ligne**, entre un pseudo, crée une partie.
2. Ouvre l'adresse dans **un second onglet** (ou sur ton téléphone) et rejoins avec le code à 4 caractères.
3. Chaque onglet est un joueur différent, tu peux donc te tester seul.
4. Envoie l'adresse à un ami pour le vrai test.

## Mettre à jour le jeu plus tard

Quand je te donne un nouveau `index.html` : sur GitHub, ouvre `index.html`, clique sur l'icône crayon (Edit) ou remplace le fichier par **Add file → Upload files**, puis **Commit changes**. Render redéploie tout seul en 1 à 2 minutes.

## À savoir

- **Mise en veille (offre gratuite)** : après 15 minutes sans activité, le service s'endort. Le premier visiteur suivant attend environ une minute que le jeu se réveille. Pendant une partie, le jeu envoie un signal régulier pour rester éveillé.
- **Les parties sont gardées en mémoire** : si le service redémarre (mise à jour, mise en veille, panne), les parties en cours sont perdues. Les salles inactives depuis 4 heures sont effacées.
- **Recharger la page en pleine partie** fait quitter la partie à ce joueur.
- **Triche** : le serveur vérifie que seul le joueur dont c'est le tour peut modifier la partie, que personne ne peut s'ajouter ou changer de camp, et que l'hôte ne peut passer un tour qu'une fois le temps écoulé. Il ne vérifie pas encore les règles des sorts : un joueur techniquement doué pourrait truquer le résultat de son propre tour. La protection complète demande de déplacer les règles dans le serveur (étape suivante).
- **Durée d'un tour** : le serveur suppose 2 minutes (comme dans le jeu). Si tu changes la durée dans le jeu, ajoute sur Render une variable d'environnement `TURN_MS` (en millisecondes, par exemple `60000`).
- **Pas de comptes** : chacun joue avec un pseudo, sans inscription.
