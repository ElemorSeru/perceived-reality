Hooks.once("ready", () => {
  console.log(`[perceived-reality] v${game.modules.get(PR_MODULE_ID)?.version ?? "?"} ready.`);
  console.log(`[perceived-reality] Running on Foundry generation ${game.release?.generation}.`);

  if ((game.release?.generation ?? 0) < 13) document.body.classList.add("pr-legacy-theme");

  prRefreshTilePerception();
  prRefreshLightPerception();
  prRefreshTokenPerception();
  prRefreshWallPerception();
});

async function _prWriteDetectionModes(tokenDoc, desired) {
  const raw = tokenDoc.detectionModes ?? {};
  const ours = PR_PERCEPTION_GROUPS.map(g => [prDetectionModeIdForGroup(g.id), g.id]);

  try {
    if (Array.isArray(raw)) {
      // read source since pf2e 6 drops these when preparing
      const saved = Array.isArray(tokenDoc._source?.detectionModes) ? tokenDoc._source.detectionModes : [];
      const current = new Set(saved.filter(m => m?.enabled).map(m => ours.find(([modeId]) => modeId === m.id)?.[1]).filter(Boolean));
      const stray = saved.some(m => m?.id === PR_MODULE_ID || !m?.id);
      if (!stray && current.size === desired.size && [...desired].every(g => current.has(g))) return;
      // v13 array, rebuild from source since prepared ranges fail validation
      const stored = tokenDoc._source?.detectionModes;
      const modes = foundry.utils.deepClone(Array.isArray(stored) ? stored : [])
        .filter(m => m?.id && m.id !== PR_MODULE_ID && !ours.some(([modeId]) => modeId === m?.id));
      for (const [modeId, groupId] of ours) {
        if (desired.has(groupId)) modes.push({ id: modeId, enabled: true, range: 0 });
      }
      await tokenDoc.update({ detectionModes: modes });
      return;
    }

    // v14 rejects updates containing the whole detectionModes object
    const updateData = {};
    // read source because pf2e drops group modes during preparation
    const saved = tokenDoc._source?.detectionModes ?? raw;
    // early builds used the module id as a mode
    if (PR_MODULE_ID in saved) Object.assign(updateData, prUnsetKey("detectionModes", PR_MODULE_ID));
    for (const [modeId, groupId] of ours) {
      if (desired.has(groupId)) {
        if (!saved[modeId]?.enabled) updateData[`detectionModes.${modeId}`] = { enabled: true, range: 0 };
      } else if (modeId in saved) Object.assign(updateData, prUnsetKey("detectionModes", modeId));
    }
    if (Object.keys(updateData).length) await tokenDoc.update(updateData);
  } catch (err) {
    console.error("[perceived-reality] detection mode update failed:", err);
  }
}

// hooks fire on every client so only the active GM writes
function _prIsPerceptionWriter() {
  const gm = game.users?.activeGM;
  return gm ? gm.isSelf : !!game.user?.isGM;
}

const _prReconcileChains = new Map();

// single writer so an ending grant can't drop picks
window.prReconcileDetectionModes = function(tokenDoc) {
  if (!tokenDoc || !_prIsPerceptionWriter()) return Promise.resolve();
  const key = tokenDoc.uuid;
  const run = (_prReconcileChains.get(key) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const desired = new Set(tokenDoc.getFlag(PR_MODULE_ID, "viewerGroups") ?? []);
    for (const groupId of prGetActiveGroupsForToken(tokenDoc)) desired.add(groupId);
    await _prWriteDetectionModes(tokenDoc, desired);
  });
  _prReconcileChains.set(key, run);
  const clear = () => { if (_prReconcileChains.get(key) === run) _prReconcileChains.delete(key); };
  run.then(clear, clear);
  return run;
};

function _prTokensForActor(actor) {
  if (!actor) return [];
  if (actor.isToken && actor.token) return [actor.token];
  // read scene data. During scene load the canvas has no tokens
  const tokens = [];
  for (const scene of game.scenes ?? []) {
    for (const tokenDoc of scene.tokens) {
      if (tokenDoc.actorId === actor.id) tokens.push(tokenDoc);
    }
  }
  return tokens;
}

