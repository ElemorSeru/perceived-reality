window.prGuardTrusts = function(userId) {
  const user = game.users?.get(userId);
  if (!user || user.isGM) return true;
  return !!game.settings.get(PR_MODULE_ID, "playersGrantGroups");
};

function _prGuardIsWriter() {
  const gm = game.users?.activeGM;
  return gm ? gm.isSelf : !!game.user?.isGM;
}

function _prGuardStatusIds() {
  return PR_PERCEPTION_GROUPS.map(g => prStatusIdForGroup(g.id));
}

function _prGuardModeIds() {
  return [PR_MODULE_ID, ...PR_PERCEPTION_GROUPS.map(g => prDetectionModeIdForGroup(g.id))];
}

window.prGuardApplyHud = function() {
  const show = !!game.user?.isGM || !!game.settings.get(PR_MODULE_ID, "playersGrantGroups");
  const ids = _prGuardStatusIds();
  for (const status of Object.values(CONFIG.statusEffects ?? {})) {
    if (ids.includes(status?.id)) status.hud = show;
  }
};

function _prGuardGroupsOf(effect) {
  const groups = new Set();
  const flagged = foundry.utils.getProperty(effect ?? {}, `flags.${PR_MODULE_ID}.${PR_FLAG_PERCEPTION_GROUPS}`);
  if (Array.isArray(flagged)) for (const g of flagged) groups.add(g);
  for (const statusId of effect?.statuses ?? []) {
    const group = PR_PERCEPTION_GROUPS.find(g => prStatusIdForGroup(g.id) === statusId);
    if (group) groups.add(group.id);
  }
  return groups;
}

function _prGuardCarries(effect, groups) {
  for (const g of _prGuardGroupsOf(effect)) if (groups.has(g)) return true;
  return false;
}

function _prGuardItemCarries(item, groups) {
  for (const effect of item?.effects ?? []) if (_prGuardCarries(effect, groups)) return true;
  return false;
}

function _prGuardResolve(ref) {
  // dnd5e activities aren't documents, so use their item
  const activity = ref.match(/^(.*?\.Item\.[^.]+)\.Activity\./);
  const doc = fromUuidSync(activity ? activity[1] : ref, { strict: false });
  if (doc || activity) return doc ?? null;
  const item = ref.match(/^(.*?\.Item\.[^.]+)\./);
  return item ? fromUuidSync(item[1], { strict: false }) : null;
}

function _prGuardRefGrants(ref, groups, effect, depth = 0) {
  if (typeof ref !== "string" || !ref) return false;
  const doc = _prGuardResolve(ref);
  // compendium index entries have no documentName
  switch (doc?.documentName) {
    case "Item":
      return _prGuardItemCarries(doc, groups);
    case "ActiveEffect":
      if (_prGuardCarries(doc, groups)) return true;
      if (doc.parent?.documentName === "Item" && _prGuardItemCarries(doc.parent, groups)) return true;
      return depth < 2 && _prGuardRefGrants(doc.origin, groups, effect, depth + 1);
    case "ChatMessage": {
      // dnd5e 6 rebuilds consumed items from their chat cards
      const item = doc.getAssociatedItem?.();
      return !!item && _prGuardItemCarries(item, groups);
    }
    case "RegionBehavior": {
      const listed = [...(doc.system?.effects ?? [])].map(e => (typeof e === "string" ? e : e?.uuid));
      const sources = [effect._stats?.duplicateSource, effect._stats?.compendiumSource].filter(Boolean);
      if (listed.some(uuid => sources.includes(uuid))) return true;
      return listed.some(uuid => {
        const template = uuid ? fromUuidSync(uuid, { strict: false }) : null;
        return template?.documentName === "ActiveEffect" && _prGuardCarries(template, groups);
      });
    }
    default:
      return false;
  }
}

window.prGuardHasValidSource = function(effect, groups) {
  if (effect.parent?.documentName === "Item") return true;
  return _prGuardSourced(effect, groups);
};

function _prGuardSourced(effect, groups) {
  const origin = effect.system?.origin;
  const refs = [effect.origin, effect._stats?.duplicateSource, effect._stats?.compendiumSource,
    origin?.activity, origin?.item, origin?.effect, origin?.behavior, origin?.message,
    effect.flags?.dnd5e?.dependentOn, effect.flags?.dae?.itemUuid];
  return refs.some(ref => _prGuardRefGrants(ref, groups, effect));
}

