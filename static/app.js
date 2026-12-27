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

  const T = window.VF.T;
  const fmt = (str, vals) => str.replace(/\{(\w)\}/g, (m, k) => (k in vals ? vals[k] : m));
  const LANG_HEADER = { "X-Lang": document.documentElement.lang || "fr" };
  const NETWORK_ERROR = T.network;
  // Lit la réponse JSON du serveur, même quand il renvoie une page d'erreur.
  async function readJson(res) {
    try { return await res.json(); }
    catch { return { error: res.status >= 500 ? T.server_down : T.unexpected }; }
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
    const u = T.units; let i = 0;
    while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
    return `${b.toFixed(i ? 1 : 0)} ${u[i]}`;
  }

  // Bouton « Coller »
  $("paste-btn").addEventListener("click", async () => {
    try { input.value = (await navigator.clipboard.readText()).trim(); input.focus(); }
    catch { input.focus(); showError(T.clipboard); }
  });

  // Étape 1 : analyse du lien
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (busy) return;
    hide(errorBox); hide(result); hide(installBanner);
    const url = input.value.trim();
    if (!url) return;

    busy = true; analyzeBtn.disabled = true;
    loaderText.textContent = T.analyzing;
    show(loader);
    try {
      let res;
      try {
        res = await fetch("/api/info", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...LANG_HEADER },
          body: JSON.stringify({ url }),
        });
      } catch { throw new Error(NETWORK_ERROR); }
      const data = await readJson(res);
      if (!res.ok) throw apiError(data, T.unknown);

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
    const busyTimer = setTimeout(() => onStatus(T.queue), 10000);
    let res;
    try {
      res = await fetch(`/api/download?${params}`, { signal, headers: LANG_HEADER });
    } catch (err) {
      if (err.name === "AbortError") throw err;
      throw new Error(NETWORK_ERROR);
    } finally {
      clearTimeout(busyTimer);
    }
    if (!res.ok) throw apiError(await readJson(res), T.dl_failed);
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
        ? fmt(T.downloading_of, { a: formatSize(received), b: formatSize(total) })
        : fmt(T.downloading, { a: formatSize(received) }), total ? received / total : null);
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
    nameEl.textContent = T.preparing_btn;
    iconEl.innerHTML = '<span class="btn-spinner"></span>';
    show(progress);
    setProgress(T.preparing_long, null);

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
      filePromise.then(() => { if (withAd) $("hd-status").textContent = T.hd_ready; }, () => {});
      const [ok, file] = await Promise.all([gate, filePromise]);
      if (!ok) {
        hide(progress);
        showError(T.hd_cancel, T.hd_cancel_detail, "warn");
        return;
      }
      saveFile(file);
      setProgress(fmt(T.done, { f: file.filename, s: formatSize(file.size) }), 1);
      VF.offerInstall(installBanner);
    } catch (err) {
      hide(progress);
      if (err.name === "AbortError") {
        showError(T.hd_cancel, T.hd_cancel_detail, "warn");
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
      $("hd-status").textContent = T.hd_status;
      cont.disabled = true;
      cont.textContent = fmt(T.continue_in, { n: left });
      show(hdModal);
      VF.fillSlot($("ad-hd"), true);

      hdTimer = setInterval(() => {
        left -= 1;
        if (left > 0) { cont.textContent = fmt(T.continue_in, { n: left }); return; }
        clearInterval(hdTimer);
        finished = true;
        hide(confirmBox);
        cont.disabled = false;
        cont.textContent = T.continue;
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
