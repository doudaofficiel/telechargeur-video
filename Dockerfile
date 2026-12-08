FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
ENV PORT=8000
EXPOSE 8000
# Met à jour yt-dlp à chaque démarrage pour suivre les changements de TikTok, Facebook...
CMD pip install --no-cache-dir -q -U yt-dlp || true; exec gunicorn -w 1 --threads 16 --timeout 600 -b 0.0.0.0:$PORT app:app
