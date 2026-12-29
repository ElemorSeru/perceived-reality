function _prRegisterStatus(entry) {
  const statuses = CONFIG.statusEffects;
  if (Array.isArray(statuses)) {
    if (!statuses.some(s => s?.id === entry.id)) statuses.push(entry);
    return true;
  }
  if (statuses && typeof statuses === "object") {
    statuses[entry.id] = entry;
    return true;
  }
  return false;
}

// setup since dnd5e 5.x rebuilds it in i18nInit
Hooks.once("setup", () => {
  if (typeof PR_PERCEPTION_GROUPS === "undefined") {
    console.error("[perceived-reality] PR_PERCEPTION_GROUPS undefined; constants.js load order problem.");
    return;
  }

  for (const group of PR_PERCEPTION_GROUPS) {
    const entry = {
      id: prStatusIdForGroup(group.id),
      name: group.labelKey,
      img: group.icon,
      changes: [],
      flags: {
        [PR_MODULE_ID]: {
          [PR_FLAG_PERCEPTION_GROUPS]: [group.id],
        },
      },
    };

    if (!_prRegisterStatus(entry)) {
      console.warn("[perceived-reality] CONFIG.statusEffects is not a shape we recognize; " +
        "use the token HUD group picker instead.");
      return;
    }
  }

  if (game.system.id === "pf2e") _prBridgePf2eStatuses();
  _prRestoreHudStatuses();
});

// v13 TokenHUD mergeObject expands dotted status ids
function _prRestoreHudStatuses() {
  const HUD = foundry.applications?.hud?.TokenHUD;
  const original = HUD?.prototype?._prepareContext;
  if (typeof original !== "function") return;
  HUD.prototype._prepareContext = async function(options) {
    const context = await original.call(this, options);
    const choices = context?.statusEffects;
    if (!choices?.[PR_MODULE_ID] || choices[PR_MODULE_ID].id) return context;
    delete choices[PR_MODULE_ID];
    for (const [id, choice] of Object.entries(this._getStatusEffectChoices())) {
      if (id.startsWith(`${PR_MODULE_ID}.`)) choices[id] = choice;
    }
    return context;
  };
}

// pf2e's rules based vision rebuilds senses without the group modes
function _prKeepPf2eGroupModes() {
  const proto = CONFIG.Token?.documentClass?.prototype;
  const original = proto?._prepareDetectionModes;
  if (typeof original !== "function") return;
  proto._prepareDetectionModes = function() {
    original.call(this);
    const stored = this._source?.detectionModes;
    const live = this.detectionModes;
    if (!stored || !live) return;
    const list = Array.isArray(live);
    const kept = [];
    for (const group of PR_PERCEPTION_GROUPS) {
      const id = prDetectionModeIdForGroup(group.id);
      const saved = list ? (Array.isArray(stored) ? stored.find(m => m?.id === id) : null) : stored[id];
      const listed = list ? live.some(m => m?.id === id) : id in live;
      if (saved && !listed) kept.push([id, { ...saved }]);
    }
    if (!kept.length) return;
    // core shows a token by the first sense that detects it
    if (list) live.unshift(...kept.map(([, mode]) => mode));
    else {
      const rest = { ...live };
      for (const id of Object.keys(live)) delete live[id];
      Object.assign(live, Object.fromEntries(kept), rest);
    }
  };
}

Hooks.once("init", () => {
  if (game.system.id === "pf2e") _prKeepPf2eGroupModes();
});

// pf2e won't take custom ActiveEffects so make an item instead
function _prBridgePf2eStatuses() {
  const proto = CONFIG.Actor.documentClass?.prototype;
  const original = proto?.toggleStatusEffect;
  if (typeof original !== "function") return;
  proto.toggleStatusEffect = function(statusId, options = {}) {
    const group = PR_PERCEPTION_GROUPS.find(g => prStatusIdForGroup(g.id) === statusId);
    if (!group) return original.call(this, statusId, options);
    return prTogglePf2eGroupEffect(this, group, options.active);
  };
}

window.prTogglePf2eGroupEffect = async function(actor, group, active) {
  const existing = actor.items.filter(i => i.type === "effect" && i.getFlag(PR_MODULE_ID, "statusGroup") === group.id);
  const wanted = active ?? !existing.length;
  if (!wanted) {
    if (existing.length) await actor.deleteEmbeddedDocuments("Item", existing.map(i => i.id));
    return false;
  }
  if (existing.length) return true;
  await actor.createEmbeddedDocuments("Item", [{
    name: game.i18n.localize(group.labelKey),
    type: "effect",
    img: group.icon,
    system: {
      rules: [{ key: "RollOption", domain: "all", option: `${PR_MODULE_ID}:${group.id}` }],
      duration: { value: -1, unit: "unlimited", expiry: null, sustained: false },
      tokenIcon: { show: true }
    },
    flags: { [PR_MODULE_ID]: { statusGroup: group.id } }
  }]);
  return true;
};

window.prEffectGroupsForActor = function(actor) {
  const groups = new Set();
  for (const effect of actor?.appliedEffects ?? []) {
    const flagGroups = effect.getFlag(PR_MODULE_ID, PR_FLAG_PERCEPTION_GROUPS);
    if (Array.isArray(flagGroups)) {
      for (const g of flagGroups) groups.add(g);
    }
    // the effect sheet's Statuses field sets no flag
    for (const statusId of effect.statuses ?? []) {
      const match = PR_PERCEPTION_GROUPS.find(g => prStatusIdForGroup(g.id) === statusId);
      if (match) groups.add(match.id);
    }
  }
  // pf2e grants through RollOption rules
  const options = actor?.rollOptions?.all ?? {};
  for (const group of PR_PERCEPTION_GROUPS) {
    if (options[`${PR_MODULE_ID}:${group.id}`] === true) groups.add(group.id);
  }
  return groups;
};

window.prGetActiveGroupsForToken = function(tokenDoc) {
  const actor = tokenDoc?.actor;
  if (!actor) return new Set();

  const groups = prEffectGroupsForActor(actor);

  for (const statusId of actor.statuses ?? []) {
    const match = PR_PERCEPTION_GROUPS.find(g => prStatusIdForGroup(g.id) === statusId);
    if (match) groups.add(match.id);
  }

  return groups;
};
