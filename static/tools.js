// Mamitik – pages outils : « Miniature » et « Capture d'image »
(() => {
  const $ = (id) => document.getElementById(id);
  const show = (el) => el.classList.remove("hidden");
  const hide = (el) => el.classList.add("hidden");
  function showError(box, msg) { box.textContent = msg; show(box); }

  // ------------------------------------------------ Miniature
  const thumbForm = $("thumb-form");
  if (thumbForm) {
    const input = $("thumb-url"), btn = $("thumb-btn"), loader = $("thumb-loader");
    const errorBox = $("thumb-error"), result = $("thumb-result");
    thumbForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const url = input.value.trim();
      if (!url) return;
      hide(errorBox); hide(result); show(loader); btn.disabled = true;
      try {
        let res;
        try {
          res = await fetch("/api/info", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url }),
          });
        } catch { throw new Error("Connexion impossible avec le serveur. Vérifiez votre connexion Internet, puis réessayez."); }
        let data = {};
        try { data = await res.json(); } catch { /* réponse vide */ }
        if (!res.ok) throw new Error(data.error || "Erreur inconnue.");
        if (!data.thumbnail) throw new Error("Cette vidéo n'a pas de miniature disponible.");
        $("thumb-img").src = data.thumbnail;
        $("thumb-title").textContent = data.title || "";
        const params = new URLSearchParams({ src: data.thumbnail });
        $("thumb-dl").href = `/api/miniature?${params}`;
        show(result);
        result.scrollIntoView({ behavior: "smooth", block: "center" });
      } catch (err) {
        showError(errorBox, err.message);
      } finally {
        hide(loader); btn.disabled = false;
      }
    });
  }

  // ------------------------------------------------ Capture d'image
  const capFile = $("cap-file");
  if (capFile) {
    const video = $("cap-video"), editor = $("cap-editor"), drop = $("cap-drop");
    const errorBox = $("cap-error"), timeEl = $("cap-time");
    const results = $("cap-results"), list = $("cap-list");
    let objectUrl = null, baseName = "capture";

    const fmtTime = (t) => {
      const m = Math.floor(t / 60), s = t - m * 60;
      return `${m}:${s.toFixed(1).padStart(4, "0")}`;
    };

    capFile.addEventListener("change", () => {
      const file = capFile.files && capFile.files[0];
      if (!file) return;
      hide(errorBox);
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = URL.createObjectURL(file);
      baseName = file.name.replace(/\.[^.]+$/, "") || "capture";
      video.src = objectUrl;
      hide(drop); show(editor);
    });

    video.addEventListener("error", () => {
      show(drop); hide(editor);
      showError(errorBox, "Votre navigateur ne peut pas lire cette vidéo. Essayez avec Chrome, ou convertissez-la d'abord en MP4.");
    });
    video.addEventListener("timeupdate", () => { timeEl.textContent = fmtTime(video.currentTime); });
    video.addEventListener("seeked", () => { timeEl.textContent = fmtTime(video.currentTime); });

    document.querySelectorAll("[data-step]").forEach((b) => b.addEventListener("click", () => {
      video.pause();
      const t = video.currentTime + Number(b.dataset.step);
      video.currentTime = Math.min(Math.max(t, 0), video.duration || t);
    }));

    $("cap-shot").addEventListener("click", () => {
      if (!video.videoWidth) { showError(errorBox, "La vidéo n'est pas encore prête. Lancez-la une seconde, puis réessayez."); return; }
      hide(errorBox);
      video.pause();
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth; canvas.height = video.videoHeight;
      canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
      const at = fmtTime(video.currentTime);
      canvas.toBlob((blob) => {
        if (!blob) { showError(errorBox, "Impossible de créer l'image. Réessayez."); return; }
        const url = URL.createObjectURL(blob);
        const name = `${baseName}-${at.replace(/[:.]/g, "-")}.png`;
        const item = document.createElement("div");
        item.className = "cap-item";
        const img = document.createElement("img"); img.src = url; img.alt = `Capture à ${at}`;
        const label = document.createElement("span"); label.textContent = `${at} · ${canvas.width}×${canvas.height}`;
        const a = document.createElement("a"); a.href = url; a.download = name; a.textContent = "⬇ Enregistrer";
        item.append(img, label, a);
        list.prepend(item);
        show(results);
      }, "image/png");
    });

    $("cap-other").addEventListener("click", () => {
      video.pause(); video.removeAttribute("src"); video.load();
      capFile.value = "";
      hide(editor); show(drop);
    });
  }
})();
