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

  const NETWORK_ERROR = "Connexion impossible avec le serveur. Vérifiez votre connexion Internet, puis réessayez.";
  // Lit la réponse JSON du serveur, même quand il renvoie une page d'erreur.
  async function readJson(res) {
    try { return await res.json(); }
    catch { return { error: res.status >= 500 ? "Le serveur ne répond pas pour le moment. Réessayez dans quelques instants." : "Réponse inattendue du serveur." }; }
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
    hide(errorBox); hide(result); hide(installBanner);
    const url = input.value.trim();
    if (!url) return;

    busy = true; analyzeBtn.disabled = true;
    loaderText.textContent = "Analyse de la vidéo en cours…";
    show(loader);
    try {
      let res;
      try {
        res = await fetch("/api/info", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url }),
        });
      } catch { throw new Error(NETWORK_ERROR); }
      const data = await readJson(res);
      if (!res.ok) throw apiError(data, "Erreur inconnue.");

      currentUrl = url;
      $("thumb").src = data.thumbnail || "";
      $("thumb").style.visibility = data.thumbnail ? "visible" : "hidden";
      $("title").textContent = data.title;
      $("meta").textContent = [data.uploader, formatDuration(data.duration), data.site].filter(Boolean).join(" · ");
      if (data.max_height) $("hd-desc").textContent = `${data.max_height}p`;
      hide(progress); hide(loader);
      $("hd-badge").classList.toggle("hidden", !hdWithAd());
      show(result);
      result.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (err) {
      showError(err.message, err.detail, err.level);
    } finally {
      hide(loader); busy = false; analyzeBtn.disabled = false;
    }
  });

  // Étape 2 : téléchargement dans le format choisi
  const VF = window.VF;
  const hdModal = $("hd-modal");
  const hdWithAd = () => Boolean(hdModal) && VF.has("hd") && VF.adsAllowed();
  const adPrep = $("ad-preparation");
  const installBanner = $("install-banner");

  optionBtns.forEach((btn) => btn.addEventListener("click", () => download(btn)));

  // Récupère le fichier depuis le serveur, avec la progression.
  async function fetchFile(type, signal, onStatus) {
    const params = new URLSearchParams({ url: currentUrl, type });
    const busyTimer = setTimeout(() => onStatus("⏳ Beaucoup de demandes en ce moment : votre vidéo est en file d'attente et va être préparée…"), 10000);
    let res;
    try {
      res = await fetch(`/api/download?${params}`, { signal });
    } catch (err) {
      if (err.name === "AbortError") throw err;
      throw new Error(NETWORK_ERROR);
    } finally {
      clearTimeout(busyTimer);
    }
    if (!res.ok) throw apiError(await readJson(res), "Le téléchargement a échoué.");
    const cd = res.headers.get("Content-Disposition") || "";
    let filename = "video";
    const star = cd.match(/filename\*=UTF-8''([^;]+)/i), plain = cd.match(/filename="?([^";]+)"?/i);
    if (star) filename = decodeURIComponent(star[1]); else if (plain) filename = plain[1];

    const total = Number(res.headers.get("Content-Length")) || 0;
    const reader = res.body.getReader();
    const chunks = []; let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value); received += value.length;
      onStatus(total
        ? `Téléchargement : ${formatSize(received)} / ${formatSize(total)}`
        : `Téléchargement : ${formatSize(received)}`, total ? received / total : null);
    }
    return { blob: new Blob(chunks), filename, size: received };
  }

  function saveFile({ blob, filename }) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  function setProgress(text, ratio) {
    progressText.textContent = text;
    if (ratio == null) { fill.classList.add("indeterminate"); fill.style.width = ""; }
    else { fill.classList.remove("indeterminate"); fill.style.width = `${Math.round(ratio * 100)}%`; }
  }

  async function download(btn) {
    if (busy || !currentUrl) return;
    busy = true;
    hide(errorBox); hide(installBanner);
    optionBtns.forEach((b) => { b.disabled = true; b.classList.toggle("active", b === btn); });
    const nameEl = btn.querySelector(".opt-name"), iconEl = btn.querySelector(".opt-icon");
    const oldName = nameEl.textContent, oldIcon = iconEl.innerHTML;
    nameEl.textContent = "Préparation…";
    iconEl.innerHTML = '<span class="btn-spinner"></span>';
    show(progress);
    setProgress("Préparation du fichier sur le serveur… (cela peut prendre un moment pour les longues vidéos)", null);

    const type = btn.dataset.type;
    const controller = new AbortController();
    const withAd = type === "hd" && hdWithAd();
    let gate = Promise.resolve(true);           // la fenêtre HD doit être validée avant d'enregistrer
    if (withAd) gate = openHdModal(controller);
    else VF.fillSlot(adPrep, true);

    try {
      const filePromise = fetchFile(type, controller.signal, (text, ratio) => {
        setProgress(text, ratio);
        if (withAd) $("hd-status").textContent = text;
      });
      filePromise.then(() => { if (withAd) $("hd-status").textContent = "✅ Votre vidéo HD est prête !"; }, () => {});
      const [ok, file] = await Promise.all([gate, filePromise]);
      if (!ok) {
        hide(progress);
        showError("Téléchargement HD annulé.", "Vous pouvez choisir « Vidéo normale », sans attente.", "warn");
        return;
      }
      saveFile(file);
      setProgress(`✅ Terminé : « ${file.filename} » (${formatSize(file.size)})`, 1);
      VF.offerInstall(installBanner);
    } catch (err) {
      hide(progress);
      if (err.name === "AbortError") {
        showError("Téléchargement HD annulé.", "Vous pouvez choisir « Vidéo normale », sans attente.", "warn");
      } else {
        closeHdModal();
        showError(err.message, err.detail, err.level);
      }
    } finally {
      nameEl.textContent = oldName;
      iconEl.innerHTML = oldIcon;
      busy = false;
      optionBtns.forEach((b) => (b.disabled = false));
    }
  }

  // ---------- Fenêtre « Vidéo HD – Pub X s »
  let hdTimer = null;
  function closeHdModal() {
    if (!hdModal) return;
    clearInterval(hdTimer);
    hide(hdModal);
    VF.clearSlot($("ad-hd"));
  }

  // Renvoie une promesse : true si le visiteur va au bout, false s'il ferme l'annonce.
  function openHdModal(controller) {
    return new Promise((resolve) => {
      const cont = $("hd-continue"), confirmBox = $("hd-confirm");
      let left = VF.HD_SECONDS, finished = false;
      hide(confirmBox);
      $("hd-status").textContent = "Préparation du fichier sur le serveur…";
      cont.disabled = true;
      cont.textContent = `Continuer dans ${left} s`;
      show(hdModal);
      VF.fillSlot($("ad-hd"), true);

      hdTimer = setInterval(() => {
        left -= 1;
        if (left > 0) { cont.textContent = `Continuer dans ${left} s`; return; }
        clearInterval(hdTimer);
        finished = true;
        hide(confirmBox);
        cont.disabled = false;
        cont.textContent = "Continuer ➜";
      }, 1000);

      cont.onclick = () => { closeHdModal(); resolve(true); };
      $("hd-close").onclick = () => {
        if (finished) { closeHdModal(); resolve(true); return; }
        show(confirmBox);                       // « Fermer l'annonce ? »
      };
      $("hd-confirm-resume").onclick = () => hide(confirmBox);
      $("hd-confirm-close").onclick = () => {
        closeHdModal();
        controller.abort();
        resolve(false);
      };
    });
  }

  const thumb = $("thumb");
  thumb.addEventListener("load", () => {
    thumb.classList.toggle("landscape", thumb.naturalWidth > thumb.naturalHeight);
  });
  thumb.addEventListener("error", () => { thumb.style.visibility = "hidden"; });

  // Bandeau « Installer l'app » après un téléchargement
  if (installBanner) {
    $("install-now").addEventListener("click", () => { hide(installBanner); VF.install(); });
    $("install-later").addEventListener("click", () => { hide(installBanner); VF.later(); });
  }

  // Petit bouton « Télécharger une autre vidéo »
  $("reset-btn").addEventListener("click", () => {
    if (busy) return;
    currentUrl = "";
    input.value = "";
    hide(result); hide(errorBox); hide(progress); hide(installBanner);
    if (adPrep) VF.clearSlot(adPrep);
    optionBtns.forEach((b) => b.classList.remove("active"));
    $("tool").scrollIntoView({ behavior: "smooth", block: "center" });
    input.focus();
  });
})();
