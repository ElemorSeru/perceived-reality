function _prWallResolveDoorControlClass() {
  return foundry.canvas?.containers?.DoorControl ?? DoorControl;
}

let _prWallViewerGroups = new Set();
let _prWallIsGM = false;
let _prWallPreview = false;
let _prWallDoorsChanged = 0;

window.prRefreshWallPerception = function() {
  if (!canvas?.scene) return;

  _prWallIsGM = game.user?.isGM ?? false;
  _prWallViewerGroups = new Set();
  _prWallPreview = false;
  _prWallDoorsChanged = 0;

  // Players keep perceiving via their own character perception group. GMs always see the real persisted door
  if (_prWallIsGM) {
    const view = prPerceptionView();
    _prWallPreview = view.preview;
    _prWallViewerGroups = view.groups ?? new Set();
    if (view.exact) _prWallIsGM = false;
  } else {
    _prWallViewerGroups = prClientPerceivedGroups();
  }

  let tagged = 0;
  for (const wall of canvas.walls?.placeables ?? []) {
    if (wall.document.getFlag(PR_MODULE_ID, PR_FLAG_PERCEPTION_GROUPS)?.length) tagged++;
    _prWallApplyDoorOverride(wall);
  }
  if (!tagged && !_prWallDoorsChanged) return;
  _prWallRefreshSight(_prWallDoorsChanged);
};

function _prWallRefreshSight(rebuild) {
  // Force recompute of document mutations to update the cached edges sight/movement
  const perceptionFlags = { refreshVision: true };
  // obsolete in v14 but still need it earlier
  if (!canvas.perception?.constructor?.RENDER_FLAGS?.refreshEdges?.deprecated) {
    perceptionFlags.refreshEdges = true;
  }
  // sight and light shapes only rebuild on initialize
  if (rebuild) Object.assign(perceptionFlags, { initializeVision: true, initializeLighting: true });
  canvas.perception?.update(perceptionFlags);
}

function _prWallHiddenDoor(wall) {
  const doc = wall.document;
  if ((doc._source?.door ?? doc.door) !== CONST.WALL_DOOR_TYPES.DOOR) return false;
  const groups = doc.getFlag(PR_MODULE_ID, PR_FLAG_PERCEPTION_GROUPS);
  if (!groups?.length || _prWallIsGM) return false;
  return !groups.some(g => _prWallViewerGroups.has(g));
}

Hooks.once("setup", function() {
  const proto = CONFIG.Wall.objectClass.prototype;
  const playSound = proto._playDoorSound;
  // core plays door sounds before the update hook
  if (typeof playSound === "function") {
    proto._playDoorSound = function(...args) {
      if (_prWallHiddenDoor(this)) return;
      return playSound.apply(this, args);
    };
  }
  // v13+ rebuilds door art from the saved type on every update
  const buildArt = proto.createDoorMeshes;
  if (typeof buildArt === "function") {
    proto.createDoorMeshes = async function(...args) {
      if (!_prWallHiddenDoor(this)) return buildArt.apply(this, args);
      this.destroyDoorMeshes();
    };
  }
});

function _prWallSyncArt(wall) {
  if (typeof wall.createDoorMeshes !== "function" || wall._prArtPending) return;
  if (!!wall.doorMeshes?.size === !!wall.hasDoorMesh) return;
  wall._prArtPending = true;
  Promise.resolve(wall.createDoorMeshes()).finally(() => { wall._prArtPending = false; });
}

function _prWallEdgeStale(wall, targetType) {
  const edge = wall.edge;
  const none = (CONST.EDGE_SENSE_TYPES ?? CONST.WALL_SENSE_TYPES).NONE;
  if (!edge || wall.document.sight === none) return false;
  const open = targetType !== CONST.WALL_DOOR_TYPES.NONE && wall.document.ds === CONST.WALL_DOOR_STATES.OPEN;
  return (edge.sight === none) !== open;
}

