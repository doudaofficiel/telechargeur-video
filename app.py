"""
VidéoFacile - Site de téléchargement de vidéos à partir d'un lien.
Serveur Flask + yt-dlp (+ ffmpeg pour la fusion audio/vidéo et la conversion MP3).

Lancement :  python app.py   puis ouvrir http://localhost:5000
"""
import ipaddress
import os
import re
import secrets
import shutil
import socket
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict, deque
from urllib.parse import urlparse

from flask import Flask, jsonify, render_template, request, send_file, abort, send_from_directory, redirect, g
import yt_dlp

from i18n import LANGS, DEFAULT_LANG, T as TEXTS, translate_error

app = Flask(__name__)

# ---------------------------------------------------------------- Réglages
SITE_NAME = os.environ.get("SITE_NAME", "VidéoFacile")
CONTACT_EMAIL = os.environ.get("CONTACT_EMAIL", "contact@exemple.com")
# Adresse officielle du site (ex. https://mamitik.com). Si elle est définie,
# les visiteurs de l'ancienne adresse ...onrender.com y sont redirigés.
SITE_URL = os.environ.get("SITE_URL", "").strip().rstrip("/")
# Identifiant Google AdSense (ca-pub-…). Vide = code AdSense désactivé.
ADSENSE_CLIENT = os.environ.get("ADSENSE_CLIENT", "ca-pub-3348233107613588").strip()
MAX_DURATION = int(os.environ.get("MAX_DURATION", 3600))            # 1 heure maximum
MAX_FILESIZE = int(os.environ.get("MAX_FILESIZE", 500 * 1024 ** 2)) # 500 Mo maximum
RATE_LIMIT = int(os.environ.get("RATE_LIMIT", 20))                  # requêtes / minute / IP
# 1) File d'attente : nombre de préparations en même temps (à augmenter avec un serveur plus puissant)
MAX_DOWNLOADS = int(os.environ.get("MAX_DOWNLOADS", 2))
MAX_ANALYSES = int(os.environ.get("MAX_ANALYSES", 4))
QUEUE_WAIT = int(os.environ.get("QUEUE_WAIT", 90))                  # secondes d'attente max
HAS_FFMPEG = shutil.which("ffmpeg") is not None
HD_AD_SECONDS = int(os.environ.get("HD_AD_SECONDS", 5))            # durée de la pub avant la HD

# ---------------------------------------------------------------- Publicités
# Chaque emplacement correspond à un fichier du dossier « pubs/ ».
# Fichier vide = emplacement désactivé (rien ne s'affiche sur le site).
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ADS_DIR = os.environ.get("ADS_DIR", os.path.join(BASE_DIR, "pubs"))
AD_SLOTS = {
    "haut": "Sous la case du lien (300x250)",
    "preparation": "Pendant la préparation du fichier (300x250)",
    "hd": "Fenêtre « Vidéo HD » (300x250)",
    "bandeau-mobile": "Bandeau téléphone (320x50)",
    "bandeau-pc": "Bandeau ordinateur (728x90)",
    "native": "Bannière native après la zone de téléchargement",
    "avant-faq": "Avant les questions fréquentes (300x250)",
    "bas-de-page": "Bannière native juste avant le bas de page",
}


def _read(path: str) -> str:
    try:
        with open(path, encoding="utf-8") as fh:
            return fh.read().strip()
    except OSError:
        return ""


ADS = {slot: _read(os.path.join(ADS_DIR, slot + ".html")) for slot in AD_SLOTS}
ADS = {slot: code for slot, code in ADS.items() if code}
# Interrupteur : ADS_ENABLED=0 sur Render coupe toutes les pubs Adsterra
# (les codes restent dans « pubs/ »). Supprimer la variable ou mettre 1 pour les rallumer.
ADS_ENABLED = os.environ.get("ADS_ENABLED", "1").strip().lower() not in ("0", "false", "non", "off")
if not ADS_ENABLED:
    ADS = {}
ADS_TXT = _read(os.path.join(ADS_DIR, "ads.txt"))