function _prGuardItemEdit(before, after) {
  if (after.parent?.documentName !== "Item") return false;
  const had = before ? _prGuardGroupsOf(before) : new Set();
  const added = new Set([..._prGuardGroupsOf(after)].filter(g => !had.has(g)));
  return added.size > 0 && !_prGuardSourced(after, added);
}

function _prGuardNewGroups(before, after) {
  if (after.disabled) return new Set();
  const had = before && !before.disabled ? _prGuardGroupsOf(before) : new Set();
  return new Set([..._prGuardGroupsOf(after)].filter(g => !had.has(g)));
}

function _prGuardBlocks(effect, groups) {
  return groups.size > 0 && effect.parent?.documentName === "Actor" && !prGuardHasValidSource(effect, groups);
}

// v13 replaces with == keys, v14 wraps replacement values
function _prGuardKeys(obj, key) {
  const Deletion = foundry.data?.operators?.ForcedDeletion;
  return [key, `==${key}`].filter(k => {
    const value = _prGuardInner(obj?.[k]);
    return value && typeof value === "object" && !(Deletion && value instanceof Deletion);
  });
}

function _prGuardInner(value) {
  const Replace = foundry.data?.operators?.ForcedReplacement;
  return Replace && value instanceof Replace ? Replace.get(value) : value;
}

// dnd5e Revert Form replaces, so keep the stored groups
function _prGuardStripToken(tokenDoc, changes, replace = false) {
  const storedGroups = foundry.utils.getProperty(tokenDoc._source ?? {}, `flags.${PR_MODULE_ID}.viewerGroups`);
  for (const flagsKey of _prGuardKeys(changes, "flags")) {
    const flags = _prGuardInner(changes[flagsKey]);
    const flagsReplaced = replace || flagsKey !== "flags" || flags !== changes[flagsKey];
    for (const scopeKey of _prGuardKeys(flags, PR_MODULE_ID)) {
      const scope = _prGuardInner(flags[scopeKey]);
      const replaced = flagsReplaced || scopeKey !== PR_MODULE_ID || scope !== flags[scopeKey];
      const had = ("viewerGroups" in scope) || ("==viewerGroups" in scope);
      for (const key of ["viewerGroups", "-=viewerGroups", "==viewerGroups"]) delete scope[key];
      if (replaced && had && storedGroups !== undefined) scope.viewerGroups = foundry.utils.deepClone(storedGroups);
      else if (!replaced && foundry.utils.isEmpty(scope)) delete flags[scopeKey];
    }
    if (!flagsReplaced && foundry.utils.isEmpty(flags)) delete changes[flagsKey];
  }
  const ours = _prGuardModeIds();
  const stored = tokenDoc._source?.detectionModes;
  for (const modesKey of _prGuardKeys(changes, "detectionModes")) {
    const modes = _prGuardInner(changes[modesKey]);
    if (Array.isArray(modes)) {
      // v12 and v13 submit every mode including unchanged groups
      const kept = (Array.isArray(stored) ? stored : []).filter(m => ours.includes(m?.id));
      changes[modesKey] = modes.filter(m => !ours.includes(m?.id)).concat(kept);
      continue;
    }
    for (const key of Object.keys(modes)) {
      if (ours.includes(key.replace(/^[-=]=/, ""))) delete modes[key];
    }
    if (replace || modesKey !== "detectionModes" || modes !== changes[modesKey]) {
      for (const id of ours) if (stored?.[id]) modes[id] = foundry.utils.deepClone(stored[id]);
    } else if (foundry.utils.isEmpty(modes)) delete changes[modesKey];
  }
}

function _prGuardTouchesGroups(changes) {
  return _prGuardKeys(changes, "flags").some(flagsKey => {
    const flags = _prGuardInner(changes[flagsKey]);
    return _prGuardKeys(flags, PR_MODULE_ID).some(scopeKey => {
      const scope = _prGuardInner(flags[scopeKey]);
      return ["viewerGroups", "-=viewerGroups", "==viewerGroups"].some(key => key in scope);
    });
  });
}

