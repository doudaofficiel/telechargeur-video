# Codes publicitaires

Chaque fichier `.html` de ce dossier correspond à un emplacement du site.
Collez le code donné par Adsterra (bouton « GET CODE ») dans le bon fichier.

| Fichier | Emplacement | Format Adsterra |
|---|---|---|
| `haut.html` | Sous la case du lien | Bannière 300x250 |
| `preparation.html` | Sous la barre de progression, pendant la préparation | Bannière 300x250 |
| `hd.html` | Fenêtre « Vidéo HD – Pub 5 s » | Bannière 300x250 |
| `bandeau-mobile.html` | Bandeau entre les sections, sur téléphone | Bannière 320x50 |
| `bandeau-pc.html` | Le même bandeau, sur ordinateur | Bannière 728x90 |
| `native.html` | Grande bannière après la zone de téléchargement | Bannière native |
| `avant-faq.html` | Avant les questions fréquentes | Bannière 300x250 |
| `bas-de-page.html` | Juste avant le bas de page | Bannière native |
| `ads.txt` | Fichier `/ads.txt` (seulement si la régie le demande) | — |

- **Fichier vide = emplacement éteint** : rien n'apparaît sur le site.
- Le système « Vidéo HD – Pub 5 s » s'allume tout seul quand `hd.html` contient un code.
  La durée se règle sur Render avec la variable `HD_AD_SECONDS` (5 par défaut).
- Les pubs s'affichent pour tous les visiteurs ; un bandeau d'information (OK / En savoir plus) apparaît à la première visite.

Le dossier `non-utilises/` garde les codes des formats qui ne sont pas affichés (468x60, 160x300, 160x600).
