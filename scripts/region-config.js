function _prRegionEscape(text) {
  return String(text).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function _prRegionWarningIcon(behavior) {
  const lines = prBehaviorOverlaps(behavior);
  if (!lines.length) return null;
  const icon = _prMkEl("i", "fa-solid fa-triangle-exclamation pr-region-warn");
  icon.dataset.tooltip = lines.map(_prRegionEscape).join("<br>");
  return icon;
}

function _prRegionChips(behavior) {
  const key = "perceived-reality.RegionConfig";
  const span = _prMkEl("span", "pr-region-chips");
  if (PR_REGION_NO_GROUPS.has(behavior.type)) {
    span.append(_prMkEl("span", "pr-region-na", game.i18n.localize(`${key}.NoGroups`)));
    return span;
  }
  const warn = _prRegionWarningIcon(behavior);
  if (warn) span.append(warn);
  if (PR_REGION_VIEW_TYPES.has(behavior.type)) {
    const eye = _prMkEl("i", "fa-solid fa-eye pr-region-view");
    eye.dataset.tooltip = game.i18n.localize(`${key}.ViewTooltip`);
    span.append(eye);
  }
  const groups = prBehaviorGroups(behavior);
  if (!groups.length) span.append(_prMkEl("span", "pr-region-everyone", game.i18n.localize(`${key}.Everyone`)));
  for (const id of groups) {
    const group = PR_PERCEPTION_GROUPS.find(g => g.id === id);
    if (!group) continue;
    const img = _prMkEl("img", "pr-region-chip");
    img.src = group.icon;
    img.alt = "";
    img.dataset.tooltip = _prRegionEscape(prGetGroupLabel(id));
    span.append(img);
  }
  return span;
}

function _prRegionMatrixRow(behavior) {
  const key = "perceived-reality.RegionConfig";
  const row = _prMkEl("div", "pr-region-matrix-row");
  row.dataset.behaviorId = behavior.id;
  const name = _prMkEl("div", "pr-region-matrix-name");
  const warn = _prRegionWarningIcon(behavior);
  if (warn) name.append(warn);
  name.append(behavior.name || game.i18n.localize(CONFIG.RegionBehavior.typeLabels?.[behavior.type] ?? behavior.type));
  row.append(name);

  if (PR_REGION_NO_GROUPS.has(behavior.type)) {
    name.append(_prMkEl("small", null, game.i18n.localize(`${key}.NoGroups`)));
    row.append(_prMkEl("div", "pr-region-matrix-na", game.i18n.localize(`${key}.SameForEveryone`)));
    return row;
  }
  const sub = PR_REGION_VIEW_TYPES.has(behavior.type) ? "SubView" : PR_REGION_TERRAIN_TYPES.has(behavior.type) ? "SubTerrain" : "SubToken";
  name.append(_prMkEl("small", null, game.i18n.localize(`${key}.${sub}`)));

  _prRegionMatrixBoxes(row, behavior, prBehaviorGroups(behavior));
  return row;
}

function _prRegionMatrixBoxes(row, doc, groups) {
  const box = (id, checked) => {
    const cell = _prMkEl("div", "pr-region-matrix-cell");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = checked;
    input.dataset.prMatrixGroup = id;
    input.addEventListener("change", () => _prRegionMatrixChange(row, doc, id, input));
    cell.append(input);
    return cell;
  };
  row.append(box("all", !groups.length));
  for (const group of PR_PERCEPTION_GROUPS) row.append(box(group.id, groups.includes(group.id)));
}

function _prRegionOutlineRow(region) {
  const key = "perceived-reality.RegionConfig";
  const row = _prMkEl("div", "pr-region-matrix-row pr-region-matrix-outline");
  row.dataset.outline = region.id;
  const name = _prMkEl("div", "pr-region-matrix-name", game.i18n.localize(`${key}.Outline`));
  name.append(_prMkEl("small", null, game.i18n.localize(`${key}.SubOutline`)));
  row.append(name);
  const groups = region.getFlag(PR_MODULE_ID, PR_FLAG_PERCEPTION_GROUPS);
  _prRegionMatrixBoxes(row, region, Array.isArray(groups) ? groups : []);
  return row;
}

function _prRegionMatrixChange(row, doc, id, input) {
  const boxes = [...row.querySelectorAll("input[data-pr-matrix-group]")];
  const all = boxes.find(box => box.dataset.prMatrixGroup === "all");
  if (id === "all") {
    if (!input.checked) { input.checked = true; return; }
    for (const box of boxes) box.checked = box === all;
  }
  const groups = boxes.filter(box => box !== all && box.checked).map(box => box.dataset.prMatrixGroup);
  all.checked = !groups.length;
  const region = doc.documentName === "Region" ? doc : doc.parent;
  return _prSaving(row.closest(".pr-region-groups-section"), () => prCommitSeenByGroups([{ doc, groups }]), () => _prRefreshRegionConfig(region));
}

function _prRegionMatrix(region) {
  const key = "perceived-reality.RegionConfig";
  const section = _prMkEl("fieldset", "pr-region-groups-section pr-vision-fieldset");
  section.append(_prMkEl("legend", null, game.i18n.localize(`${key}.SectionLabel`)));
  section.append(_prMkEl("p", "notes pr-vision-hint", game.i18n.localize(`${key}.SectionHint`)));
  const grid = _prMkEl("div", "pr-region-matrix");
  const head = _prMkEl("div", "pr-region-matrix-row pr-region-matrix-head");
  head.append(_prMkEl("div", "pr-region-matrix-name", game.i18n.localize(`${key}.ColumnBehavior`)));
  const every = _prMkEl("div", "pr-region-matrix-cell");
  const everyIcon = _prMkEl("i", "fa-solid fa-users");
  everyIcon.dataset.tooltip = game.i18n.localize(`${key}.Everyone`);
  every.append(everyIcon);
  head.append(every);
  for (const group of PR_PERCEPTION_GROUPS) {
    const cell = _prMkEl("div", "pr-region-matrix-cell");
    const img = _prMkEl("img", "pr-region-chip");
    img.src = group.icon;
    img.alt = "";
    img.dataset.tooltip = _prRegionEscape(prGetGroupLabel(group.id));
    cell.append(img);
    head.append(cell);
  }
  grid.append(head);
  const behaviors = [...region.behaviors].sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || a.name.localeCompare(b.name));
  for (const behavior of behaviors) grid.append(_prRegionMatrixRow(behavior));
  grid.append(_prRegionOutlineRow(region));
  section.append(grid);
  return section;
}

