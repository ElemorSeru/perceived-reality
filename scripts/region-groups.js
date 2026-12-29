const PR_REGION_EXIT_EVENTS = new Set(["tokenExit", "tokenMoveOut", "tokenAnimateOut"]);
const PR_REGION_NO_GROUPS = new Set(["defineSurface"]);
const PR_REGION_TERRAIN_TYPES = new Set(["modifyMovementCost", "dnd5e.difficultTerrain"]);
const PR_REGION_ONE_OUTCOME = new Set(["teleportToken", "changeLevel", "adjustDarknessLevel", "suppressWeather", ...PR_REGION_TERRAIN_TYPES]);
const PR_REGION_VIEW_TYPES = new Set(["adjustDarknessLevel", "suppressWeather"]);
const _prRegionLetIn = new Map();

window.prBehaviorGroups = function(behavior) {
  const groups = behavior?.getFlag?.(PR_MODULE_ID, PR_FLAG_PERCEPTION_GROUPS);
  return Array.isArray(groups) ? groups : [];
};

function _prRegionLetInSet(behavior) {
  let set = _prRegionLetIn.get(behavior.uuid);
  if (!set) _prRegionLetIn.set(behavior.uuid, set = new Set());
  return set;
}

window.prRegionTokenAllowed = function(behavior, event) {
  const token = event?.data?.token;
  if (!token || PR_REGION_NO_GROUPS.has(behavior.type)) return true;
  const groups = prBehaviorGroups(behavior);
  if (!groups.length) return true;
  const tokenGroups = prGroupsForTokenDoc(token);
  const matches = groups.some(g => tokenGroups.has(g));
  const letIn = _prRegionLetInSet(behavior);
  if (PR_REGION_EXIT_EVENTS.has(event.name)) {
    if (behavior.type === "applyActiveEffect") return true;
    return matches || letIn.has(token.uuid);
  }
  if (matches) letIn.add(token.uuid);
  else if (event.name === "tokenEnter") letIn.delete(token.uuid);
  return matches;
};

// wrap after init so PF2e has replaced documentClass
Hooks.once("setup", () => {
  const proto = CONFIG.RegionBehavior?.documentClass?.prototype;
  if (typeof proto?._handleRegionEvent !== "function" || proto._prGroupsWrapped) return;
  const original = proto._handleRegionEvent;
  proto._handleRegionEvent = async function(event) {
    if (!prRegionTokenAllowed(this, event) || !prRegionViewEvent(this, event)) return;
    return original.call(this, event);
  };
  proto._prGroupsWrapped = true;
});

// dnd5e overrides _getTerrainEffects. PF2e inherits it from a replaced class
Hooks.once("setup", () => {
  for (const model of Object.values(CONFIG.RegionBehavior?.dataModels ?? {})) {
    let proto = model?.prototype;
    while (proto && !Object.hasOwn(proto, "_getTerrainEffects")) proto = Object.getPrototypeOf(proto);
    if (!proto || Object.hasOwn(proto, "_prTerrainWrapped")) continue;
    const original = proto._getTerrainEffects;
    proto._getTerrainEffects = function(token, ...rest) {
      const groups = prBehaviorGroups(this.parent);
      if (groups.length && !groups.some(id => prGroupsForTokenDoc(token).has(id))) return [];
      return original.call(this, token, ...rest);
    };
    proto._prTerrainWrapped = true;
  }
});

Hooks.on("deleteRegionBehavior", behavior => _prRegionLetIn.delete(behavior.uuid));
Hooks.on("deleteToken", token => {
  for (const set of _prRegionLetIn.values()) set.delete(token.uuid);
});

function _prGroupList(ids) {
  return ids.map(id => {
    const custom = game.settings.get(PR_MODULE_ID, `label.${id}`)?.trim();
    return custom || game.i18n.format("perceived-reality.RegionBehaviorConfig.GroupShort", { letter: id.slice(-1).toUpperCase() });
  }).reduce((text, name, i, all) => !i ? name
    : text + (i === all.length - 1 ? ` ${game.i18n.localize("perceived-reality.RegionBehaviorConfig.Or")} ` : ", ") + name, "");
}

function _prBehaviorOverlapLine(behavior, other) {
  const mine = prBehaviorGroups(behavior);
  const theirs = prBehaviorGroups(other);
  const name = other.name || game.i18n.localize(CONFIG.RegionBehavior.typeLabels?.[other.type] ?? other.type);
  const key = "perceived-reality.RegionBehaviorConfig";
  if (!mine.length && !theirs.length) return game.i18n.format(`${key}.OverlapEveryone`, { name });
  if (!mine.length || !theirs.length) return game.i18n.format(`${key}.OverlapGroups`, { groups: _prGroupList(mine.length ? mine : theirs), name });
  const shared = mine.filter(g => theirs.includes(g));
  if (shared.length) return game.i18n.format(`${key}.OverlapGroups`, { groups: _prGroupList(shared), name });
  return game.i18n.format(`${key}.OverlapBoth`, { mine: _prGroupList(mine), theirs: _prGroupList(theirs), name });
}