const PR_SAVES_AT_ONCE = 4;

function _prViewedScenes() {
  const viewed = new Set((game.users ?? []).filter(user => user.active).map(user => user.viewedScene));
  if (game.scenes?.active) viewed.add(game.scenes.active.id);
  return viewed;
}

async function _prReconcileTokens(tokens) {
  const viewed = _prViewedScenes(), first = tokens.filter(tokenDoc => viewed.has(tokenDoc.parent?.id));
  for (let i = 0; i < first.length; i += PR_SAVES_AT_ONCE) {
    await Promise.all(first.slice(i, i + PR_SAVES_AT_ONCE).map(tokenDoc => prReconcileDetectionModes(tokenDoc)));
  }
  for (const tokenDoc of tokens) if (!first.includes(tokenDoc)) await prReconcileDetectionModes(tokenDoc);
}

Hooks.once("ready", async () => {
  if (!_prIsPerceptionWriter()) return;
  const granted = new Set((game.actors?.contents ?? []).filter(actor => prEffectGroupsForActor(actor).size).map(actor => actor.id));
  // building an unlinked token's actor is slow
  const grants = list => !!list?.length && JSON.stringify(list).includes(PR_MODULE_ID);
  for (const scene of game.scenes ?? []) {
    for (const tokenDoc of scene.tokens) {
      const picked = tokenDoc.getFlag(PR_MODULE_ID, "viewerGroups");
      const own = tokenDoc._source.delta;
      const carries = _prCarriesGroupMode(tokenDoc);
      const blank = picked && Array.isArray(tokenDoc._source.detectionModes) && tokenDoc._source.detectionModes.some(m => !m?.id);
      if (!picked?.length && !carries && !blank && !granted.has(tokenDoc.actorId) && !grants(own?.effects) && !grants(own?.items)) continue;
      const early = !picked && carries ? prReadViewerGroups(tokenDoc) : new Set();
      if (early.size) await prCommitViewerGroups(tokenDoc, early, { render: false });
      else await prReconcileDetectionModes(tokenDoc);
    }
  }
});

Hooks.on("applyTokenStatusEffect", async (token, statusId) => {
  const group = PR_PERCEPTION_GROUPS.find(g => prStatusIdForGroup(g.id) === statusId);
  if (!group) return;

  await prReconcileDetectionModes(token.document ?? token);

  canvas.perception?.update({ refreshVision: true, refreshLighting: true });
  for (const name of ["prRefreshTilePerception", "prRefreshLightPerception", "prRefreshTokenPerception", "prRefreshWallPerception"]) {
    prRequestRefresh(name);
  }
});

// an item's effects have the item as parent
function _prEffectActor(effect) {
  const parent = effect?.parent;
  return parent?.documentName === "Item" ? parent.actor : parent;
}

// hook unreliable in dnd5e v12 so sync via effects
async function _prReconcileForEffect(effect) {
  const groups = effect.getFlag(PR_MODULE_ID, PR_FLAG_PERCEPTION_GROUPS);
  const byStatus = [...(effect.statuses ?? [])].some(id => PR_PERCEPTION_GROUPS.some(g => prStatusIdForGroup(g.id) === id));
  if (!Array.isArray(groups) && !byStatus) return;

  await _prReconcileTokens(_prTokensForActor(_prEffectActor(effect)));
}

// equip changes and dnd5e 6 conditions skip effect hooks
const _prEffectGroupSignatures = new Map();
const PR_VIEW_REFRESHERS = ["prRefreshTokenPerception", "prRefreshTilePerception", "prRefreshLightPerception",
  "prRefreshWallPerception", "prRefreshTokenDisguises", "prApplyAtmosphereFromScene", "prRefreshRegionPerception"];

function _prGroupSignature(actor) {
  return [...prEffectGroupsForActor(actor)].sort().join(",");
}

