window.PR_FLAG_DISGUISES = "disguises";

const _prDisguiseTextureCache = new Map();
const _prDisguiseLoading = new Set();
const _prLoadTexture = foundry.canvas?.loadTexture ?? loadTexture;

function _prEnsureDisguiseTexture(path) {
  if (!path || _prDisguiseTextureCache.has(path) || _prDisguiseLoading.has(path)) return;
  _prDisguiseLoading.add(path);
  _prLoadTexture(path).then(tex => {
    _prDisguiseLoading.delete(path);
    if (!tex) return;
    _prDisguiseTextureCache.set(path, tex);
    for (const token of canvas.tokens?.placeables ?? []) token.renderFlags?.set({ refreshMesh: true });
  }).catch(err => {
    _prDisguiseLoading.delete(path);
    console.error("[perceived-reality] disguise texture failed to load:", path, err);
  });
}

function _prDisguiseEntryForViewer(tokenDoc, perspective) {
  if (perspective.seesTruth) return null;
  if (perspective.selfId && tokenDoc.id === perspective.selfId) return null;
  if (perspective.selfIds?.has(tokenDoc.id)) return null;
  const disguises = tokenDoc.getFlag(PR_MODULE_ID, PR_FLAG_DISGUISES) ?? {};
  for (const group of PR_PERCEPTION_GROUPS) {
    const entry = disguises[group.id];
    if (!entry?.enabled || !entry.img) continue;
    if (perspective.groups === null || perspective.groups.has(group.id)) return entry;
  }
  return null;
}

window.prClientDisguisePerspective = function() {
  const isGM = game.user?.isGM ?? false;
  if (!isGM) return { seesTruth: false, groups: prClientPerceivedGroups(), selfId: null };

  const override = window.prCaptureViewActive?.() ? null : window.prViewAsOverride;
  if (override?.mode === "all") return { seesTruth: true, groups: null, selfId: null };
  const seen = prPreviewedToken(override);
  if (seen) return { seesTruth: false, groups: prGroupsForTokenDoc(seen), selfId: seen.id };
  if (override?.mode === "group" && override.groupId) return { seesTruth: false, groups: new Set([override.groupId]), selfId: null };

  const seeAll = game.settings.get(PR_MODULE_ID, "gmSeeAllDisguises") ?? true;
  if (seeAll) return { seesTruth: true, groups: null, selfId: null };

  const controlled = (canvas.tokens?.controlled ?? []).map(t => t.document);
  if (!controlled.length) return { seesTruth: false, groups: null, selfId: null };

  return { seesTruth: false, groups: prGroupsForTokenDocs(controlled), selfId: null, selfIds: new Set(controlled.map(doc => doc.id)) };
};

window.prDisguiseFor = function(tokenDoc) {
  if (!tokenDoc) return null;
  return _prDisguiseEntryForViewer(tokenDoc, prClientDisguisePerspective());
};

window.prRefreshTokenDisguises = function() {
  if (!canvas?.scene) return;

  const perspective = prClientDisguisePerspective();

  for (const token of canvas.tokens?.placeables ?? []) {
    const entry = _prDisguiseEntryForViewer(token.document, perspective);
    if (entry) _prEnsureDisguiseTexture(entry.img);
    token.renderFlags?.set({ refreshState: true, refreshMesh: true });
  }
};

window.prDisguiseHoldsMesh = function(token) {
  return !!token?._prDisguised && !!token._prDisguiseTexture && token.mesh?.texture === token._prDisguiseTexture;
};

window.prSetRealTexture = function(token, texture) {
  if (prDisguiseHoldsMesh(token)) token._prRealTexture = texture;
};

Hooks.on("refreshToken", function(token) {
  if (!token.document) return;
  // core redraws every token on each movement frame
  if (!token._prDisguised && !token.document.getFlag(PR_MODULE_ID, PR_FLAG_DISGUISES)) return;

  const perspective = prClientDisguisePerspective();
  const entry = _prDisguiseEntryForViewer(token.document, perspective);

  if (entry) {
    // only record once
    if (!token._prDisguised) {
      token._prDisguised = true;
      token._prRealTexture = null;
      token._prRealBars = token.bars?.visible ?? true;
      token._prRealName = token.nameplate?.visible ?? true;
      token._prRealTint = token.border?.tint ?? null;
    }

    _prEnsureDisguiseTexture(entry.img);
    const tex = _prDisguiseTextureCache.get(entry.img);
    if (tex && token.mesh && token.mesh.texture !== PIXI.Texture.EMPTY) {
      if (!token._prRealTexture && token.mesh.texture !== tex) token._prRealTexture = token.mesh.texture;
      if (token.mesh.texture !== tex) token.mesh.texture = tex;
      token._prDisguiseTexture = tex;
    }

    if (token.bars) token.bars.visible = false;

    if (token.nameplate) {
      if (entry.hideNameplate) token.nameplate.visible = false;
      else if (entry.name) token.nameplate.text = entry.name;
    }

    if (entry.disposition && token.border) {
      const color = CONFIG.Canvas.dispositionColors[entry.disposition];
      if (color !== undefined) token.border.tint = color;
    }
  } else if (token._prDisguised) {
    if (token.mesh && token._prRealTexture) token.mesh.texture = token._prRealTexture;
    if (token.bars) token.bars.visible = token._prRealBars ?? true;
    if (token.nameplate) {
      token.nameplate.text = token.document.name;
      token.nameplate.visible = token._prRealName ?? true;
    }
    if (token.border && (token._prRealTint !== null) && (token._prRealTint !== undefined)) {
      token.border.tint = token._prRealTint;
    }
    token._prDisguised = false;
    token._prDisguiseTexture = null;
    token._prRealTexture = null;
    token._prRealBars = null;
    token._prRealName = null;
    token._prRealTint = null;
  }
});

Hooks.on("canvasReady", function() {
  // Foundry destroys textures between scenes
  _prDisguiseTextureCache.clear();
  _prDisguiseLoading.clear();
  prRefreshTokenDisguises();
});
Hooks.on("controlToken", function() { prRefreshTokenDisguises(); });
Hooks.on("updateToken", function(_doc, change) {
  if (change.flags?.[PR_MODULE_ID]) prRequestRefresh("prRefreshTokenDisguises");
});