window.prBehaviorOverlaps = function(behavior) {
  if (!PR_REGION_ONE_OUTCOME.has(behavior.type) || behavior.disabled) return [];
  const region = behavior.parent;
  return [...(region?.behaviors ?? [])]
    .filter(other => other !== behavior && other.type === behavior.type && !other.disabled)
    .map(other => _prBehaviorOverlapLine(behavior, other));
};

function _prRenderOverlapWarning(section, behavior) {
  const box = section.querySelector(".pr-region-warning");
  if (!box) return;
  const lines = prBehaviorOverlaps(behavior);
  box.replaceChildren(...lines.map(line => {
    const p = _prMkEl("p", "pr-region-warning-line");
    const icon = _prMkEl("i", "fa-solid fa-triangle-exclamation");
    p.append(icon, " ", line);
    return p;
  }));
  box.hidden = !lines.length;
}

function _prInjectBehaviorSection(app, el, behavior) {
  if (el.querySelector(".pr-region-behavior-section")) return;
  const anchor = el.querySelector('[name="disabled"]')?.closest("fieldset");
  if (!anchor) return;
  const key = "perceived-reality.RegionBehaviorConfig";
  const section = _prMkEl("fieldset", "pr-region-behavior-section pr-vision-fieldset");
  section.append(_prMkEl("legend", null, game.i18n.localize(`${key}.SectionLabel`)));

  if (PR_REGION_NO_GROUPS.has(behavior.type)) {
    section.append(_prMkEl("p", "notes pr-vision-hint", game.i18n.localize(`${key}.NoGroupsHint`)));
    anchor.after(section);
    return;
  }

  const hint = PR_REGION_VIEW_TYPES.has(behavior.type) ? "SectionHintView"
    : PR_REGION_TERRAIN_TYPES.has(behavior.type) ? "SectionHintTerrain" : "SectionHint";
  section.append(_prMkEl("p", "notes pr-vision-hint", game.i18n.localize(`${key}.${hint}`)));
  const warning = _prMkEl("div", "pr-region-warning");
  warning.hidden = true;
  section.append(warning);

  const header = _prMkEl("div", "pr-vision-header");
  header.append(
    _prMkEl("span", "pr-vision-col-group", game.i18n.localize("perceived-reality.TokenConfig.ColumnGroup")),
    _prMkEl("span", "pr-vision-col-enabled", game.i18n.localize("perceived-reality.TokenConfig.ColumnEnabled"))
  );
  section.append(header);

  const current = prBehaviorGroups(behavior);
  for (const group of PR_PERCEPTION_GROUPS) {
    const row = _prMkEl("div", "pr-vision-row");
    const img = _prMkEl("img", "pr-vision-icon");
    img.src = group.icon;
    img.alt = "";
    const id = `pr-${behavior.id}-${group.id}`;
    const label = _prMkEl("label", "pr-vision-label", prGetGroupLabel(group.id));
    label.htmlFor = id;
    const input = document.createElement("input");
    input.type = "checkbox";
    input.id = id;
    input.dataset.prGroup = group.id;
    input.checked = current.includes(group.id);
    input.addEventListener("change", () => _prSaving(section, () => _prWriteGroupFlag(section, behavior), () => _prRefreshRegionSheets(behavior.parent)));
    row.append(img, label, input);
    section.append(row);
  }

  anchor.after(section);
  _prRenderOverlapWarning(section, behavior);
  requestAnimationFrame(() => app?.setPosition?.({ height: "auto" }));
}

Hooks.on("renderRegionBehaviorConfig", (app, html) => {
  if (!game.user.isGM) return;
  const behavior = app.document;
  if (!behavior?.id) return;
  _prTrackScroll(app);
  _prInjectBehaviorSection(app, _prConfigEl(html), behavior);
  _prRestoreScroll(app);
});

function _prRefreshRegionSheets(region) {
  for (const behavior of region?.behaviors ?? []) {
    for (const app of Object.values(behavior.apps ?? {})) {
      const root = _prAppRoot(app);
      const section = root?.querySelector(".pr-region-behavior-section");
      if (!section || Number(section.dataset.prSaving) > 0) continue;
      const groups = prBehaviorGroups(behavior);
      section.querySelectorAll("input[data-pr-group]").forEach(input => {
        input.checked = groups.includes(input.dataset.prGroup);
      });
      _prRenderOverlapWarning(section, behavior);
    }
  }
}

Hooks.on("updateRegionBehavior", behavior => _prRefreshRegionSheets(behavior.parent));
Hooks.on("createRegionBehavior", behavior => _prRefreshRegionSheets(behavior.parent));
Hooks.on("deleteRegionBehavior", behavior => _prRefreshRegionSheets(behavior.parent));