# Les trois options de téléchargement proposées à l'utilisateur
OPTIONS = {
    "hd": {
        "label": "Vidéo haute qualité",
        "format": "bestvideo[height<=1080]+bestaudio/best[height<=1080]/best"
        if HAS_FFMPEG else "best[height<=1080]/best",
        "ext": "mp4",
    },
    "sd": {
        "label": "Vidéo simple",
        "format": "best[height<=480][ext=mp4]/best[height<=480]/worst[ext=mp4]/worst",
        "ext": "mp4",
    },
    "audio": {
        "label": "Audio seul",
        "format": "bestaudio/best",
        "ext": "mp3" if HAS_FFMPEG else "m4a",
    },
}


def canonical_base() -> str:
    """Adresse officielle du site, sans « / » final."""
    return SITE_URL or request.host_url.rstrip("/")


@app.before_request
def redirect_old_address():
    """Redirige définitivement (301) l'ancienne adresse ...onrender.com vers SITE_URL.
    Seulement pour les pages (GET/HEAD) : les téléchargements en cours ne sont pas coupés."""
    if not SITE_URL or request.method not in ("GET", "HEAD"):
        return None
    host = (request.host or "").split(":")[0].lower()
    if host.endswith(".onrender.com"):
        return redirect(SITE_URL + request.full_path.rstrip("?"), code=301)
    return None


def _fill_site(obj):
    """Remplace {site} par le nom du site dans tous les textes traduits."""
    if isinstance(obj, str):
        return obj.replace("{site}", SITE_NAME)
    if isinstance(obj, list):
        return [_fill_site(x) for x in obj]
    if isinstance(obj, dict):
        return {k: _fill_site(v) for k, v in obj.items()}
    return obj


TEXTS = _fill_site(TEXTS)


@app.context_processor
def inject_globals():
    lang = getattr(g, "lang", DEFAULT_LANG)
    return {"site_name": SITE_NAME, "contact_email": CONTACT_EMAIL,
            "lang": lang, "t": TEXTS[lang], "langs": LANGS,
            "canonical_base": canonical_base(),
            "adsense_client": ADSENSE_CLIENT,
            "year": time.strftime("%Y"), "ads": sorted(ADS),
            "hd_ad_seconds": HD_AD_SECONDS}


# ---------------------------------------------------------------- Sécurité
_hits = defaultdict(deque)
_hits_lock = threading.Lock()
_download_slots = threading.BoundedSemaphore(MAX_DOWNLOADS)
_analysis_slots = threading.BoundedSemaphore(MAX_ANALYSES)
BUSY_MESSAGE = "Le serveur est très demandé en ce moment. Réessayez dans quelques secondes."


def rate_limited(ip: str) -> bool:
    now = time.time()
    with _hits_lock:
        if len(_hits) > 10000:  # évite que la mémoire grossisse sans fin
            for key in [k for k, v in _hits.items() if not v or now - v[-1] > 60]:
                del _hits[key]
        q = _hits[ip]
        while q and now - q[0] > 60:
            q.popleft()
        if len(q) >= RATE_LIMIT:
            return True
        q.append(now)
        return False


def validate_url(url: str) -> str:
    """Accepte uniquement des liens http(s) publics (évite l'accès au réseau interne)."""
    url = (url or "").strip()
    if len(url) > 2048:
        raise ValueError("Le lien est trop long.")
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("Veuillez coller un lien valide commençant par http:// ou https://")
    try:
        infos = socket.getaddrinfo(parsed.hostname, None)
    except socket.gaierror:
        raise ValueError("Ce site est introuvable. Vérifiez le lien.")
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if not ip.is_global or ip.is_multicast:
            raise ValueError("Ce lien n'est pas autorisé.")
    return url


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def resolve_redirects(url: str, max_hops: int = 5) -> str:
    """Suit les redirections une par une en vérifiant chaque étape (protection du réseau interne)."""
    opener = urllib.request.build_opener(_NoRedirect)
    for _ in range(max_hops):
        req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": "Mozilla/5.0"})
        try:
            with opener.open(req, timeout=8):
                return url
        except urllib.error.HTTPError as e:
            location = e.headers.get("Location") if 300 <= e.code < 400 else None
            if not location:
                return url
            url = validate_url(urllib.parse.urljoin(url, location))
        except (urllib.error.URLError, OSError, ValueError):
            return url
    raise ValueError("Ce lien fait trop de redirections.")


