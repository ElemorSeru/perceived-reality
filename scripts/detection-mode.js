function _prResolveDetectionModeClass() {
  return foundry.canvas?.perception?.DetectionMode ?? DetectionMode;
}

function _prViewerModeEntry(tokenDoc, id) {
  const modes = tokenDoc?.detectionModes;
  return Array.isArray(modes) ? modes.find(m => m.id === id) : modes?.[id];
}

function _prSightDetects(visionSource, config) {
  const doc = visionSource.object?.document;
  const basic = CONFIG.Canvas.detectionModes.basicSight;
  basic._prDelegating = true;
  try {
    for (const id of ["lightPerception", "basicSight"]) {
      const core = CONFIG.Canvas.detectionModes[id];
      const entry = _prViewerModeEntry(doc, id);
      if (core && entry?.enabled && core.testVisibility(visionSource, entry, config)) return true;
    }
  } finally {
    basic._prDelegating = false;
  }
  return false;
}

Hooks.once("init", () => {
  const BaseDetectionMode = _prResolveDetectionModeClass();

  for (const group of PR_PERCEPTION_GROUPS) {
    const modeId = prDetectionModeIdForGroup(group.id);

    const mode = new (class extends BaseDetectionMode {
      constructor() {
        super({
          id: modeId,
          label: `perceived-reality.DetectionMode.${group.id}`,
          type: BaseDetectionMode.DETECTION_TYPES.OTHER,
          walls: false,
          angle: false,
          tokenConfig: false,
        });
        this._prGroupId = group.id;
      }

      _canDetect(visionSource, target) {
        const targetDoc = target?.document;
        if (!targetDoc) return false;

        const targetGroups = targetDoc.getFlag(PR_MODULE_ID, PR_FLAG_PERCEPTION_GROUPS);
        if (!targetGroups || targetGroups.length === 0) return false;

        if (game.user.isGM && game.settings.get(PR_MODULE_ID, "gmSeeAll")) return true;

        if (!targetGroups.includes(this._prGroupId)) return false;

        return true;
      }

      testVisibility(visionSource, mode, config = {}) {
        if (!mode.enabled) return false;
        if (!this._canDetect(visionSource, config.object)) return false;
        if (game.user.isGM && game.settings.get(PR_MODULE_ID, "gmSeeAll")) return true;
        return _prSightDetects(visionSource, config);
      }
    })();

    CONFIG.Canvas.detectionModes[modeId] = mode;
  }
});

// Wrap on ready hook so CONFIG.Canvas.detectionModes.basicSight is the final instance.
Hooks.once("ready", () => {
  const bs = CONFIG.Canvas.detectionModes.basicSight;
  if (!bs) {
    console.error("[perceived-reality] CONFIG.Canvas.detectionModes.basicSight not found, cannot wrap.");
    return;
  }
  if (bs._prWrapped) return;

  const _origCanDetect = bs._canDetect.bind(bs);
  // v14 passes the level as a third argument
  bs._canDetect = function(visionSource, target, ...rest) {
    if (this._prDelegating) return _origCanDetect(visionSource, target, ...rest);
    const targetDoc = target?.document;
    const targetGroups = targetDoc?.getFlag(PR_MODULE_ID, PR_FLAG_PERCEPTION_GROUPS);
    if (targetGroups && targetGroups.length > 0) {
      if (game.user.isGM && game.settings.get(PR_MODULE_ID, "gmSeeAll")) return true;
      return false;
    }
    return _origCanDetect(visionSource, target, ...rest);
  };
  bs._prWrapped = true;
});
