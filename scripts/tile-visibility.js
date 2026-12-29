let _prTileView = null;
const _prTileTouched = new Set();
const _prTileMuted = new Set();

window.prRefreshTilePerception = function() {
  if (!canvas?.scene) return;

  _prTileView = prPerceptionView();

  for (const tile of canvas.tiles?.placeables ?? []) {
    const groups = tile.document.getFlag(PR_MODULE_ID, PR_FLAG_PERCEPTION_GROUPS);
    if (!groups?.length && !_prTileTouched.has(tile.id)) continue;
    tile.renderFlags?.set({ refreshState: true });
  }
};

function _prTileUnheard(tile) {
  const groups = tile.document.getFlag(PR_MODULE_ID, PR_FLAG_PERCEPTION_GROUPS);
  if (!groups?.length) return false;
  const view = _prTileView ?? (_prTileView = prPerceptionView());
  return !view.isGM && !prPerceives(view, groups);
}

function _prTileSyncSound(tile) {
  if (_prTileUnheard(tile) === _prTileMuted.has(tile.id)) return;
  _prTileMuted.delete(tile.id);
  const video = game.video?.getVideoSource?.(tile.texture);
  if (video) video.volume = tile.volume;
}

Hooks.once("setup", function() {
  const proto = CONFIG.Tile.objectClass.prototype;
  let owner = proto;
  while (owner && !Object.getOwnPropertyDescriptor(owner, "volume")) owner = Object.getPrototypeOf(owner);
  const original = owner ? Object.getOwnPropertyDescriptor(owner, "volume").get : null;
  if (typeof original !== "function") return;
  Object.defineProperty(proto, "volume", { configurable: true, get() {
    if (!_prTileUnheard(this)) return original.call(this);
    _prTileMuted.add(this.id);
    return 0;
  } });
});

Hooks.on("refreshTile", function(tile) {
  const tileGroups = tile.document.getFlag(PR_MODULE_ID, PR_FLAG_PERCEPTION_GROUPS);
  const baseVisible = tile.visible;
  _prTileSyncSound(tile);

  if (!tileGroups || tileGroups.length === 0) {
    if (!_prTileTouched.delete(tile.id)) return;
    const baseAlpha = tile.document.alpha ?? 1;
    tile.visible = baseVisible;
    tile.alpha = baseAlpha;
    if (tile.mesh) { tile.mesh.visible = baseVisible; tile.mesh.alpha = baseAlpha; prApplyDesaturation(tile.mesh, false); }
    if (tile.object) { tile.object.visible = baseVisible; tile.object.alpha = baseAlpha; }
    return;
  }

  _prTileTouched.add(tile.id);
  const view = _prTileView ?? (_prTileView = prPerceptionView());
  const matches = prPerceives(view, tileGroups);

  if (view.preview) {
    // GM preview mode: stay visible and dim instead of hiding what the selected token can't perceive
    const baseAlpha = tile.document.alpha ?? 1;
    const dim = tile.document.hidden || !matches;
    const alpha = dim ? Math.min(baseAlpha, PR_GM_DIM_ALPHA) : baseAlpha;
    tile.visible = baseVisible;
    tile.alpha = alpha;
    if (tile.mesh) { tile.mesh.visible = baseVisible; tile.mesh.alpha = alpha; prApplyDesaturation(tile.mesh, dim); }
    if (tile.object) { tile.object.visible = baseVisible; tile.object.alpha = alpha; }
    return;
  }

  const visible = baseVisible && matches;

  if (tile.mesh) { tile.mesh.visible = visible; prApplyDesaturation(tile.mesh, false); }
  if (tile.object) tile.object.visible = visible;
  tile.visible = visible;

  if (view.isGM) {
    const baseAlpha = tile.document.alpha ?? 1;
    tile.alpha = baseAlpha;
    if (tile.mesh) tile.mesh.alpha = baseAlpha;
    if (tile.object) tile.object.alpha = baseAlpha;
  }
});

Hooks.on("canvasReady", function() { _prTileTouched.clear(); prRefreshTilePerception(); });
Hooks.on("updateTile", function() { prRequestRefresh("prRefreshTilePerception"); });
Hooks.on("controlToken", function() { prRefreshTilePerception(); });
Hooks.on("updateToken", function(_doc, change) {
  if (change.detectionModes || change.flags?.[PR_MODULE_ID]) prRequestRefresh("prRefreshTilePerception");
});