def check_media_urls(info: dict) -> None:
    """Vérifie que les fichiers vidéo à récupérer sont bien sur des serveurs publics."""
    formats = info.get("requested_formats") or [info]
    for f in formats:
        media_url = f.get("url")
        if media_url and urlparse(media_url).scheme in ("http", "https"):
            validate_url(media_url)


def client_ip() -> str:
    """Adresse IP réelle du visiteur. Render passe par Cloudflare, qui fournit ces en-têtes
    (impossibles à falsifier par le visiteur). X-Forwarded-For seul, lui, peut être truqué."""
    for header in ("True-Client-IP", "CF-Connecting-IP"):
        value = request.headers.get(header, "").strip()
        if value:
            return value
    forwarded = [p.strip() for p in request.headers.get("X-Forwarded-For", "").split(",") if p.strip()]
    if forwarded:
        return forwarded[-1]  # la dernière adresse est ajoutée par le proxy, pas par le visiteur
    return request.remote_addr or ""


# Sites qui bloquent souvent les serveurs : message spécifique en cas d'échec
BLOCKED_PLATFORMS = {
    "youtube.com": "YouTube", "youtu.be": "YouTube",
    "instagram.com": "Instagram", "instagr.am": "Instagram",
}
SUPPORTED_TEXT = "TikTok · Facebook · X · Vimeo · Dailymotion"


def blocked_platform(url: str):
    host = (urlparse(url).hostname or "").lower()
    for domain, name in BLOCKED_PLATFORMS.items():
        if host == domain or host.endswith("." + domain):
            return name
    return None


def error_response(exc: Exception, url: str):
    """Réponse JSON d'erreur, avec un message adapté (avertissement pour YouTube/Instagram)."""
    platform = blocked_platform(url)
    if platform:
        return jsonify(
            error=f"{platform} n'est pas encore pris en charge.",
            detail=f"Sites disponibles : {SUPPORTED_TEXT}",
            level="warn",
        ), 422
    return jsonify(error=friendly_error(exc)), 422


def friendly_error(exc: Exception) -> str:
    msg = str(exc).lower()
    if "trop longue" in msg or "max_filesize" in msg or "larger than max" in msg:
        return "Cette vidéo est trop longue ou trop lourde pour être téléchargée ici (1 heure ou 500 Mo maximum)."
    if "unsupported url" in msg:
        return "Ce site n'est pas pris en charge ou le lien ne contient pas de vidéo."
    if "private" in msg or "login" in msg or "sign in" in msg:
        return "Cette vidéo est privée ou nécessite une connexion : impossible de la télécharger."
    if "unavailable" in msg or "removed" in msg or "404" in msg:
        return "Cette vidéo n'est plus disponible."
    if "geo" in msg or "country" in msg:
        return "Cette vidéo n'est pas disponible dans la région du serveur."
    return "Impossible de récupérer cette vidéo. Vérifiez le lien et réessayez."


BASE_YDL = {
    "quiet": True,
    "no_warnings": True,
    "noprogress": True,
    "noplaylist": True,
    "socket_timeout": 20,
    "restrictfilenames": False,
}


TMP_PREFIX = "vf_"


def cleanup_old_files(max_age=3600):
    """Filet de sécurité : supprime les dossiers temporaires de plus d'une heure."""
    root = tempfile.gettempdir()
    for name in os.listdir(root):
        if not name.startswith(TMP_PREFIX):
            continue
        path = os.path.join(root, name)
        try:
            if time.time() - os.path.getmtime(path) > max_age:
                shutil.rmtree(path, ignore_errors=True)
        except OSError:  # dossier déjà supprimé par un autre téléchargement
            pass


_CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"   # sans 0/O ni 1/I, pour éviter les confusions


