// Mamitik – page « Transcription » : lit la vidéo/l'audio choisi, extrait le son
// (16 kHz mono) et le confie au « worker » Whisper. Rien n'est envoyé au serveur.
(() => {
  const $ = (id) => document.getElementById(id);
  const show = (el) => el.classList.remove("hidden");
  const hide = (el) => el.classList.add("hidden");

  const MAX_BYTES = 200 * 1024 * 1024;   // 200 Mo
  const MAX_SECONDS = 10 * 60;           // 10 minutes
  const SAMPLE_RATE = 16000;

  const fileInput = $("tr-file"), drop = $("tr-drop"), fileName = $("tr-file-name");
  const startBtn = $("tr-start"), errorBox = $("tr-error");
  const progress = $("tr-progress"), fill = $("tr-fill"), status = $("tr-status");
  const result = $("tr-result"), textArea = $("tr-text");
  let file = null, segments = [], worker = null, busy = false, baseName = "";

  function showError(msg) { errorBox.textContent = msg; show(errorBox); }
  function setProgress(text, ratio) {
    status.textContent = text;
    if (ratio == null) { fill.classList.add("indeterminate"); fill.style.width = ""; }
    else { fill.classList.remove("indeterminate"); fill.style.width = `${Math.round(ratio * 100)}%`; }
  }
  const mb = (b) => `${(b / 1048576).toFixed(0)} Mo`;

  // Nom de fichier : Mamitik_AAAAMMJJ_HHMMSS_CODE (même format que les téléchargements)
  function mamitikName(ext) {
    const d = new Date(), p = (n) => String(n).padStart(2, "0");
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const code = Array.from(crypto.getRandomValues(new Uint8Array(4)), (n) => chars[n % chars.length]).join("");
    return `Mamitik_${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}_${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}_${code}${ext}`;
  }

  fileInput.addEventListener("change", () => {
    hide(errorBox);
    file = fileInput.files && fileInput.files[0];
    if (!file) return;
    if (file.size > MAX_BYTES) { file = null; showError(`Ce fichier est trop lourd (${mb(fileInput.files[0].size)}). Maximum : 200 Mo.`); return; }
    fileName.textContent = `📄 ${file.name} (${mb(file.size)})`;
    show(fileName);
    startBtn.disabled = false;
  });

  // Extrait le son du fichier, le convertit en 16 kHz mono (format attendu par Whisper)
  async function decodeAudio(f) {
    const buf = await f.arrayBuffer();
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx();
    let decoded;
    try {
      decoded = await new Promise((res, rej) => {
        const pr = ctx.decodeAudioData(buf, res, rej);
        if (pr && pr.then) pr.then(res, rej);
      });
    } finally { ctx.close && ctx.close(); }
    if (decoded.duration > MAX_SECONDS) throw new Error("TOO_LONG");
    const length = Math.ceil(decoded.duration * SAMPLE_RATE);
    const off = new OfflineAudioContext(1, length, SAMPLE_RATE);
    const src = off.createBufferSource();
    src.buffer = decoded; src.connect(off.destination); src.start();
    const rendered = await off.startRendering();
    return rendered.getChannelData(0);
  }

  function fmtSrt(t) {
    const ms = Math.round(t * 1000), p = (n, l = 2) => String(n).padStart(l, "0");
    return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
  }
  const toText = () => segments.map((s) => s.text).join(" ").replace(/\s+/g, " ").trim();
  const toSrt = () => segments.map((s, i) => `${i + 1}\n${fmtSrt(s.start)} --> ${fmtSrt(s.end)}\n${s.text}\n`).join("\n");

  function saveText(content, ext, mime) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([content], { type: `${mime};charset=utf-8` }));
    a.download = mamitikName(ext);
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  startBtn.addEventListener("click", async () => {
    if (!file || busy) return;
    busy = true; startBtn.disabled = true; fileInput.disabled = true;
    hide(errorBox); hide(result); show(progress);
    segments = []; textArea.value = "";
    baseName = file.name;
    try {
      setProgress("Extraction du son de la vidéo…", null);
      let audio;
      try { audio = await decodeAudio(file); }
      catch (err) {
        if (err.message === "TOO_LONG") throw new Error("Cette vidéo dure plus de 10 minutes. Coupez-la en plusieurs parties, puis réessayez.");
        throw new Error("Impossible de lire le son de ce fichier. Essayez un autre format (MP4, MP3, M4A, WAV) ou un autre navigateur (Chrome).");
      }

      if (!worker) worker = new Worker("/static/transcribe-worker.js", { type: "module" });
      setProgress("Chargement de l'outil de transcription… (la première fois seulement)", null);
      await new Promise((resolve, reject) => {
        worker.onerror = () => reject(new Error("L'outil de transcription n'a pas pu démarrer. Vérifiez votre connexion Internet, ou essayez avec Chrome."));
        worker.onmessage = (e) => {
          const m = e.data;
          if (m.type === "download") {
            setProgress(`Téléchargement de l'outil de transcription : ${mb(m.loaded)} / ${mb(m.total)} (la première fois seulement)`, m.loaded / m.total);
          } else if (m.type === "ready") {
            setProgress("Transcription en cours… (gardez cette page ouverte)", 0);
          } else if (m.type === "segments") {
            segments.push(...m.segments);
            textArea.value = toText();
            show(result);
            setProgress(`Transcription en cours… ${m.done} / ${m.count} (gardez cette page ouverte)`, m.done / m.count);
          } else if (m.type === "finished") {
            resolve();
          } else if (m.type === "error") {
            reject(new Error("La transcription a échoué. Rechargez la page et réessayez, de préférence avec Chrome."));
            console.error(m.message);
          }
        };
        const lang = $("tr-lang").value;
        worker.postMessage({ audio, model: $("tr-model").value, language: lang || null }, [audio.buffer]);
      });
      if (!segments.length) throw new Error("Aucune parole n'a été détectée dans ce fichier.");
      setProgress("✅ Transcription terminée !", 1);
      show(result);
      result.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (err) {
      hide(progress);
      showError(err.message);
      if (worker) { worker.terminate(); worker = null; }
    } finally {
      busy = false; startBtn.disabled = !file; fileInput.disabled = false;
    }
  });

  $("tr-copy").addEventListener("click", async () => {
    const btn = $("tr-copy");
    try { await navigator.clipboard.writeText(textArea.value); }
    catch { textArea.select(); document.execCommand("copy"); }
    btn.textContent = "✅ Copié";
    setTimeout(() => { btn.textContent = "📋 Copier"; }, 2000);
  });
  $("tr-txt").addEventListener("click", () => saveText(textArea.value, ".txt", "text/plain"));
  $("tr-srt").addEventListener("click", () => saveText(toSrt(), ".srt", "application/x-subrip"));
})();
