function _prConfigEl(html) {
  return html instanceof HTMLElement ? html : html[0];
}

// v12 and v13 mode dropdowns have no group option
function _prKeepGroupModeRows(el, data) {
  const drawn = data?.sourceDetectionModes ?? data?.object?.detectionModes;
  if (!Array.isArray(drawn)) return;
  const ours = new Set([PR_MODULE_ID, ...PR_PERCEPTION_GROUPS.map(group => prDetectionModeIdForGroup(group.id))]);
  el.querySelectorAll("fieldset.detection-mode[data-index]").forEach(row => {
    const id = drawn[Number(row.dataset.index)]?.id;
    const select = row.querySelector(`select[name="detectionModes.${row.dataset.index}.id"]`);
    if (!select || !ours.has(id)) return;
    const kept = document.createElement("input");
    kept.type = "hidden";
    kept.name = select.name;
    kept.value = id;
    select.replaceWith(kept);
    row.style.display = "none";
  });
}

// the actor builds a new prototype token on every save
function _prConfigDoc(app) {
  if (app.isPrototype) return app.actor?.prototypeToken ?? null;
  return app.document ?? app.object?.document ?? null;
}

function _prRegisterConfigHook(hookName, type) {
  Hooks.on(hookName, (app, html, data) => {
    const doc = _prConfigDoc(app);
    if (!doc) return;
    if (type === "token") _prKeepGroupModeRows(_prConfigEl(html), data);
    if (!game.user.isGM) return;
    // unsaved tokens and v12's default sheet can't store groups
    if (!app.isPrototype && (!doc.parent || !doc.id)) return;
    _prTrackScroll(app);
    _prInjectGroupSection(app, _prConfigEl(html), doc, type);
    if (type === "token") _prInjectDisguiseSection(app, _prConfigEl(html), doc);
    if (type === "token") _prInjectLightSection(app, _prConfigEl(html), doc);
    _prRestoreScroll(app);
  });
}

function _prAppRoot(app) {
  const el = app?.element;
  return el instanceof HTMLElement ? el : el?.[0];
}

function _prScrollKey(el) {
  if (el.dataset?.tab) return `tab:${el.dataset.tab}`;
  return el.classList?.contains("window-content") ? "content" : null;
}

// core restores the scroll before the sections are back and cuts it off
function _prTrackScroll(app) {
  const root = _prAppRoot(app);
  if (!root || root.dataset.prScroll) return;
  root.dataset.prScroll = "1";
  app._prScroll = {};
  root.addEventListener("scroll", event => {
    const key = _prScrollKey(event.target);
    if (key) app._prScroll[key] = event.target.scrollTop;
  }, true);
}

function _prRestoreScroll(app) {
  const root = _prAppRoot(app);
  const saved = app._prScroll;
  if (!root || !saved) return;
  const apply = () => {
    for (const [key, top] of Object.entries(saved)) {
      const el = key === "content" ? root.querySelector(".window-content")
        : root.querySelector(`.tab[data-tab="${key.slice(4)}"]`);
      if (el && el.scrollTop !== top) el.scrollTop = top;
    }
  };
  apply();
  requestAnimationFrame(() => requestAnimationFrame(apply));
}

_prRegisterConfigHook("renderTokenConfig", "token");
_prRegisterConfigHook("renderPrototypeTokenConfig", "token");
_prRegisterConfigHook("renderTileConfig", "tile");
_prRegisterConfigHook("renderAmbientLightConfig", "light");
_prRegisterConfigHook("renderWallConfig", "wall");