def mamitik_filename(ext: str) -> str:
    """Nom de fichier propre et unique : Mamitik_AAAAMMJJ_HHMMSS_CODE.ext
    (date et heure UTC = heure de Ouagadougou, + 4 caractères au hasard)."""
    code = "".join(secrets.choice(_CODE_CHARS) for _ in range(4))
    brand = re.sub(r"[^A-Za-z0-9-]", "", SITE_NAME) or "Mamitik"
    return f"{brand}_{time.strftime('%Y%m%d_%H%M%S', time.gmtime())}_{code}{ext}"


def safe_filename(name: str) -> str:
    name = re.sub(r'[\\/:*?"<>|\r\n\t]+', " ", name).strip()
    return (name[:120] or "video")


@app.after_request
def security_headers(response):
    h = response.headers
    h.setdefault("X-Content-Type-Options", "nosniff")
    h.setdefault("X-Frame-Options", "DENY")
    h.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    h.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()")
    h.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
    # Volontairement souple sur les scripts, pour que les publicités puissent fonctionner.
    h.setdefault("Content-Security-Policy",
                 "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'")
    return response


@app.after_request
def translate_api_errors(response):
    """Traduit les messages d'erreur de l'API dans la langue de la page (en-tête X-Lang)."""
    lang = request.headers.get("X-Lang", DEFAULT_LANG)
    if (lang != DEFAULT_LANG and lang in LANGS and request.path.startswith("/api/")
            and response.status_code >= 400 and response.is_json and not response.direct_passthrough):
        data = response.get_json(silent=True)
        if isinstance(data, dict):
            for key in ("error", "detail"):
                if isinstance(data.get(key), str):
                    data[key] = translate_error(data[key], lang)
            response.set_data(app.json.dumps(data))
    return response


# ---------------------------------------------------------------- Pages
@app.route("/")
def index():
    g.lang = DEFAULT_LANG
    return render_template("index.html")


@app.route("/<lang>/")
def index_lang(lang):
    """Page d'accueil traduite : /en/, /es/, /pt/."""
    if lang not in LANGS or lang == DEFAULT_LANG:
        abort(404)
    g.lang = lang
    return render_template("index.html")


@app.route("/conditions-utilisation")
def conditions():
    return render_template("conditions.html")


@app.route("/confidentialite")
def confidentialite():
    return render_template("confidentialite.html")


@app.route("/a-propos")
def a_propos():
    return render_template("a_propos.html")


@app.route("/contact")
def contact():
    return render_template("contact.html")


@app.route("/mentions-legales")
def mentions():
    return render_template("mentions.html")


@app.route("/miniature")
def outil_miniature():
    return render_template("miniature.html")


@app.route("/capture-image")
def outil_capture():
    return render_template("capture.html")


@app.route("/transcription")
def outil_transcription():
    return render_template("transcription.html")


# ---------------------------------------------------------------- Application installable
@app.route("/manifest.webmanifest")
def manifest():
    data = {
        "name": SITE_NAME,
        "short_name": SITE_NAME,
        "description": "Téléchargez vos vidéos en HD, en qualité normale ou en MP3.",
        "lang": "fr",
        "start_url": "/?source=app",
        "scope": "/",
        "display": "standalone",
        "background_color": "#0f1222",
        "theme_color": "#0f1222",
        "icons": [
            {"src": "/static/icons/icon-192.png", "sizes": "192x192", "type": "image/png"},
            {"src": "/static/icons/icon-512.png", "sizes": "512x512", "type": "image/png"},
            {"src": "/static/icons/icon-maskable-512.png", "sizes": "512x512",
             "type": "image/png", "purpose": "maskable"},
        ],
    }
    response = jsonify(data)
    response.mimetype = "application/manifest+json"
    return response


@app.route("/sw.js")
def service_worker():
    response = send_from_directory(os.path.join(BASE_DIR, "static"), "sw.js",
                                   mimetype="text/javascript", max_age=0)
    response.headers["Cache-Control"] = "no-cache"
    return response