// For non-GMs: a secret door with a matching group acts like a normal door, and a normal door without a match is hidden as a plain wall.
async function _prWallApplyDoorOverride(wall) {
  const wallDoc = wall.document;
  const realDoorType = wallDoc._source?.door ?? wallDoc.door;
  if (realDoorType === CONST.WALL_DOOR_TYPES.NONE) return;

  const groups = wallDoc.getFlag(PR_MODULE_ID, PR_FLAG_PERCEPTION_GROUPS);
  const hasGroups = groups?.length > 0;
  const matches = hasGroups && groups.some(g => _prWallViewerGroups.has(g));

  let targetType = realDoorType;
  if (realDoorType === CONST.WALL_DOOR_TYPES.SECRET) {
    const revealed = !_prWallIsGM && hasGroups && matches;
    targetType = revealed ? CONST.WALL_DOOR_TYPES.DOOR : CONST.WALL_DOOR_TYPES.SECRET;
  } else if (realDoorType === CONST.WALL_DOOR_TYPES.DOOR && hasGroups) {
    const hidden = !_prWallIsGM && !matches;
    targetType = hidden ? CONST.WALL_DOOR_TYPES.NONE : CONST.WALL_DOOR_TYPES.DOOR;
  }

  const changed = wallDoc.door !== targetType;
  wallDoc.door = targetType;
  if (changed || _prWallEdgeStale(wall, targetType)) {
    _prWallDoorsChanged++;
    if (wallDoc.initializeEdge) wallDoc.initializeEdge();
    else wall.initializeEdge?.();
  }
  // Sync the placeable's edge for sight/movement
  if (wall.edge) wall.edge.door = targetType;
  _prWallSyncArt(wall);

  const dim = _prWallIsGM && hasGroups && _prWallPreview && !matches;
  const doorAlpha = dim ? PR_GM_DIM_ALPHA_ICON : 1;

  // Foundry doesn't build a DoorControl for a secret door type on non-GM clients so build one
  try {
    if (targetType === CONST.WALL_DOOR_TYPES.NONE) {
      // Remove the icon since isVisible reads the persisted door type and Foundry keeps re-showing it
      if (wall.doorControl) {
        canvas.controls.doors.removeChild(wall.doorControl);
        wall.doorControl.destroy();
        wall.doorControl = null;
      }
      return;
    }

    let dc = wall.doorControl;
    if (!dc) {
      const DoorControlClass = _prWallResolveDoorControlClass();
      dc = new DoorControlClass(wall);
      canvas.controls.doors.addChild(dc);
      wall.doorControl = dc;
      await dc.draw();
    }
    dc.visible = dc.isVisible;
    dc.alpha = doorAlpha;
    prApplyDesaturation(dc, dim);
  } catch (err) {
    console.error("[perceived-reality] wall", wall.id, "doorControl setup failed:", err);
  }
}

Hooks.on("drawWall", function(wall) { _prWallApplyDoorOverride(wall); });

Hooks.on("canvasReady", function() { prRefreshWallPerception(); });
Hooks.on("controlToken", function() { prRefreshWallPerception(); });
Hooks.on("updateToken", function(_doc, change) {
  if (change.detectionModes || change.flags?.[PR_MODULE_ID]) prRequestRefresh("prRefreshWallPerception");
});
Hooks.on("createWall", function() { prRequestRefresh("prRefreshWallPerception"); });
Hooks.on("updateWall", function(doc) {
  const wall = doc?.object;
  if (wall && doc.getFlag(PR_MODULE_ID, PR_FLAG_PERCEPTION_GROUPS)?.length) {
    const before = _prWallDoorsChanged;
    _prWallApplyDoorOverride(wall);
    if (_prWallDoorsChanged !== before) _prWallRefreshSight(true);
  }
  prRequestRefresh("prRefreshWallPerception");
});
Hooks.on("deleteWall", function() { prRequestRefresh("prRefreshWallPerception"); });
