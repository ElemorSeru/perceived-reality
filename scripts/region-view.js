const _prRegionApplied = new Set();
const _prRegionTouched = new Set();

function _prRegionViewAllowed(behavior) {
  return prPerceives(prPerceptionView(), prBehaviorGroups(behavior));
}

function _prRegionUsesStatus(behavior) {
  return !!behavior.system?.constructor?.events?.behaviorStatus;
}

window.prRegionViewEvent = function(behavior, event) {
  if (!PR_REGION_VIEW_TYPES.has(behavior.type)) return true;
  let viewed = null;
  if (event.name === "behaviorViewed") viewed = true;
  else if (event.name === "behaviorUnviewed") viewed = false;
  else if (event.name === "behaviorStatus" && _prRegionUsesStatus(behavior) && typeof event.data?.viewed === "boolean") viewed = event.data.viewed;
  if (viewed === true) {
    if (!_prRegionViewAllowed(behavior)) return false;
    _prRegionApplied.add(behavior.uuid);
    return true;
  }
  // unviewing assumes this client created the meshes
  if (viewed === false) return _prRegionApplied.delete(behavior.uuid);
  if (event.name === "regionBoundary" || event.name === "regionAnimation") return _prRegionApplied.has(behavior.uuid);
  return true;
};

function _prRegionResyncView(behavior) {
  const want = _prRegionViewAllowed(behavior);
  if (want === _prRegionApplied.has(behavior.uuid)) return;
  const status = _prRegionUsesStatus(behavior);
  behavior._handleRegionEvent({
    name: status ? "behaviorStatus" : want ? "behaviorViewed" : "behaviorUnviewed",
    data: status ? { active: true, viewed: want } : {},
    region: behavior.parent,
    user: game.user
  });
}

window.prRefreshRegionPerception = function() {
  if (!canvas?.ready || !canvas.scene) return;
  for (const region of canvas.scene.regions) {
    for (const behavior of region.behaviors) {
      if (PR_REGION_VIEW_TYPES.has(behavior.type) && behavior.viewed) _prRegionResyncView(behavior);
    }
    region.object?.renderFlags.set({ refreshState: true });
  }
};

// core updates viewed darkness meshes this client may have skipped
Hooks.once("setup", () => {
  const proto = CONFIG.RegionBehavior?.dataModels?.adjustDarknessLevel?.prototype;
  if (!proto || !Object.hasOwn(proto, "_onUpdate") || Object.hasOwn(proto, "_prViewWrapped")) return;
  const original = proto._onUpdate;
  const inherited = Object.getPrototypeOf(proto)._onUpdate;
  proto._onUpdate = function(...args) {
    if (this.behavior?.viewed && !_prRegionApplied.has(this.behavior.uuid)) return inherited?.apply(this, args);
    return original.apply(this, args);
  };
  proto._prViewWrapped = true;
});

Hooks.on("canvasTearDown", () => {
  _prRegionApplied.clear();
  _prRegionTouched.clear();
});

// v14 draws hatching in the layer, outside the region
function _prRegionHatching(region) {
  return canvas.regions?._highlights?.children.find(mesh => mesh.region === region) ?? null;
}

function _prRegionDim(region, dim) {
  region.alpha = dim ? PR_GM_DIM_ALPHA : 1;
  const hatching = _prRegionHatching(region);
  if (!hatching) return;
  hatching._prAlpha ??= hatching.alpha;
  hatching.alpha = hatching._prAlpha * (dim ? PR_GM_DIM_ALPHA : 1);
}

Hooks.on("refreshRegion", region => {
  const groups = region.document.getFlag(PR_MODULE_ID, PR_FLAG_PERCEPTION_GROUPS);
  if (!groups?.length || canvas.regions?.active) {
    if (_prRegionTouched.delete(region.id)) _prRegionDim(region, false);
    return;
  }
  if (!region.visible) return;
  _prRegionTouched.add(region.id);
  const view = prPerceptionView();
  const matches = prPerceives(view, groups);
  _prRegionDim(region, view.preview && !matches);
  if (view.preview || matches) return;
  region.visible = false;
  const hatching = _prRegionHatching(region);
  if (hatching) hatching.visible = false;
});

Hooks.on("prPerceptionViewChanged", () => prRequestRefresh("prRefreshRegionPerception"));
Hooks.on("controlToken", () => prRequestRefresh("prRefreshRegionPerception"));
Hooks.on("canvasReady", () => prRequestRefresh("prRefreshRegionPerception"));
Hooks.on("updateToken", (_doc, change) => {
  if (change.detectionModes || change.flags?.[PR_MODULE_ID]) prRequestRefresh("prRefreshRegionPerception");
});
Hooks.on("updateRegionBehavior", (_behavior, change) => {
  if (change.flags?.[PR_MODULE_ID]) prRequestRefresh("prRefreshRegionPerception");
});
Hooks.on("updateRegion", (_region, change) => {
  if (change.flags?.[PR_MODULE_ID]) prRequestRefresh("prRefreshRegionPerception");
});