# ---------------------------------------------------------------- Publicités
@app.route("/pub/<slot>")
def pub(slot):
    """Page minuscule contenant le code d'une pub, affichée dans un cadre
    (iframe) seulement quand l'emplacement est visible et que le visiteur a accepté."""
    code = ADS.get(slot)
    if not code:
        abort(404)
    html = ("<!DOCTYPE html><html lang=\"fr\"><head><meta charset=\"utf-8\">"
            "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
            "<meta name=\"robots\" content=\"noindex\">"
            "<style>html,body{margin:0;padding:0;background:transparent;overflow:hidden}"
            "body{display:flex;justify-content:center;color:#eef0fb;"
            "font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}"
            "body>div{width:100%}a{color:inherit}</style></head><body>"
            + code + "</body></html>")
    response = app.response_class(html, mimetype="text/html")
    # Seule notre propre page a le droit d'afficher ce cadre.
    response.headers["X-Frame-Options"] = "SAMEORIGIN"
    response.headers["Content-Security-Policy"] = "frame-ancestors 'self'; base-uri 'self'; object-src 'none'"
    response.headers["Cache-Control"] = "no-store"
    return response


@app.route("/robots.txt")
def robots_txt():
    base = canonical_base()
    text = ("User-agent: *\n"
            "Allow: /\n"
            "Disallow: /api/\n"
            "Disallow: /pub/\n"
            f"\nSitemap: {base}/sitemap.xml\n")
    return app.response_class(text, mimetype="text/plain")


