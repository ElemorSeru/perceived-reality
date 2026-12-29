window.PR_DISPOSITION_KEYS = ["HOSTILE", "NEUTRAL", "FRIENDLY", "SECRET"];

window.prDispositionLabel = function(key) {
  return game.i18n.localize(`TOKEN.DISPOSITION.${key}`);
};

const _PR_PICKER_PAGE = 10;

window.prMatchWorldActors = function(query) {
  const q = (query ?? "").trim().toLowerCase();
  const world = [];
  for (const actor of game.actors ?? []) {
    if (q && !actor.name.toLowerCase().includes(q)) continue;
    world.push({ img: actor.img, name: actor.name });
  }
  return world;
};

window.prSearchActorSources = async function(query) {
  const q = (query ?? "").trim().toLowerCase();
  const world = prMatchWorldActors(q);

  const actorPacks = (game.packs?.contents ?? Array.from(game.packs ?? [])).filter(pack => pack.documentName === "Actor");
  const indexes = new Map();
  for (let i = 0; i < actorPacks.length; i += 4) {
    await Promise.all(actorPacks.slice(i, i + 4).map(async pack => {
      try {
        indexes.set(pack, await pack.getIndex());
      } catch (err) {
        console.error("[perceived-reality] compendium index failed:", pack.collection, err);
      }
    }));
  }

  const packs = [];
  for (const pack of actorPacks) {
    const index = indexes.get(pack);
    if (!index) continue;
    const entries = [];
    for (const entry of index) {
      if (q && !entry.name?.toLowerCase().includes(q)) continue;
      entries.push({ img: entry.img, name: entry.name });
    }
    if (entries.length) packs.push({ label: pack.metadata.label, entries });
  }

  return { world, packs };
};

window.prBuildActorPicker = function({ initialImg, initialName, onPick, onClear, placeholder } = {}) {
  const wrap = document.createElement("div");
  wrap.className = "pr-actorpick";

  const searchWrap = document.createElement("div");
  searchWrap.className = "pr-actorpick-search";
  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = placeholder ?? game.i18n.localize("perceived-reality.Disguise.SearchPlaceholder");
  searchWrap.appendChild(input);
  wrap.appendChild(searchWrap);

  const results = document.createElement("div");
  results.className = "pr-actorpick-results";
  wrap.appendChild(results);

  const preview = document.createElement("div");
  preview.className = "pr-actorpick-preview";
  wrap.appendChild(preview);

  function renderPreview(img, name) {
    preview.innerHTML = "";
    if (!img && !name) {
      preview.classList.remove("pr-actorpick-preview-on");
      return;
    }
    preview.classList.add("pr-actorpick-preview-on");

    const thumb = document.createElement("div");
    thumb.className = "pr-actorpick-thumb pr-actorpick-thumb-lg";
    if (img) thumb.style.backgroundImage = `url("${img}")`;
    preview.appendChild(thumb);

    const info = document.createElement("div");
    info.className = "pr-actorpick-preview-name";
    info.textContent = name || "";
    preview.appendChild(info);

    const clear = document.createElement("span");
    clear.className = "pr-actorpick-preview-clear";
    clear.textContent = game.i18n.localize("perceived-reality.Disguise.Clear");
    clear.addEventListener("click", () => {
      renderPreview("", "");
      onClear?.();
    });
    preview.appendChild(clear);
  }

  renderPreview(initialImg, initialName);

  function renderEmpty(key) {
    results.innerHTML = "";
    const empty = document.createElement("div");
    empty.className = "pr-actorpick-empty";
    empty.textContent = game.i18n.localize(`perceived-reality.Disguise.${key}`);
    results.appendChild(empty);
  }

  function addGroup(label, entries) {
    const head = document.createElement("div");
    head.className = "pr-actorpick-source";
    head.textContent = label;
    results.appendChild(head);
    const list = document.createElement("div");
    results.appendChild(list);
    const more = document.createElement("div");
    more.className = "pr-actorpick-more";
    results.appendChild(more);
    let shown = 0;
    const reveal = () => {
      for (const entry of entries.slice(shown, shown + _PR_PICKER_PAGE)) list.appendChild(makeRow(entry));
      shown = Math.min(entries.length, shown + _PR_PICKER_PAGE);
      const left = entries.length - shown;
      more.textContent = game.i18n.format("perceived-reality.Disguise.ShowMore", { count: left });
      more.style.display = left > 0 ? "" : "none";
    };
    more.addEventListener("click", reveal);
    reveal();
  }

  function makeRow(entry) {
    const row = document.createElement("div");
    row.className = "pr-actorpick-row";
    const thumb = document.createElement("div");
    thumb.className = "pr-actorpick-thumb";
    if (entry.img) thumb.style.backgroundImage = `url("${entry.img}")`;
    row.appendChild(thumb);
    const name = document.createElement("span");
    name.className = "pr-actorpick-row-name";
    name.textContent = entry.name;
    row.appendChild(name);
    row.addEventListener("click", () => {
      generation++;
      renderPreview(entry.img, entry.name);
      results.innerHTML = "";
      input.value = "";
      onPick(entry);
    });
    return row;
  }

  let generation = 0;
  async function runSearch() {
    const mine = ++generation;
    const q = input.value.trim();
    if (q.length < 2 || !wrap.isConnected) { results.innerHTML = ""; return; }
    const worldLabel = game.i18n.localize("perceived-reality.Disguise.WorldActors");
    const quick = prMatchWorldActors(q);
    results.innerHTML = "";
    if (quick.length) addGroup(worldLabel, quick);
    const searching = document.createElement("div");
    searching.className = "pr-actorpick-empty";
    searching.textContent = game.i18n.localize("perceived-reality.Disguise.Searching");
    results.appendChild(searching);
    const { world, packs } = await prSearchActorSources(q);
    if (mine !== generation || !wrap.isConnected) return;
    if (!world.length && !packs.length) { renderEmpty("NoResults"); return; }
    results.innerHTML = "";
    if (world.length) addGroup(worldLabel, world);
    for (const pack of packs) addGroup(pack.label, pack.entries);
  }

  let debounceId = null;
  input.addEventListener("input", () => {
    generation++;
    if (debounceId) clearTimeout(debounceId);
    debounceId = setTimeout(runSearch, 220);
  });
  input.addEventListener("keydown", event => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    if (debounceId) clearTimeout(debounceId);
    runSearch();
  });

  return wrap;
};