function _prGuardStripActor(actor, changes, replace = false) {
  for (const key of _prGuardKeys(changes, "prototypeToken")) {
    const proto = _prGuardInner(changes[key]);
    const replaced = replace || key !== "prototypeToken" || proto !== changes[key];
    _prGuardStripToken(actor.prototypeToken, proto, replaced);
    if (!replaced && foundry.utils.isEmpty(proto)) delete changes[key];
  }
}

function _prGuardBasesFor(tokenDoc, user) {
  const actor = user && tokenDoc.actorId ? game.actors?.get(tokenDoc.actorId) : null;
  if (!actor) return [null];
  const bases = [actor.testUserPermission?.(user, "OWNER") ? actor.prototypeToken?._source ?? null : null];
  // teleports and dnd5e reverts create before they delete
  for (const scene of game.scenes ?? []) {
    for (const other of scene.tokens ?? []) {
      if (other !== tokenDoc && other.actorId === actor.id && other.testUserPermission?.(user, "OWNER")) bases.push(other._source);
    }
  }
  return bases;
}

function _prGuardActorSource(actor) {
  for (const ref of [actor._stats?.compendiumSource, actor._stats?.duplicateSource, actor.flags?.core?.sourceId]) {
    const source = typeof ref === "string" && ref ? fromUuidSync(ref, { strict: false }) : null;
    if (source?.documentName === "Actor" && source !== actor) return source.prototypeToken?._source ?? null;
  }
  return null;
}

function _prGuardModesOf(src) {
  const modes = src?.detectionModes;
  const ours = _prGuardModeIds();
  return (Array.isArray(modes) ? modes.map(m => [m?.id, m]) : Object.entries(modes ?? {})).filter(([id]) => ours.includes(id));
}

function _prGuardGroupsFix(src, path, bases) {
  const key = `flags.${PR_MODULE_ID}.viewerGroups`;
  const groups = foundry.utils.getProperty(src ?? {}, key);
  if (groups === undefined) return {};
  if (bases.some(base => base && JSON.stringify(foundry.utils.getProperty(base, key)) === JSON.stringify(groups))) return {};
  const fallback = bases[0] ? foundry.utils.getProperty(bases[0], key) : undefined;
  return fallback === undefined ? prUnsetKey(`${path}flags.${PR_MODULE_ID}`, "viewerGroups")
    : { [`${path}${key}`]: foundry.utils.deepClone(fallback) };
}

function _prGuardModesFix(src, path, bases) {
  const allowed = new Set(bases.flatMap(base => _prGuardModesOf(base).filter(([, m]) => m?.enabled).map(([id]) => id)));
  const extra = _prGuardModesOf(src).filter(([id, m]) => m?.enabled && !allowed.has(id)).map(([id]) => id);
  if (!extra.length) return {};
  if (Array.isArray(src.detectionModes)) return { [`${path}detectionModes`]: src.detectionModes.filter(m => !extra.includes(m?.id)) };
  return Object.assign({}, ...extra.map(id => prUnsetKey(`${path}detectionModes`, id)));
}

function _prGuardExtra(src, path, bases) {
  return { ..._prGuardGroupsFix(src, path, bases), ..._prGuardModesFix(src, path, bases) };
}

function _prGuardModesBeyond(tokenDoc) {
  const groups = new Set(tokenDoc.getFlag(PR_MODULE_ID, "viewerGroups") ?? []);
  for (const group of prGetActiveGroupsForToken(tokenDoc)) groups.add(group);
  const wanted = PR_PERCEPTION_GROUPS.filter(g => groups.has(g.id)).map(g => prDetectionModeIdForGroup(g.id));
  return _prGuardModesOf(tokenDoc._source).some(([id, m]) => m?.enabled && !wanted.includes(id));
}

Hooks.once("setup", () => prGuardApplyHud());

Hooks.on("preCreateActiveEffect", effect => {
  if (prGuardTrusts(game.user?.id)) return;
  if (_prGuardBlocks(effect, _prGuardNewGroups(null, effect))) return false;
  if (_prGuardItemEdit(null, effect)) return false;
});

// clone() won't insert new keys so merge by hand
function _prGuardAfterUpdate(effect, changes) {
  const operators = foundry.data?.operators ? { applyOperators: true } : { performDeletions: true };
  const merged = foundry.utils.mergeObject(effect.toObject(), foundry.utils.deepClone(changes), { inplace: false, ...operators });
  return { ...merged, statuses: merged.statuses ?? [], parent: effect.parent };
}

