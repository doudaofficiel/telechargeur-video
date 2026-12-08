// VidéoFacile – logique de la page d'accueil
(() => {
  const $ = (id) => document.getElementById(id);
  const form = $("url-form"), input = $("url"), analyzeBtn = $("analyze-btn");
  const loader = $("loader"), loaderText = $("loader-text"), errorBox = $("error");
  const result = $("result"), progress = $("progress");
  const fill = $("progress-fill"), progressText = $("progress-text");
  const optionBtns = document.querySelectorAll(".option");
  let currentUrl = "";
  let busy = false;

  const show = (el) => el.classList.remove("hidden");
  const hide = (el) => el.classList.add("hidden");

  function showError(msg, detail, level) {
    errorBox.textContent = msg;
    if (detail) {
      const d = document.createElement("span");
      d.className = "alert-detail"; d.textContent = detail;
      errorBox.appendChild(d);
    }
    errorBox.classList.toggle("warn", level === "warn");
    show(errorBox);
  }
  function apiError(data, fallback) {
    const e = new Error((data && data.error) || fallback);
    e.detail = data && data.detail; e.level = data && data.level;
    return e;
  }

  function formatDuration(s) {
    if (!s) return "";
    s = Math.round(s);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
  }
  function formatSize(b) {
    if (!b) return "";
    const u = ["o", "Ko", "Mo", "Go"]; let i = 0;
    while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
    return `${b.toFixed(i ? 1 : 0)} ${u[i]}`;
  }

  // Bouton « Coller »
  $("paste-btn").addEventListener("click", async () => {
    try { input.value = (await navigator.clipboard.readText()).trim(); input.focus(); }
    catch { input.focus(); showError("Votre navigateur bloque l'accès au presse-papiers : collez le lien avec Ctrl+V (ou appui long → Coller)."); }
  });

  // Étape 1 : analyse du lien
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (busy) return;
    hide(errorBox); hide(result);
    const url = input.value.trim();
    if (!url) return;

    busy = true; analyzeBtn.disabled = true;
    loaderText.textContent = "Analyse de la vidéo en cours…";
    show(loader);
    try {
      const res = await fetch("/api/info", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });
      const data = await res.json();
      if (!res.ok) throw apiError(data, "Erreur inconnue.");

      currentUrl = url;
      $("thumb").src = data.thumbnail || "";
      $("thumb").style.visibility = data.thumbnail ? "visible" : "hidden";
      $("title").textContent = data.title;
      $("meta").textContent = [data.uploader, formatDuration(data.duration), data.site].filter(Boolean).join(" · ");
      if (data.max_height) $("hd-desc").textContent = `${data.max_height}p · MP4`;
      hide(progress);
      show(result);
      result.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch (err) {
      showError(err.message, err.detail, err.level);
    } finally {
      hide(loader); busy = false; analyzeBtn.disabled = false;
    }
  });

  // Étape 2 : téléchargement dans le format choisi
  optionBtns.forEach((btn) => btn.addEventListener("click", () => download(btn)));

  async function download(btn) {
    if (busy || !currentUrl) return;
    busy = true;
    hide(errorBox);
    optionBtns.forEach((b) => { b.disabled = true; b.classList.toggle("active", b === btn); });
    const nameEl = btn.querySelector(".opt-name"), iconEl = btn.querySelector(".opt-icon");
    const oldName = nameEl.textContent, oldIcon = iconEl.innerHTML;
    nameEl.textContent = "Préparation…";
    iconEl.innerHTML = '<span class="btn-spinner"></span>';
    show(progress);
    fill.style.width = "";
    fill.classList.add("indeterminate");
    progressText.textContent = "Préparation du fichier sur le serveur… (cela peut prendre un moment pour les longues vidéos)";
    const busyTimer = setTimeout(() => {
      progressText.textContent = "⏳ Beaucoup de demandes en ce moment : votre vidéo est en file d'attente et va être préparée…";
    }, 10000);

    try {
      const params = new URLSearchParams({ url: currentUrl, type: btn.dataset.type });
      const res = await fetch(`/api/download?${params}`);
      clearTimeout(busyTimer);
      if (!res.ok) {
        let data = null;
        try { data = await res.json(); } catch {}
        throw apiError(data, "Le téléchargement a échoué.");
      }

      // Nom du fichier envoyé par le serveur
      const cd = res.headers.get("Content-Disposition") || "";
      let filename = "video";
      const star = cd.match(/filename\*=UTF-8''([^;]+)/i), plain = cd.match(/filename="?([^";]+)"?/i);
      if (star) filename = decodeURIComponent(star[1]); else if (plain) filename = plain[1];

      // Lecture avec progression
      const total = Number(res.headers.get("Content-Length")) || 0;
      const reader = res.body.getReader();
      const chunks = []; let received = 0;
      fill.classList.remove("indeterminate");
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value); received += value.length;
        if (total) {
          fill.style.width = `${Math.round((received / total) * 100)}%`;
          progressText.textContent = `Téléchargement : ${formatSize(received)} / ${formatSize(total)}`;
        } else {
          progressText.textContent = `Téléchargement : ${formatSize(received)}`;
        }
      }

      const blob = new Blob(chunks);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);

      fill.style.width = "100%";
      progressText.textContent = `✅ Terminé : « ${filename} » (${formatSize(received)})`;
    } catch (err) {
      hide(progress);
      showError(err.message, err.detail, err.level);
    } finally {
      clearTimeout(busyTimer);
      nameEl.textContent = oldName;
      iconEl.innerHTML = oldIcon;
      busy = false;
      optionBtns.forEach((b) => (b.disabled = false));
    }
  }

  // Petit bouton « Télécharger une autre vidéo »
  $("reset-btn").addEventListener("click", () => {
    if (busy) return;
    currentUrl = "";
    input.value = "";
    hide(result); hide(errorBox); hide(progress);
    optionBtns.forEach((b) => b.classList.remove("active"));
    $("tool").scrollIntoView({ behavior: "smooth", block: "center" });
    input.focus();
  });
})();