function _prInjectRegionConfig(app, root) {
  const region = app.document;
  const tab = root?.querySelector('.tab[data-tab="behaviors"]');
  const list = tab?.querySelector(".standard-form.scrollable");
  if (!list || Number(tab.querySelector(".pr-region-groups-section")?.dataset.prSaving) > 0) return;
  const top = list.scrollTop;
  tab.querySelectorAll(".pr-region-chips, .pr-region-groups-section").forEach(el => el.remove());
  for (const row of list.querySelectorAll("fieldset.region-behavior[data-behavior-id]")) {
    const behavior = region.behaviors.get(row.dataset.behaviorId);
    if (behavior) row.insertBefore(_prRegionChips(behavior), row.querySelector(".region-element-controls"));
  }
  list.append(_prRegionMatrix(region));
  const target = app._prRegionScroll ?? top;
  app._prRegionRestoring = true;
  const apply = () => { if (list.isConnected) list.scrollTop = target; };
  apply();
  requestAnimationFrame(() => requestAnimationFrame(() => { apply(); app._prRegionRestoring = false; }));
  if (!list.dataset.prScroll) {
    list.dataset.prScroll = "1";
    list.addEventListener("scroll", () => { if (!app._prRegionRestoring) app._prRegionScroll = list.scrollTop; });
  }
}

Hooks.on("renderRegionConfig", (app, html) => {
  if (!game.user.isGM || !app.document?.id) return;
  _prInjectRegionConfig(app, _prConfigEl(html));
});

function _prRefreshRegionConfig(region) {
  for (const app of Object.values(region?.apps ?? {})) {
    if (app.document !== region) continue;
    _prInjectRegionConfig(app, _prAppRoot(app));
  }
}

Hooks.on("updateRegion", (region, change) => {
  if (change.flags?.[PR_MODULE_ID]) _prRefreshRegionConfig(region);
});

for (const hook of ["updateRegionBehavior", "createRegionBehavior", "deleteRegionBehavior"]) {
  Hooks.on(hook, behavior => _prRefreshRegionConfig(behavior.parent));
}

Hooks.on("closeRegionConfig", app => { delete app._prRegionScroll; });