@app.route("/sitemap.xml")
def sitemap_xml():
    base = canonical_base()
    pages = [info["path"] for info in LANGS.values()] + ["/miniature", "/capture-image", "/transcription", "/a-propos", "/contact", "/conditions-utilisation", "/confidentialite", "/mentions-legales"]
    urls = "".join(f"<url><loc>{base}{p}</loc></url>" for p in pages)
    xml = ('<?xml version="1.0" encoding="UTF-8"?>'
           '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + urls + "</urlset>")
    return app.response_class(xml, mimetype="application/xml")


@app.route("/ads.txt")
def ads_txt():
    if not ADS_TXT:
        abort(404)
    return app.response_class(ADS_TXT + "\n", mimetype="text/plain")


# ---------------------------------------------------------------- API
@app.post("/api/info")
def api_info():
    if rate_limited(client_ip()):
        return jsonify(error="Trop de demandes. Patientez une minute."), 429
    data = request.get_json(silent=True) or {}
    try:
        url = validate_url(data.get("url"))
    except ValueError as e:
        return jsonify(error=str(e)), 400

    try:
        url = resolve_redirects(url)
    except ValueError as e:
        return jsonify(error=str(e)), 400

    if not _analysis_slots.acquire(timeout=30):
        return jsonify(error=BUSY_MESSAGE, level="warn"), 503
    try:
        with yt_dlp.YoutubeDL({**BASE_YDL, "skip_download": True}) as ydl:
            info = ydl.extract_info(url, download=False)
    except Exception as e:  # noqa: BLE001
        return error_response(e, url)
    finally:
        _analysis_slots.release()

    if info.get("_type") == "playlist":
        return jsonify(error="Les listes de lecture ne sont pas prises en charge. Collez le lien d'une seule vidéo."), 422

    duration = info.get("duration") or 0
    if duration and duration > MAX_DURATION:
        return jsonify(error="Cette vidéo est trop longue pour être téléchargée ici."), 422

    heights = sorted({f.get("height") for f in info.get("formats", []) if f.get("height")})
    return jsonify(
        title=info.get("title") or "Vidéo",
        thumbnail=info.get("thumbnail"),
        duration=duration,
        uploader=info.get("uploader") or info.get("channel") or "",
        site=info.get("extractor_key") or "",
        max_height=min(heights[-1], 1080) if heights else None,
        options=[{"id": k, "label": v["label"], "ext": v["ext"]} for k, v in OPTIONS.items()],
    )


THUMB_MAX_BYTES = 8 * 1024 ** 2   # 8 Mo maximum pour une miniature
THUMB_TYPES = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif"}


@app.get("/api/miniature")
def api_miniature():
    """Récupère la miniature d'une vidéo (adresse donnée par /api/info) et l'envoie
    en fichier à enregistrer. Seules les images de serveurs publics sont acceptées."""
    if rate_limited(client_ip()):
        return jsonify(error="Trop de demandes. Patientez une minute."), 429
    try:
        src = resolve_redirects(validate_url(request.args.get("src")))
    except ValueError as e:
        return jsonify(error=str(e)), 400
    opener = urllib.request.build_opener(_NoRedirect)
    req = urllib.request.Request(src, headers={"User-Agent": "Mozilla/5.0"})
    try:
        with opener.open(req, timeout=15) as resp:
            ctype = (resp.headers.get("Content-Type") or "").split(";")[0].strip().lower()
            if ctype not in THUMB_TYPES:
                raise ValueError("type")
            data = resp.read(THUMB_MAX_BYTES + 1)
            if len(data) > THUMB_MAX_BYTES:
                raise ValueError("taille")
    except (urllib.error.URLError, OSError, ValueError):
        return jsonify(error="Impossible de récupérer cette image. Réessayez."), 422
    name = mamitik_filename("." + THUMB_TYPES[ctype])
    response = app.response_class(data, mimetype=ctype)
    response.headers["Content-Disposition"] = 'attachment; filename="%s"' % name
    response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/api/download")
def api_download():
    if rate_limited(client_ip()):
        return jsonify(error="Trop de demandes. Patientez une minute."), 429
    choice = request.args.get("type", "hd")
    if choice not in OPTIONS:
        abort(400)
    try:
        url = validate_url(request.args.get("url"))
        url = resolve_redirects(url)
    except ValueError as e:
        return jsonify(error=str(e)), 400

    # File d'attente : on attend qu'une place se libère (au maximum QUEUE_WAIT secondes)
    if not _download_slots.acquire(timeout=QUEUE_WAIT):
        return jsonify(error=BUSY_MESSAGE, level="warn"), 503
    try:
        return _prepare_download(url, choice)
    finally:
        _download_slots.release()


def _prepare_download(url: str, choice: str):
    cleanup_old_files()
    opt = OPTIONS[choice]
    tmpdir = tempfile.mkdtemp(prefix=TMP_PREFIX)
    ydl_opts = {
        **BASE_YDL,
        "format": opt["format"],
        "outtmpl": os.path.join(tmpdir, "%(title).100B.%(ext)s"),
        "max_filesize": MAX_FILESIZE,
    }
    if choice == "audio" and HAS_FFMPEG:
        ydl_opts["postprocessors"] = [{
            "key": "FFmpegExtractAudio", "preferredcodec": "mp3", "preferredquality": "192"}]
    elif choice == "hd" and HAS_FFMPEG:
        ydl_opts["merge_output_format"] = "mp4"

    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(url, download=False)
            if (info.get("duration") or 0) > MAX_DURATION:
                raise ValueError("trop longue")
            check_media_urls(info)
            info = ydl.process_ie_result(info, download=True)
        files = [f for f in os.listdir(tmpdir) if not f.endswith((".part", ".ytdl"))]
        if not files:
            raise RuntimeError("aucun fichier")
        path = os.path.join(tmpdir, max(files, key=lambda f: os.path.getsize(os.path.join(tmpdir, f))))
    except Exception as e:  # noqa: BLE001
        shutil.rmtree(tmpdir, ignore_errors=True)
        return error_response(e, url)

    ext = os.path.splitext(path)[1]
    # Nom propre (sans vues, réactions ni hashtags du titre d'origine)
    download_name = mamitik_filename(ext)

    # On ouvre le fichier puis on supprime aussitôt le dossier : le système garde
    # le fichier lisible jusqu'à la fin de l'envoi, et rien ne reste sur le disque.
    size = os.path.getsize(path)
    fh = open(path, "rb")
    shutil.rmtree(tmpdir, ignore_errors=True)
    response = send_file(fh, as_attachment=True, download_name=download_name,
                         mimetype="audio/mpeg" if ext == ".mp3" else None)
    response.headers["Content-Length"] = str(size)
    return response


if __name__ == "__main__":
    if not HAS_FFMPEG:
        print("⚠  ffmpeg introuvable : la HD sera limitée et l'audio sera en M4A au lieu de MP3.")
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", 5000)), debug=False)