async function _prOnActorStateChange(actor) {
  if (!actor) return;
  const signature = _prGroupSignature(actor);
  if (_prEffectGroupSignatures.get(actor.uuid) === signature) return;
  _prEffectGroupSignatures.set(actor.uuid, signature);
  for (const name of PR_VIEW_REFRESHERS) prRequestRefresh(name);
  const tokens = _prTokensForActor(actor);
  // v12 and v13 pass base actor changes to copied tokens a task after the hooks
  if (!actor.isToken && tokens.some(t => !t.actorLink)) await new Promise(resolve => setTimeout(resolve, 0));
  await _prReconcileTokens(tokens);
}

Hooks.on("updateActor", actor => _prOnActorStateChange(actor));

function _prOwnedTokensChanged() {
  for (const name of PR_VIEW_REFRESHERS) prRequestRefresh(name);
  prRequestRefresh("prRefreshCombatTracker");
}
for (const hook of ["createToken", "deleteToken"]) {
  Hooks.on(hook, tokenDoc => {
    if (!game.user.isGM && tokenDoc.isOwner && tokenDoc.parent === canvas?.scene) _prOwnedTokensChanged();
  });
}
Hooks.on("updateActor", (_actor, change) => {
  if (!game.user.isGM && change?.ownership) _prOwnedTokensChanged();
});
// most effects dont change groups so skip the full refresh
for (const hook of ["createActiveEffect", "updateActiveEffect", "deleteActiveEffect"]) {
  Hooks.on(hook, effect => _prOnActorStateChange(_prEffectActor(effect)));
}
// record groups now so the first unrelated effect isn't a change
function _prRecordGroups(actor) {
  if (actor && !_prEffectGroupSignatures.has(actor.uuid)) _prEffectGroupSignatures.set(actor.uuid, _prGroupSignature(actor));
}
Hooks.on("canvasReady", () => {
  for (const token of canvas.tokens?.placeables ?? []) _prRecordGroups(token.actor);
});
function _prCarriesGroupMode(tokenDoc) {
  const ours = [PR_MODULE_ID, ...PR_PERCEPTION_GROUPS.map(g => prDetectionModeIdForGroup(g.id))];
  const modes = tokenDoc._source?.detectionModes;
  return Array.isArray(modes) ? modes.some(m => ours.includes(m?.id)) : Object.keys(modes ?? {}).some(id => ours.includes(id));
}
Hooks.on("createToken", (tokenDoc, options, userId) => {
  _prRecordGroups(tokenDoc.actor);
  if (prGuardTrusts(userId) && (_prCarriesGroupMode(tokenDoc) || prGetActiveGroupsForToken(tokenDoc).size)) prReconcileDetectionModes(tokenDoc);
});
// Turn or time expiry updates no document
for (const hook of ["updateCombat", "updateWorldTime"]) {
  Hooks.on(hook, () => {
    for (const token of canvas?.tokens?.placeables ?? []) _prOnActorStateChange(token.actor);
  });
}
for (const hook of ["createItem", "updateItem", "deleteItem"]) {
  Hooks.on(hook, item => _prOnActorStateChange(item.actor));
}

Hooks.on("preUpdateToken", (tokenDoc, changes, options) => {
  if (options?.recursive !== false || !changes?.flags || typeof changes.flags !== "object") return;
  const stored = tokenDoc._source?.flags?.[PR_MODULE_ID];
  if (!stored || foundry.utils.isEmpty(stored)) return;
  changes.flags[PR_MODULE_ID] = foundry.utils.deepClone(stored);
  options.prKeptFlags = true;
});

// any GM writes the flag and only the active GM writes modes
Hooks.on("updateToken", (tokenDoc, change, options, userId) => {
  if (!prGuardTrusts(userId)) return;
  const ours = change?.flags?.[PR_MODULE_ID];
  if (ours && (("viewerGroups" in ours) || ("-=viewerGroups" in ours))) prReconcileDetectionModes(tokenDoc);
});

Hooks.on("renderDialogV2", app => {
  if (!app.options.classes?.includes("pr-mb-dialog")) return;
  app.element?.classList.add("themed", "theme-dark");
  if (app.window?.icon) app.window.icon.className = `window-icon fa-fw ${PR_MODULE_ICON}`;
});

Hooks.on("createActiveEffect", _prReconcileForEffect);
Hooks.on("deleteActiveEffect", _prReconcileForEffect);
Hooks.on("updateActiveEffect", _prReconcileForEffect);
