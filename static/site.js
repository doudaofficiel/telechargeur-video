// VidéoFacile – fonctions communes à toutes les pages :
// bandeau cookies, chargement des publicités, application installable.
window.VF = (() => {
  const $ = (id) => document.getElementById(id);
  const ADS = (document.body.dataset.ads || "").split(",").filter(Boolean);
  const HD_SECONDS = Number(document.body.dataset.hdSeconds) || 5;
  // Textes dans la langue de la page (fournis par le serveur dans <script id="i18n">)
  const T = (() => {
    try { return JSON.parse($("i18n").textContent) || {}; } catch { return {}; }
  })();
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* navigation privée */ } },
  };

  // ------------------------------------------------------------ Fenêtres
  function openModal(id) { $(id).classList.remove("hidden"); }
  function closeModal(id) { $(id).classList.add("hidden"); }
  document.querySelectorAll("[data-close]").forEach((b) =>
    b.addEventListener("click", () => closeModal(b.dataset.close)));

  // ------------------------------------------------------------ Bandeau d'information
  // Les publicités s'affichent pour tous les visiteurs. Le bandeau informe ;
  // « OK » le ferme définitivement, « En savoir plus » affiche les explications.
  const banner = $("cookie-banner");
  if ((ADS.length || document.body.dataset.adsense) && store.get("vf_cookies_ok") !== "1") banner.classList.remove("hidden");
  $("cookie-ok").addEventListener("click", () => {
    store.set("vf_cookies_ok", "1");
    banner.classList.add("hidden");
  });
  $("cookie-more").addEventListener("click", () => {
    $("cookie-details").classList.remove("hidden");
    $("cookie-more").classList.add("hidden");
  });
  const adsAllowed = () => true;

  // ------------------------------------------------------------ Publicités
  // Chaque pub est affichée dans un petit cadre qui charge /pub/<emplacement>.
  // Elle n'est chargée que lorsque le visiteur s'en approche (page plus rapide,
  // et les pubs comptées sont réellement vues).
  const SIZES = {
    "haut": [300, 250], "preparation": [300, 250], "hd": [300, 250],
    "bandeau-mobile": [320, 50], "bandeau-pc": [728, 90], "native": [null, 120],
    "avant-faq": [300, 250], "bas-de-page": [null, 120],
  };
  const has = (slot) => ADS.includes(slot);

  function resolveSlot(slot) {
    if (slot !== "bandeau") return slot;
    if (window.innerWidth < 760) return has("bandeau-mobile") ? "bandeau-mobile" : null;
    return has("bandeau-pc") ? "bandeau-pc" : (has("bandeau-mobile") ? "bandeau-mobile" : null);
  }

  function clearSlot(el) {
    const f = el.querySelector("iframe");
    if (f) f.remove();
    el.classList.add("hidden");
  }

  // Remplit un emplacement. reload = true pour afficher une nouvelle pub.
  function fillSlot(el, reload) {
    if (!el) return false;
    const slot = resolveSlot(el.dataset.slot);
    if (!slot || !has(slot) || !adsAllowed()) { clearSlot(el); return false; }
    el.classList.remove("hidden");
    let frame = el.querySelector("iframe");
    if (frame && !reload) return true;
    if (frame) frame.remove();

    const [w, h] = SIZES[slot] || [300, 250];
    frame = document.createElement("iframe");
    frame.src = "/pub/" + slot;
    frame.title = T.ad || "Publicité";
    frame.setAttribute("scrolling", "no");
    frame.style.width = w ? w + "px" : "100%";
    frame.style.height = h + "px";
    if (!w) {
      // Bannière native : la hauteur s'adapte à son contenu.
      frame.addEventListener("load", () => {
        let n = 0;
        const t = setInterval(() => {
          try {
            const hh = frame.contentDocument.body.scrollHeight;
            if (hh > 20) frame.style.height = hh + "px";
          } catch { clearInterval(t); }
          if (++n > 60) clearInterval(t);
        }, 700);
      });
    }
    el.appendChild(frame);
    return true;
  }

  const observer = "IntersectionObserver" in window
    ? new IntersectionObserver((entries) => entries.forEach((e) => {
        if (!e.isIntersecting) return;
        observer.unobserve(e.target);
        fillSlot(e.target);
      }), { rootMargin: "400px 0px" })
    : null;

  document.querySelectorAll(".ad[data-auto]").forEach((el) => {
    const slot = resolveSlot(el.dataset.slot);
    if (!slot || !has(slot)) { el.classList.add("hidden"); return; }
    // On réserve la place de la pub pour que la page ne « saute » pas à son arrivée.
    el.style.minHeight = (SIZES[slot] ? SIZES[slot][1] : 250) + 20 + "px";
    if (observer) observer.observe(el); else fillSlot(el);
  });

  // ------------------------------------------------------------ Application installable
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
  }

  const standalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (standalone) store.set("vf_installed", "1");

  // Nombre de visites (une par session de navigation)
  let visits = Number(store.get("vf_visits")) || 0;
  try {
    if (!sessionStorage.getItem("vf_seen")) {
      sessionStorage.setItem("vf_seen", "1");
      visits += 1;
      store.set("vf_visits", String(visits));
    }
  } catch { /* ignoré */ }

  let deferredPrompt = null;
  const topBtn = $("install-top");
  const WEEK = 7 * 24 * 3600 * 1000;
  const laterRecently = () => Date.now() - (Number(store.get("vf_install_later")) || 0) < WEEK;
  const canOffer = () => !standalone && !store.get("vf_installed") && !laterRecently() && (deferredPrompt || isIOS);

  function refreshInstallUI() {
    topBtn.classList.toggle("hidden", !(canOffer() && visits >= 2));
    if (!canOffer()) document.querySelectorAll(".install-banner").forEach((b) => b.classList.add("hidden"));
  }

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();               // on choisit nous-mêmes le bon moment
    deferredPrompt = e;
    refreshInstallUI();
  });
  window.addEventListener("appinstalled", () => {
    store.set("vf_installed", "1");
    deferredPrompt = null;
    refreshInstallUI();
  });

  async function install() {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      deferredPrompt = null;
      if (outcome === "accepted") store.set("vf_installed", "1");
      else store.set("vf_install_later", String(Date.now()));
      refreshInstallUI();
    } else if (isIOS) {
      openModal("ios-help");
    }
  }
  function later() {
    store.set("vf_install_later", String(Date.now()));
    refreshInstallUI();
  }
  topBtn.addEventListener("click", install);
  refreshInstallUI();

  // Appelé par la page d'accueil après un téléchargement réussi
  function offerInstall(bannerEl) {
    if (!bannerEl || !canOffer()) return;
    bannerEl.querySelector(".install-text").textContent = isIOS && !deferredPrompt
      ? T.install_ios
      : T.install_other;
    bannerEl.classList.remove("hidden");
  }

  return { T, has, fillSlot, clearSlot, adsAllowed, openModal, closeModal, install, later, offerInstall, HD_SECONDS };
})();
