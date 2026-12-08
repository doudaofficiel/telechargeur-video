"""
VidéoFacile - Site de téléchargement de vidéos à partir d'un lien.
Serveur Flask + yt-dlp (+ ffmpeg pour la fusion audio/vidéo et la conversion MP3).

Lancement :  python app.py   puis ouvrir http://localhost:5000
"""
import ipaddress
import os
import re
import shutil
import socket
import tempfile
import time
from collections import defaultdict, deque
from urllib.parse import urlparse

from flask import Flask, jsonify, render_template, request, send_file, abort
import yt_dlp

app = Flask(__name__)

# ---------------------------------------------------------------- Réglages
SITE_NAME = os.environ.get("SITE_NAME", "VidéoFacile")
CONTACT_EMAIL = os.environ.get("CONTACT_EMAIL", "contact@exemple.com")
MAX_DURATION = int(os.environ.get("MAX_DURATION", 3 * 3600))        # secondes
MAX_FILESIZE = int(os.environ.get("MAX_FILESIZE", 2 * 1024 ** 3))   # octets
RATE_LIMIT = int(os.environ.get("RATE_LIMIT", 20))                  # requêtes / minute / IP
HAS_FFMPEG = shutil.which("ffmpeg") is not None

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


@app.context_processor
def inject_globals():
    return {"site_name": SITE_NAME, "contact_email": CONTACT_EMAIL,
            "year": time.strftime("%Y")}


# ---------------------------------------------------------------- Sécurité
_hits = defaultdict(deque)


def rate_limited(ip: str) -> bool:
    now = time.time()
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
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
            raise ValueError("Ce lien n'est pas autorisé.")
    return url


def client_ip() -> str:
    return request.headers.get("X-Forwarded-For", request.remote_addr or "").split(",")[0].strip()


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
        path = os.path.join(root, name)
        if name.startswith(TMP_PREFIX) and time.time() - os.path.getmtime(path) > max_age:
            shutil.rmtree(path, ignore_errors=True)


def safe_filename(name: str) -> str:
    name = re.sub(r'[\\/:*?"<>|\r\n\t]+', " ", name).strip()
    return (name[:120] or "video")


# ---------------------------------------------------------------- Pages
@app.route("/")
def index():
    return render_template("index.html")


@app.route("/conditions-utilisation")
def conditions():
    return render_template("conditions.html")


@app.route("/confidentialite")
def confidentialite():
    return render_template("confidentialite.html")


@app.route("/mentions-legales")
def mentions():
    return render_template("mentions.html")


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
        with yt_dlp.YoutubeDL({**BASE_YDL, "skip_download": True}) as ydl:
            info = ydl.extract_info(url, download=False)
    except Exception as e:  # noqa: BLE001
        return error_response(e, url)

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


@app.get("/api/download")
def api_download():
    if rate_limited(client_ip()):
        return jsonify(error="Trop de demandes. Patientez une minute."), 429
    choice = request.args.get("type", "hd")
    if choice not in OPTIONS:
        abort(400)
    try:
        url = validate_url(request.args.get("url"))
    except ValueError as e:
        return jsonify(error=str(e)), 400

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
            info = ydl.extract_info(url, download=True)
        files = [f for f in os.listdir(tmpdir) if not f.endswith((".part", ".ytdl"))]
        if not files:
            raise RuntimeError("aucun fichier")
        path = os.path.join(tmpdir, max(files, key=lambda f: os.path.getsize(os.path.join(tmpdir, f))))
    except Exception as e:  # noqa: BLE001
        shutil.rmtree(tmpdir, ignore_errors=True)
        return error_response(e, url)

    ext = os.path.splitext(path)[1]
    suffix = {"hd": " (HD)", "sd": "", "audio": ""}[choice]
    download_name = safe_filename(info.get("title") or "video") + suffix + ext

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