Hooks.on("preUpdateActiveEffect", (effect, changes) => {
  if (prGuardTrusts(game.user?.id)) return;
  const after = _prGuardAfterUpdate(effect, changes);
  if (_prGuardBlocks(after, _prGuardNewGroups(effect, after))) return false;
  if (_prGuardItemEdit(effect, after)) return false;
});

// pf2e group statuses are effect items made by the bridge
Hooks.on("preCreateItem", item => {
  if (prGuardTrusts(game.user?.id)) return;
  if (item.getFlag(PR_MODULE_ID, "statusGroup")) return false;
});

Hooks.on("preUpdateToken", (tokenDoc, changes, options) => {
  if (prGuardTrusts(game.user?.id)) return;
  _prGuardStripToken(tokenDoc, changes, options?.recursive === false);
  if (Object.keys(changes).every(key => key === "_id")) return false;
});

Hooks.on("preCreateToken", tokenDoc => {
  if (prGuardTrusts(game.user?.id)) return;
  const fix = _prGuardExtra(tokenDoc._source, "", _prGuardBasesFor(tokenDoc, game.user));
  if (!foundry.utils.isEmpty(fix)) tokenDoc.updateSource(fix);
});

Hooks.on("preUpdateActor", (actor, changes, options) => {
  if (prGuardTrusts(game.user?.id)) return;
  _prGuardStripActor(actor, changes, options?.recursive === false);
  if (Object.keys(changes).every(key => key === "_id")) return false;
});

Hooks.on("preCreateActor", actor => {
  if (prGuardTrusts(game.user?.id)) return;
  const fix = _prGuardExtra(actor.prototypeToken?._source, "prototypeToken.", [_prGuardActorSource(actor)]);
  if (!foundry.utils.isEmpty(fix)) actor.updateSource(fix);
});

// noHook skips the prehooks that check player grants
const _prGuardViewerGroups = new Map();

function _prGuardRemember(tokenDoc) {
  _prGuardViewerGroups.set(tokenDoc.uuid, foundry.utils.deepClone(tokenDoc.getFlag(PR_MODULE_ID, "viewerGroups") ?? null));
}

function _prGuardNote(user, what) {
  console.info(`[perceived-reality] Undid a group ${user?.name ?? "a player"} gave themselves (${what}). Groups need an item, spell or region, or the Players Can Grant Groups setting.`);
}

const _prGuardPrototypes = new Map();

function _prGuardPrototypeState(actor) {
  const src = actor.prototypeToken?._source ?? {};
  return foundry.utils.deepClone({ groups: foundry.utils.getProperty(src, `flags.${PR_MODULE_ID}.viewerGroups`) ?? null, modes: _prGuardModesOf(src) });
}

function _prGuardRememberPrototype(actor) {
  const state = _prGuardPrototypeState(actor);
  if (state.groups === null && !state.modes.length) _prGuardPrototypes.delete(actor.uuid);
  else _prGuardPrototypes.set(actor.uuid, state);
}

function _prGuardPrototypeRestore(actor) {
  const was = _prGuardPrototypes.get(actor.uuid) ?? { groups: null, modes: [] };
  if (JSON.stringify(was) === JSON.stringify(_prGuardPrototypeState(actor))) return null;
  const scope = `prototypeToken.flags.${PR_MODULE_ID}`;
  const update = was.groups === null ? prUnsetKey(scope, "viewerGroups") : { [`${scope}.viewerGroups`]: was.groups };
  const modes = actor.prototypeToken._source.detectionModes;
  const ours = _prGuardModeIds();
  if (Array.isArray(modes)) {
    update["prototypeToken.detectionModes"] = modes.filter(m => !ours.includes(m?.id)).concat(was.modes.map(([, m]) => m));
    return update;
  }
  for (const id of ours) {
    const mode = was.modes.find(([modeId]) => modeId === id)?.[1];
    if (mode) update[`prototypeToken.detectionModes.${id}`] = mode;
    else if (id in (modes ?? {})) Object.assign(update, prUnsetKey("prototypeToken.detectionModes", id));
  }
  return update;
}