function _prInjectGroupSection(app, el, doc, type) {
  const appEl = app?.element;
  const root = appEl instanceof HTMLElement ? appEl
    : (appEl && appEl[0] instanceof HTMLElement) ? appEl[0]
    : el;
  if (root.querySelector(`.pr-${type}-section`)) return;

  // Anchor to sight field since I couldnt figure out how to find the subtab today
  let sightField = null;
  if (type === "token") {
    sightField = el.querySelector(
      '[name="sight.visionMode"], [name="sight.range"], [name="sight.angle"]'
    );
    if (!sightField) return;
  }

  const currentGroups = doc.getFlag(PR_MODULE_ID, PR_FLAG_PERCEPTION_GROUPS) ?? [];

  const sectionKeys = {
    token: "TokenConfig",
    tile: "TileConfig",
    light: "LightConfig",
    wall: "WallConfig",
  };
  const sectionKey = sectionKeys[type] ?? "LightConfig";
  const sectionLabel = game.i18n.localize(`perceived-reality.${sectionKey}.SectionLabel`);

  let sectionHint;
  if (type === "wall") {
    const hintKey = doc.door === CONST.WALL_DOOR_TYPES.SECRET ? "SectionHintSecret"
      : doc.door === CONST.WALL_DOOR_TYPES.DOOR ? "SectionHintDoor"
      : "SectionHintNone";
    sectionHint = game.i18n.localize(`perceived-reality.WallConfig.${hintKey}`);
  } else {
    sectionHint = game.i18n.localize(`perceived-reality.${sectionKey}.SectionHint`);
  }

  let sectionHtml;

  if (type === "token" || type === "tile" || type === "light" || type === "wall") {
    const guardClass = type === "token" ? "pr-token-section"
      : type === "light" ? "pr-light-section"
      : type === "wall" ? "pr-wall-section"
      : "pr-tile-section";
    const rows = PR_PERCEPTION_GROUPS.map(group => {
      // innerHTML leaves quotes unescaped for use in attributes
      const label = prEscapeHtml(prGetGroupLabel(group.id)).replace(/"/g, "&quot;");
      const checked = currentGroups.includes(group.id) ? "checked" : "";
      const id = `${app?.id ?? "pr"}-pr-${group.id}`;
      return `
        <div class="pr-vision-row">
          <img src="${group.icon}" class="pr-vision-icon" title="${label}" alt="" />
          <label class="pr-vision-label" for="${id}">${label}</label>
          <input type="checkbox"
                 id="${id}"
                 data-pr-group="${group.id}"
                 ${checked} />
        </div>`;
    }).join("");

    sectionHtml = `
      <fieldset class="${guardClass} pr-vision-fieldset">
        <legend>${sectionLabel}</legend>
        <p class="notes pr-vision-hint">${sectionHint}</p>
        <div class="pr-vision-header">
          <span class="pr-vision-col-group">${game.i18n.localize("perceived-reality.TokenConfig.ColumnGroup")}</span>
          <span class="pr-vision-col-enabled">${game.i18n.localize("perceived-reality.TokenConfig.ColumnEnabled")}</span>
        </div>
        ${rows}
      </fieldset>`;
  }

  let target;
  let insertMode = "beforeend";
  if (type === "token") {
    target =
      sightField.closest("section.tab") ??
      sightField.closest("div.tab") ??
      sightField.closest("[data-application-part]") ??
      sightField.closest("fieldset") ??
      sightField.closest("form") ??
      el;
  } else if (type === "wall") {
    const doorField = el.querySelector('[name="door"]');
    target = doorField?.closest(".form-group") ?? el.querySelector("form") ?? el;
    insertMode = "afterend";
  } else {
    const tabAttr = "basic";
    target =
      el.querySelector(`section.tab[data-tab="${tabAttr}"]`) ??
      el.querySelector(`div.tab[data-tab="${tabAttr}"]`) ??
      el.querySelector(`[data-application-part="${tabAttr}"]`) ??
      el.querySelector("section.tab") ??
      el.querySelector("div.tab") ??
      el.querySelector("form") ??
      el;
  }

  target.insertAdjacentHTML(insertMode, sectionHtml);

  requestAnimationFrame(() => {
    app?.setPosition?.({ height: "auto" });
  });

  const section = el.querySelector(`.pr-${type}-section`);
  const resync = () => {
    const groups = (_prConfigDoc(app) ?? doc).getFlag(PR_MODULE_ID, PR_FLAG_PERCEPTION_GROUPS) ?? [];
    section.querySelectorAll("[data-pr-group]").forEach(box => { box.checked = groups.includes(box.dataset.prGroup); });
  };
  section?.querySelectorAll("[data-pr-group]").forEach(checkbox => {
    checkbox.addEventListener("change", () => _prSaving(section, () => _prWriteGroupFlag(el, _prConfigDoc(app) ?? doc), resync));
  });

  const updateBtn = el.querySelector('button[type="submit"]') ?? el.querySelector(".update-token, footer button");
  if (updateBtn && !updateBtn.dataset.prGroupSave) {
    updateBtn.dataset.prGroupSave = "1";
    updateBtn.addEventListener("click", () => _prWriteGroupFlag(el, _prConfigDoc(app) ?? doc), { capture: true });
  }
}

const _prSaveQueues = new WeakMap();

function _prSaving(section, write, resync) {
  let saves = _prSaveQueues.get(section);
  if (!saves) {
    saves = { queue: prSaveQueue(() => {
      section.dataset.prSaving = "0";
      if (section.isConnected) saves.resync();
    }) };
    _prSaveQueues.set(section, saves);
  }
  saves.resync = resync;
  section.dataset.prSaving = "1";
  return saves.queue(write);
}

function _prStableJson(value) {
  if (Array.isArray(value)) return `[${value.map(_prStableJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${_prStableJson(value[key])}`).join(",")}}`;
  return JSON.stringify(value ?? null);
}

async function _prWriteGroupFlag(el, doc) {
  const checkedGroups = [];
  el.querySelectorAll("[data-pr-group]:checked").forEach(input => {
    checkedGroups.push(input.dataset.prGroup);
  });
  await prCommitSeenByGroups([{ doc, groups: checkedGroups }]);
}

window.prCommitSeenByGroups = async function(changes) {
  const key = `flags.${PR_MODULE_ID}.${PR_FLAG_PERCEPTION_GROUPS}`;
  const batches = new Map();
  for (const { doc, groups } of changes) {
    try {
      if (doc.parent?.documentName !== "Scene") {
        await doc.update({ [key]: groups }, { render: false });
        continue;
      }
    } catch(e) {
      console.error(`[perceived-reality] Flag save failed:`, e);
      continue;
    }
    const id = `${doc.parent.id}.${doc.documentName}`;
    if (!batches.has(id)) batches.set(id, { scene: doc.parent, name: doc.documentName, updates: [] });
    batches.get(id).updates.push({ _id: doc.id, [key]: groups });
  }
  for (const { scene, name, updates } of batches.values()) {
    try {
      await scene.updateEmbeddedDocuments(name, updates, { render: false });
    } catch(e) {
      console.error(`[perceived-reality] Flag save failed:`, e);
    }
  }

  canvas.perception?.update({ refreshVision: true });
  for (const name of ["prRefreshTilePerception", "prRefreshLightPerception", "prRefreshTokenPerception", "prRefreshWallPerception"]) {
    prRequestRefresh(name);
  }
};

window.prCommitTokenLight = async function(changes) {
  const scope = `flags.${PR_MODULE_ID}`;
  const batches = new Map();
  for (const { doc, own, groups } of changes) {
    const data = { [`${scope}.${PR_FLAG_LIGHT_OWN}`]: !!own };
    if (Array.isArray(groups)) data[`${scope}.${PR_FLAG_LIGHT_GROUPS}`] = groups;
    if (doc.parent?.documentName !== "Scene") {
      try {
        await doc.update(data, { render: false });
      } catch(e) {
        console.error(`[perceived-reality] Flag save failed:`, e);
      }
      continue;
    }
    if (!batches.has(doc.parent.id)) batches.set(doc.parent.id, { scene: doc.parent, updates: [] });
    batches.get(doc.parent.id).updates.push({ _id: doc.id, ...data });
  }
  for (const { scene, updates } of batches.values()) {
    try {
      await scene.updateEmbeddedDocuments("Token", updates, { render: false });
    } catch(e) {
      console.error(`[perceived-reality] Flag save failed:`, e);
    }
  }
  prRequestRefresh("prRefreshTokenPerception");
};

function _prSyncOpenSections(doc, change, apps) {
  if (!change?.flags?.[PR_MODULE_ID]) return;
  const groups = doc.getFlag(PR_MODULE_ID, PR_FLAG_PERCEPTION_GROUPS) ?? [];
  for (const app of apps) {
    const root = app.element instanceof HTMLElement ? app.element : app.element?.[0];
    root?.querySelectorAll("input[data-pr-group]").forEach(input => {
      if (Number(input.closest(".pr-vision-fieldset")?.dataset.prSaving) > 0) return;
      input.checked = groups.includes(input.dataset.prGroup);
    });
    const light = root?.querySelector(".pr-token-light-section");
    if (light && !(Number(light.dataset.prSaving) > 0)) _prShowLight(light, prTokenLightOwn(doc), prTokenLightGroups(doc));
    const looks = root?.querySelector(".pr-token-disguise-section");
    if (looks && !(Number(looks.dataset.prSaving) > 0) && looks.dataset.prState !== _prStableJson(doc.getFlag(PR_MODULE_ID, PR_FLAG_DISGUISES) ?? {})) _prInjectDisguiseSection(app, root, doc);
  }
}

for (const hook of ["updateToken", "updateTile", "updateAmbientLight", "updateWall"]) {
  Hooks.on(hook, (doc, change) => _prSyncOpenSections(doc, change, Object.values(doc.apps ?? {})));
}
Hooks.on("updateActor", (actor, change) => {
  if (!change?.prototypeToken || !actor.prototypeToken) return;
  _prSyncOpenSections(actor.prototypeToken, change.prototypeToken, Object.values(actor.apps ?? {}).filter(app => app.isPrototype));
});

function _prMkEl(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function _prInjectDisguiseSection(app, el, doc) {
  const appEl = app?.element;
  const root = appEl instanceof HTMLElement ? appEl
    : (appEl && appEl[0] instanceof HTMLElement) ? appEl[0]
    : el;

  const existing = root.querySelector(".pr-token-disguise-section");
  const openGroupIds = new Set();
  if (existing) {
    existing.querySelectorAll(".pr-disguise-group-row.open").forEach(row => {
      if (row.dataset.prGroup) openGroupIds.add(row.dataset.prGroup);
    });
    existing.remove();
  }

  const sightField = el.querySelector('[name="sight.visionMode"], [name="sight.range"], [name="sight.angle"]');
  if (!sightField) return;

  const disguises = foundry.utils.deepClone(doc.getFlag(PR_MODULE_ID, PR_FLAG_DISGUISES) ?? {});

  const fieldset = _prMkEl("fieldset", "pr-token-disguise-section pr-vision-fieldset");
  fieldset.dataset.prState = _prStableJson(disguises);
  fieldset.appendChild(_prMkEl("legend", "", game.i18n.localize("perceived-reality.Disguise.SectionLabel")));
  fieldset.appendChild(_prMkEl("p", "notes pr-vision-hint", game.i18n.localize("perceived-reality.Disguise.SectionHint")));

  const list = _prMkEl("div", "pr-disguise-groups");
  fieldset.appendChild(list);
  const resync = () => {
    const live = _prConfigDoc(app) ?? doc;
    if (fieldset.dataset.prState !== _prStableJson(live.getFlag(PR_MODULE_ID, PR_FLAG_DISGUISES) ?? {})) _prInjectDisguiseSection(app, el, live);
  };
  for (const group of PR_PERCEPTION_GROUPS) {
    const row = _prBuildDisguiseGroupRow(doc, group, disguises, resync);
    row.dataset.prGroup = group.id;
    if (openGroupIds.has(group.id)) row.classList.add("open");
    list.appendChild(row);
  }

  const target =
    sightField.closest("section.tab") ??
    sightField.closest("div.tab") ??
    sightField.closest("[data-application-part]") ??
    sightField.closest("fieldset") ??
    sightField.closest("form") ??
    el;
  target.appendChild(fieldset);

  requestAnimationFrame(() => {
    app?.setPosition?.({ height: "auto" });
  });
}

function _prInjectLightSection(app, el, doc) {
  const root = _prAppRoot(app) ?? el;
  if (root.querySelector(".pr-token-light-section")) return;
  const tab = el.querySelector('[name="light.dim"], [name="prototypeToken.light.dim"]')?.closest(".tab");
  if (!tab) return;
  const loc = key => game.i18n.localize(`perceived-reality.TokenConfig.${key}`);

  const section = _prMkEl("fieldset", "pr-token-light-section pr-vision-fieldset");
  section.appendChild(_prMkEl("legend", "", loc("LightSectionLabel")));
  section.appendChild(_prMkEl("p", "notes pr-vision-hint", loc("LightSectionHint")));

  const same = _prMkEl("div", "form-group pr-light-same");
  const sameId = `${app.id}-pr-light-same`;
  const sameLabel = _prMkEl("label", "", loc("LightSame"));
  sameLabel.htmlFor = sameId;
  const fields = _prMkEl("div", "form-fields");
  const sameInput = document.createElement("input");
  sameInput.type = "checkbox";
  sameInput.id = sameId;
  sameInput.dataset.prLightSame = "1";
  fields.appendChild(sameInput);
  same.append(sameLabel, fields, _prMkEl("p", "hint", loc("LightSameHint")));
  section.appendChild(same);

  const header = _prMkEl("div", "pr-vision-header");
  header.append(_prMkEl("span", "pr-vision-col-group", loc("ColumnGroup")), _prMkEl("span", "pr-vision-col-enabled", loc("ColumnEnabled")));
  section.appendChild(header);
  for (const group of PR_PERCEPTION_GROUPS) {
    const label = prGetGroupLabel(group.id);
    const id = `${app.id}-pr-light-${group.id}`;
    const row = _prMkEl("div", "pr-vision-row");
    const icon = document.createElement("img");
    icon.src = group.icon;
    icon.className = "pr-vision-icon";
    icon.title = label;
    icon.alt = "";
    const text = _prMkEl("label", "pr-vision-label", label);
    text.htmlFor = id;
    const input = document.createElement("input");
    input.type = "checkbox";
    input.id = id;
    input.dataset.prLightGroup = group.id;
    row.append(icon, text, input);
    section.appendChild(row);
  }

  tab.prepend(section);
  _prShowLight(section, prTokenLightOwn(doc), prTokenLightGroups(doc));

  const resync = () => {
    const live = _prConfigDoc(app) ?? doc;
    _prShowLight(section, prTokenLightOwn(live), prTokenLightGroups(live));
  };
  sameInput.addEventListener("change", () => {
    const type = sameInput.checked ? "same" : "own";
    const now = prTokenLightState(_prConfigDoc(app) ?? doc);
    const next = prNextTokenLight(now, { type });
    _prShowLight(section, next.own, next.own ? next.groups : now.token);
    _prSaving(section, () => {
      const live = _prConfigDoc(app) ?? doc;
      return prCommitTokenLight([{ doc: live, ...prNextTokenLight(prTokenLightState(live), { type }) }]);
    }, resync);
  });
  section.querySelectorAll("[data-pr-light-group]").forEach(input => {
    input.addEventListener("change", () => {
      const groups = [...section.querySelectorAll("[data-pr-light-group]:checked")].map(box => box.dataset.prLightGroup);
      _prSaving(section, () => prCommitTokenLight([{ doc: _prConfigDoc(app) ?? doc, own: true, groups }]), resync);
    });
  });
}

function _prShowLight(section, own, groups) {
  section.classList.toggle("pr-light-following", !own);
  section.querySelector("[data-pr-light-same]").checked = !own;
  for (const input of section.querySelectorAll("[data-pr-light-group]")) {
    input.checked = groups.includes(input.dataset.prLightGroup);
    input.disabled = !own;
  }
}

function _prBuildDisguiseGroupRow(doc, group, disguises, resync) {
  const row = _prMkEl("div", "pr-disguise-group-row");

  const head = _prMkEl("div", "pr-disguise-group-head");
  const icon = document.createElement("img");
  icon.src = group.icon;
  icon.className = "pr-vision-icon";
  icon.alt = "";
  head.appendChild(icon);
  head.appendChild(_prMkEl("span", "pr-disguise-group-name", prGetGroupLabel(group.id)));
  const status = _prMkEl("span", "pr-disguise-status");
  head.appendChild(status);
  head.appendChild(_prMkEl("i", "fa-solid fa-chevron-right pr-disguise-caret"));
  row.appendChild(head);
  head.addEventListener("click", () => row.classList.toggle("open"));

  const editor = _prMkEl("div", "pr-disguise-editor");
  row.appendChild(editor);

  async function save(next) {
    try {
      if (next === null) {
        await doc.update(prUnsetKey(`flags.${PR_MODULE_ID}.${PR_FLAG_DISGUISES}`, group.id), { render: false });
      } else {
        await doc.update({ [`flags.${PR_MODULE_ID}.${PR_FLAG_DISGUISES}.${group.id}`]: next }, { render: false });
      }
    } catch (err) {
      console.error("[perceived-reality] disguise save failed:", err);
    }
  }

  async function writeEntry(next) {
    const section = row.closest(".pr-token-disguise-section");
    if (!section) return save(next);
    const state = JSON.parse(section.dataset.prState || "{}");
    if (next === null) delete state[group.id];
    else state[group.id] = next;
    section.dataset.prState = _prStableJson(state);
    await _prSaving(section, () => save(next), resync);
  }

  function setStatus(entry) {
    const key = !entry?.img ? "GroupNotSet" : entry.enabled ? "GroupSet" : "GroupOff";
    status.textContent = game.i18n.localize(`perceived-reality.Disguise.${key}`);
    status.classList.toggle("set", key === "GroupSet");
  }

  function renderEditor(currentEntry) {
    editor.innerHTML = "";
    setStatus(currentEntry);

    const picker = prBuildActorPicker({
      initialImg: currentEntry?.img,
      initialName: currentEntry?.name,
      onPick: async (picked) => {
        const next = Object.assign({ enabled: true, hideNameplate: false, disposition: "" }, currentEntry, {
          enabled: true, img: picked.img, name: picked.name
        });
        await writeEntry(next);
        disguises[group.id] = next;
        renderEditor(next);
      },
      onClear: async () => {
        if (!currentEntry?.img) return;
        await writeEntry(null);
        delete disguises[group.id];
        renderEditor(null);
      }
    });
    editor.appendChild(picker);

    if (!currentEntry?.img) return;

    const toggleLabel = document.createElement("label");
    toggleLabel.className = "pr-disguise-opt-row";
    toggleLabel.title = game.i18n.localize("perceived-reality.Disguise.ToggleLabel");
    const toggleInput = document.createElement("input");
    toggleInput.type = "checkbox";
    toggleInput.checked = currentEntry.enabled !== false;
    toggleLabel.appendChild(toggleInput);
    toggleLabel.appendChild(_prMkEl("span", "", game.i18n.localize("perceived-reality.Disguise.Enabled")));
    toggleInput.addEventListener("change", async () => {
      const next = Object.assign({}, currentEntry, { enabled: toggleInput.checked });
      currentEntry = next;
      setStatus(next);
      await writeEntry(next);
      disguises[group.id] = next;
    });
    editor.appendChild(toggleLabel);

    const hideRow = document.createElement("label");
    hideRow.className = "pr-disguise-opt-row";
    const hideInput = document.createElement("input");
    hideInput.type = "checkbox";
    hideInput.checked = !!currentEntry.hideNameplate;
    hideRow.appendChild(hideInput);
    hideRow.appendChild(_prMkEl("span", "", game.i18n.localize("perceived-reality.Disguise.HideNameplate")));
    hideInput.addEventListener("change", async () => {
      const next = Object.assign({}, currentEntry, { hideNameplate: hideInput.checked });
      currentEntry = next;
      await writeEntry(next);
      disguises[group.id] = next;
    });
    editor.appendChild(hideRow);
    editor.appendChild(_prMkEl("p", "pr-disguise-hint-small", game.i18n.localize("perceived-reality.Disguise.HideNameplateHint")));

    const dispRow = document.createElement("label");
    dispRow.className = "pr-disguise-opt-row";
    const dispCheck = document.createElement("input");
    dispCheck.type = "checkbox";
    dispCheck.checked = !!currentEntry.disposition;
    dispRow.appendChild(dispCheck);
    dispRow.appendChild(_prMkEl("span", "", game.i18n.localize("perceived-reality.Disguise.ShowAsDisposition")));
    const dispSelect = document.createElement("select");
    for (const key of PR_DISPOSITION_KEYS) {
      const opt = document.createElement("option");
      opt.value = key;
      opt.textContent = prDispositionLabel(key);
      if (currentEntry.disposition === key) opt.selected = true;
      dispSelect.appendChild(opt);
    }
    dispSelect.disabled = !dispCheck.checked;
    dispRow.appendChild(dispSelect);
    const swatch = _prMkEl("span", "disp-swatch");
    dispRow.appendChild(swatch);

    function syncSwatch() {
      const color = CONFIG.Canvas.dispositionColors[dispSelect.value];
      swatch.style.background = color !== undefined ? "#" + color.toString(16).padStart(6, "0") : "transparent";
    }
    syncSwatch();

    async function commitDisposition() {
      const next = Object.assign({}, currentEntry, { disposition: dispCheck.checked ? dispSelect.value : "" });
      currentEntry = next;
      await writeEntry(next);
      disguises[group.id] = next;
    }
    dispCheck.addEventListener("change", () => { dispSelect.disabled = !dispCheck.checked; commitDisposition(); });
    dispSelect.addEventListener("change", () => { syncSwatch(); if (dispCheck.checked) commitDisposition(); });

    editor.appendChild(dispRow);
  }

  const initial = disguises[group.id] ?? null;
  renderEditor(initial);
  if (initial?.img) row.classList.add("open");

  return row;
}
