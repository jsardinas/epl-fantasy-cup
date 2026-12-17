// Site header dropdowns (Tools): open on click/tap, close on Escape, outside click or focus leaving.
(() => {
  for (const dd of document.querySelectorAll(".nav-dd")) {
    const btn = dd.querySelector(".nav-dd-btn");
    const menu = dd.querySelector(".nav-dd-menu");
    const setOpen = open => { btn.setAttribute("aria-expanded", String(open)); menu.hidden = !open; };

    btn.addEventListener("click", () => setOpen(menu.hidden));
    document.addEventListener("click", e => { if (!dd.contains(e.target)) setOpen(false); });
    dd.addEventListener("focusout", e => { if (!dd.contains(e.relatedTarget)) setOpen(false); });
    dd.addEventListener("keydown", e => {
      if (e.key === "Escape" && !menu.hidden) { setOpen(false); btn.focus(); }
      if (e.key === "ArrowDown" && document.activeElement === btn) {
        e.preventDefault(); setOpen(true); menu.querySelector("a")?.focus();
      }
    });
  }
})();
