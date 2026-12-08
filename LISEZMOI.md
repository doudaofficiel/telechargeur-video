# VidéoFacile – Site de téléchargement de vidéos

L'utilisateur colle le lien d'une vidéo, clique sur **Télécharger**, puis choisit l'un des trois formats :
- 🎬 **Vidéo haute qualité** (jusqu'à 1080p, MP4)
- 📱 **Vidéo simple** (480p, MP4 léger)
- 🎵 **Audio seul** (MP3 192 kbps)

Un petit bouton **« Télécharger une autre vidéo »** remet la page à zéro.
Le site contient aussi : « Comment ça marche », les formats, une FAQ, les conditions d'utilisation, la politique de confidentialité (RGPD) et les mentions légales.

## Contenu du dossier

```
app.py                      → serveur (Flask + yt-dlp)
templates/base.html         → en-tête et pied de page communs
templates/index.html        → page d'accueil + outil de téléchargement
templates/conditions.html   → conditions d'utilisation
templates/confidentialite.html → politique de confidentialité
templates/mentions.html     → mentions légales (à compléter)
static/style.css            → design
static/app.js               → fonctionnement de la page
requirements.txt / Dockerfile
```

## Lancer le site sur votre ordinateur

1. Installez **Python 3.10+** et **ffmpeg** (nécessaire pour la HD et le MP3)
   - Windows : `winget install ffmpeg` · Mac : `brew install ffmpeg` · Linux : `sudo apt install ffmpeg`
2. Dans le dossier du projet :
   ```bash
   pip install -r requirements.txt
   python app.py
   ```
3. Ouvrez **http://localhost:5000**

## Mettre le site en ligne

Il faut un hébergeur qui fait tourner Python (un hébergement « HTML seulement » ne suffit pas) :
Render, Railway, Fly.io, ou un serveur VPS. Le `Dockerfile` fourni installe tout, ffmpeg compris.

```bash
docker build -t videofacile .
docker run -p 8000:8000 -e SITE_NAME="VidéoFacile" -e CONTACT_EMAIL="vous@exemple.com" videofacile
```

## Réglages (variables d'environnement)

| Variable | Rôle | Par défaut |
|---|---|---|
| `SITE_NAME` | Nom affiché du site | VidéoFacile |
| `CONTACT_EMAIL` | E-mail affiché sur le site | contact@exemple.com |
| `MAX_DURATION` | Durée max d'une vidéo (secondes) | 10800 (3 h) |
| `MAX_FILESIZE` | Taille max d'un fichier (octets) | 2 Go |
| `RATE_LIMIT` | Demandes max par minute et par IP | 20 |

## Avant la mise en ligne

- Complétez `templates/mentions.html` (votre nom, adresse, hébergeur).
- Mettez yt-dlp à jour régulièrement (`pip install -U yt-dlp`) : les sites vidéo changent souvent.
- Certains sites (YouTube notamment) interdisent le téléchargement dans leurs conditions et bloquent
  souvent les serveurs d'hébergement. Les conditions d'utilisation du site rappellent que l'utilisateur
  ne doit télécharger que des contenus dont il a les droits.

## Sécurité déjà intégrée

- Seuls les liens `http(s)` vers des adresses publiques sont acceptés (pas d'accès au réseau interne du serveur).
- Limite du nombre de demandes par IP, de la durée et de la taille des vidéos.
- Les fichiers sont supprimés du serveur dès leur envoi.
- Les listes de lecture sont refusées : une vidéo à la fois.
