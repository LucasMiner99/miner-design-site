"use strict";
const one = (s, root = document) => root.querySelector(s);
const all = (s, root = document) => [...root.querySelectorAll(s)];
const menu = one(".menu");
function toggleMenu(open) {
  menu.setAttribute("aria-expanded", String(open));
  one("#nav").classList.toggle("open", open);
}
menu.addEventListener("click", () => toggleMenu(menu.getAttribute("aria-expanded") !== "true"));
document.addEventListener("click", e => { if (!e.target.closest(".top")) toggleMenu(false); });
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && one("#nav.open")) { toggleMenu(false); menu.focus(); }
});
const wrap = (n, total) => (n + total) % total;
const count = (n, total) => String(n + 1).padStart(2, "0") + " / " + String(total).padStart(2, "0");
function controls(root, step) {
  all("button", root).forEach((button, i) => button.addEventListener("click", () => step(i ? 1 : -1)));
}
function swipe(el, step) {
  let start;
  el.addEventListener("touchstart", e => { start = e.touches.length === 1 ? e.touches[0] : null; }, {passive:true});
  el.addEventListener("touchend", e => {
    if (!start || e.touches.length) return;
    const end = e.changedTouches[0];
    const dx = end.clientX - start.clientX;
    if (Math.abs(dx) > 52 && Math.abs(dx) > Math.abs(end.clientY - start.clientY) * 1.5) step(dx < 0 ? 1 : -1);
    start = null;
  }, {passive:true});
}
if (one(".hero")) {
  let current = 0;
  const images = all(".hero-art img");
  function rotate(delta) {
    current = wrap(current + delta, images.length);
    images.forEach((img, i) => { img.hidden = current !== i; });
    const link = one(".slider a");
    link.textContent = images[current].dataset.title;
    link.href = "portfolio.html#" + images[current].dataset.project;
  }
  controls(one(".slider"), rotate);
  swipe(one(".hero"), rotate);
}