Hooks.once("ready", () => {
  if (!game.user?.isGM) return;
  for (const scene of game.scenes ?? []) for (const tokenDoc of scene.tokens) _prGuardRemember(tokenDoc);
  for (const actor of game.actors ?? []) _prGuardRememberPrototype(actor);
});
Hooks.on("deleteToken", tokenDoc => _prGuardViewerGroups.delete(tokenDoc.uuid));

Hooks.on("createActiveEffect", async (effect, options, userId) => {
  if (!_prGuardIsWriter() || prGuardTrusts(userId)) return;
  if (!_prGuardBlocks(effect, _prGuardNewGroups(null, effect)) && !_prGuardItemEdit(null, effect)) return;
  _prGuardNote(game.users.get(userId), effect.name);
  await effect.delete();
});

Hooks.on("updateActiveEffect", async (effect, changes, options, userId) => {
  if (!_prGuardIsWriter() || prGuardTrusts(userId)) return;
  const touched = changes.disabled === false || "statuses" in changes || !!changes.flags?.[PR_MODULE_ID];
  if (!touched || effect.disabled || !_prGuardBlocks(effect, _prGuardGroupsOf(effect))) return;
  _prGuardNote(game.users.get(userId), effect.name);
  await effect.update({ disabled: true });
});

Hooks.on("createToken", async (tokenDoc, options, userId) => {
  if (!game.user?.isGM) return;
  if (!_prGuardIsWriter() || prGuardTrusts(userId)) {
    _prGuardRemember(tokenDoc);
    return;
  }
  const user = game.users.get(userId);
  const fix = _prGuardGroupsFix(tokenDoc._source, "", _prGuardBasesFor(tokenDoc, user));
  if (!foundry.utils.isEmpty(fix) || _prGuardModesBeyond(tokenDoc)) _prGuardNote(user, tokenDoc.name);
  if (!foundry.utils.isEmpty(fix)) {
    _prGuardViewerGroups.set(tokenDoc.uuid, null);
    await tokenDoc.update(fix);
  }
  _prGuardRemember(tokenDoc);
  await prReconcileDetectionModes(tokenDoc);
});

Hooks.on("createActor", async (actor, options, userId) => {
  if (!game.user?.isGM) return;
  if (!_prGuardIsWriter() || prGuardTrusts(userId)) {
    _prGuardRememberPrototype(actor);
    return;
  }
  const fix = _prGuardExtra(actor.prototypeToken?._source, "prototypeToken.", [_prGuardActorSource(actor)]);
  if (foundry.utils.isEmpty(fix)) return;
  _prGuardNote(game.users.get(userId), actor.name);
  await actor.update(fix);
});

Hooks.on("updateActor", async (actor, changes, options, userId) => {
  if (!game.user?.isGM || !_prGuardKeys(changes, "prototypeToken").length) return;
  if (prGuardTrusts(userId)) {
    _prGuardRememberPrototype(actor);
    return;
  }
  if (!_prGuardIsWriter()) return;
  const fix = _prGuardPrototypeRestore(actor);
  if (!fix) return;
  _prGuardNote(game.users.get(userId), actor.name);
  await actor.update(fix);
});

Hooks.on("updateToken", async (tokenDoc, changes, options, userId) => {
  if (!game.user?.isGM) return;
  const groupsChanged = _prGuardTouchesGroups(changes);
  const modesChanged = ["detectionModes", "-=detectionModes", "==detectionModes"].some(key => key in changes);
  if (prGuardTrusts(userId)) {
    if (groupsChanged) _prGuardRemember(tokenDoc);
    return;
  }
  if (!_prGuardIsWriter() || (!groupsChanged && !modesChanged)) return;
  if (groupsChanged) {
    _prGuardNote(game.users.get(userId), tokenDoc.name);
    const previous = _prGuardViewerGroups.get(tokenDoc.uuid) ?? null;
    await tokenDoc.update(previous === null ? prUnsetKey(`flags.${PR_MODULE_ID}`, "viewerGroups")
      : { [`flags.${PR_MODULE_ID}.viewerGroups`]: previous });
  } else if (_prGuardModesBeyond(tokenDoc)) _prGuardNote(game.users.get(userId), tokenDoc.name);
  await prReconcileDetectionModes(tokenDoc);
});