function setupPortfolio() {
  const projects = all(".project");
  const tabs = all(".projects a");
  const viewer = one("#viewer");
  let move;
  function selectProject(initial = false) {
    if (viewer.open) viewer.close();
    const target = document.getElementById(location.hash.slice(1));
    const current = target?.closest(".project") || projects[0];
    projects.forEach(p => { p.hidden = p !== current; });
    tabs.forEach(tab => {
      if (tab.hash === "#" + current.id) tab.setAttribute("aria-current", "page");
      else tab.removeAttribute("aria-current");
    });
    if (target?.id === "breakdown") target.scrollIntoView();
    else if (!initial && (target?.classList.contains("project") || location.hash === "#waterworks")) one(".projects").scrollIntoView();
  }
  addEventListener("hashchange", () => selectProject());
  tabs.forEach(tab => tab.addEventListener("click", e => {
    if (tab.hash === location.hash) { e.preventDefault(); selectProject(); }
  }));
  selectProject(true);

  function openViewer(group, index, sync) {
    move = delta => {
      index = wrap(index + delta, group.length);
      const item = group[index];
      one("img", viewer).src = item.href;
      one("img", viewer).alt = item.dataset.label;
      one("strong", viewer).textContent = item.dataset.label;
      one("output", viewer).textContent = count(index, group.length);
      if (sync) sync(index);
    };
    move(0);
    viewer.showModal();
  }
  controls(one(".step", viewer), d => move(d));
  swipe(one(".canvas", viewer), d => move(d));
  one(".rail button", viewer).onclick = () => viewer.close();
  viewer.addEventListener("click", e => { if (e.target.matches(".canvas,dialog")) viewer.close(); });
  function arrows(e, step) {
    if (!["ArrowLeft", "ArrowRight"].includes(e.key) || e.altKey || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    step(e.key === "ArrowRight" ? 1 : -1);
  }
  viewer.addEventListener("keydown", e => arrows(e, move));
  for (const gallery of all("[data-gallery]")) {
    const stage = one(".stage a", gallery);
    const strip = one(".strip",gallery);
    const images = all("a",strip);
    let index = 0;
    function show(i) {
      index = wrap(i, images.length);
      const item = images[index];
      const label = item.dataset.label;
      stage.href = item.href;
      stage.setAttribute("aria-label", "Enlarge — " + label);
      one("img", stage).src = item.href;
      one("img", stage).alt = label;
      one("strong", gallery).textContent = label;
      one("output", gallery).textContent = count(index, images.length);
      one("[aria-current]", strip)?.removeAttribute("aria-current");
      item.setAttribute("aria-current", "true");
      const rect = item.getBoundingClientRect();
      const box = strip.getBoundingClientRect();
      if (rect.left < box.left || rect.right > box.right) strip.scrollLeft += rect.left - box.left - (box.width - rect.width) / 2;
    }
    if (gallery.closest("#subliminal")) {
      const followLink = () => {
        if (location.hash === "#waterworks") show(1);
        if (location.hash === "#subliminal") show(0);
      };
      followLink();
      addEventListener("hashchange", followLink);
    }
    const step = d => show(index + d);
    controls(gallery, step);
    swipe(stage, step);
    gallery.addEventListener("keydown", e => arrows(e, step));
    images.forEach((a,i) => a.onclick = e => { e.preventDefault(); show(i); });
    stage.onclick = e => { e.preventDefault(); openViewer(images, index, show); };
  }
  all(".kit-grid").forEach(kit => {
    const shots = all(".shot", kit);
    shots.forEach((a,i) => a.onclick = e => { e.preventDefault(); openViewer(shots, i); });
  });
}
if (one(".projects")) setupPortfolio();

const form = one("[data-contact-form]");
if (form) {
  const address = one(".address a");
  one("[data-copy]").onclick = async () => {
    try {
      await navigator.clipboard.writeText(address.textContent);
      one("[role=status]").textContent = "Correo copiado";
    } catch {
      one("[role=status]").textContent = "Seleccioná el correo para copiarlo.";
    }
  };
  form.onsubmit = e => {
    e.preventDefault();
    const data = new FormData(form);
    const subject = data.get("subject").trim() || "Contacto desde Miner Design";
    const body = "Nombre: " + data.get("name").trim() + "\nEmail: " + data.get("email").trim() + "\n\n" + data.get("message").trim();
    location.href = address.href + "?subject=" + encodeURIComponent(subject) + "&body=" + encodeURIComponent(body);
  };
}

// Keep working static links if the Worker or an upstream feed is unavailable.
function external(url) {
  try { const u = new URL(url); return u.protocol === "https:" ? u.href : ""; }
  catch { return ""; }
}
function populate(grid, entries, isVideo) {
  const template = one("a", grid);
  const cards = [];
  for (const item of entries) {
    const href = external(item.url);
    if (!href || !item.title) continue;
    const card = template.cloneNode(true);
    card.href = href;
    one("h3", card).textContent = item.title;
    if (isVideo) {
      const cover = one("img",card);
      cover.hidden = false;
      cover.src = external(item.thumbnail) || "data:,";
      one(".thumb",card).classList.remove("offline");
      if (item.publishedText) {
        const date = document.createElement("small");
        date.textContent = item.publishedText;
        card.append(date);
      }
    } else {
      if (external(item.image)) {
        const image = new Image();
        image.alt = "";
        image.loading = "lazy";
        image.src = item.image;
        one(".cover",card).replaceChildren(image);
      }
      if (item.label) one("small", card).textContent = item.label;
      one("p", card).textContent = item.description || "";
      one(".action",card).firstChild.textContent = item.cta || "Ver en Gumroad";
    }
    cards.push(card);
  }
  if (cards.length) grid.replaceChildren(...cards);
}
async function feed(path, key, grids) {
  if (!grids.length || location.protocol === "file:") return;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(path, {signal: AbortSignal.timeout(8000)});
      if (!response.ok) throw Error(response.status);
      const entries = (await response.json())[key];
      if (!Array.isArray(entries)) return;
      for (const grid of grids) {
        const filtered = entries.filter(it => !grid.dataset.type || it.type === grid.dataset.type);
        populate(grid, filtered.slice(0, Number(grid.dataset.limit) || filtered.length), key === "videos");
      }
      return;
    } catch {
      if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 500 * (attempt + 1)));
    }
  }
}
document.addEventListener("error", e => {
  const img = e.target;
  if (img.matches?.(".video img,.cover img")) {
    img.hidden = true;
    img.parentElement.classList.add("offline");
  }
}, true);
all(".video img").forEach(img => {
  if (img.complete && !img.naturalWidth) {
    img.hidden = true;
    img.parentElement.classList.add("offline");
  }
});
feed("/api/youtube?limit=8&v=ytapi1", "videos", all("[data-youtube-grid]"));
feed("/api/gumroad-products?v=coverauto9", "products", all("[data-gumroad-grid]"));
