let _prTokenView = null;
const _prTokenTouched = new Set();
const _prTokenLightDim = new WeakSet();

window.prRefreshTokenPerception = function() {
  if (!canvas?.scene) return;

  _prTokenView = prPerceptionView();

  for (const token of canvas.tokens?.placeables ?? []) {
    _prTokenSyncLight(token);
    const groups = token.document.getFlag(PR_MODULE_ID, PR_FLAG_PERCEPTION_GROUPS);
    if (!groups?.length && !_prTokenTouched.has(token.id)) continue;
    token.renderFlags?.set({ refreshState: true });
  }
};

window.prTokenLightOwn = function(tokenDoc) {
  return tokenDoc?.getFlag(PR_MODULE_ID, PR_FLAG_LIGHT_OWN) === true;
};

window.prTokenLightSaved = function(tokenDoc) {
  const groups = tokenDoc?.getFlag(PR_MODULE_ID, PR_FLAG_LIGHT_GROUPS);
  return Array.isArray(groups) ? groups : null;
};

window.prTokenLightGroups = function(tokenDoc) {
  if (prTokenLightOwn(tokenDoc)) return prTokenLightSaved(tokenDoc) ?? [];
  const groups = tokenDoc?.getFlag(PR_MODULE_ID, PR_FLAG_PERCEPTION_GROUPS);
  return Array.isArray(groups) ? groups : [];
};

window.prTokenLightState = function(tokenDoc) {
  const token = tokenDoc?.getFlag(PR_MODULE_ID, PR_FLAG_PERCEPTION_GROUPS);
  return { own: prTokenLightOwn(tokenDoc), saved: prTokenLightSaved(tokenDoc), token: Array.isArray(token) ? token : [] };
};

function _prSameGroups(a, b) {
  const set = new Set(a);
  return set.size === new Set(b).size && b.every(g => set.has(g));
}

window.prNextTokenLight = function({ own, saved, token }, action) {
  const base = [...new Set(own ? (saved ?? []) : token)];
  const without = base.filter(g => g !== action.group);
  const kept = saved ? [...new Set(saved)] : null;
  switch (action.type) {
    case "chip": {
      const groups = without.length < base.length ? without : [...base, action.group];
      return { own: !_prSameGroups(groups, token), groups };
    }
    case "add": return { own: true, groups: base.includes(action.group) ? base : [...base, action.group] };
    case "remove": return { own: true, groups: without };
    case "own": return { own: true, groups: kept ?? [...new Set(token)] };
    case "same": return { own: false, groups: kept };
    case "link": return own ? { own: false, groups: kept } : { own: true, groups: kept ?? [...new Set(token)] };
  }
  return { own, groups: kept };
};

function _prTokenLightAllowed(token) {
  const groups = prTokenLightGroups(token.document);
  if (!groups.length) return true;
  const view = _prTokenView ?? (_prTokenView = prPerceptionView());
  if (view.preview) return true;
  return (!view.isGM && token.document.isOwner) || prPerceives(view, groups);
}

function _prPreviewed(view, tokenDoc) {
  return !!view.preview && (view.tokenDocs ?? []).some(doc => doc?.id === tokenDoc.id);
}

function _prTokenLightDimmed(token) {
  const groups = prTokenLightGroups(token.document);
  if (!groups.length) return false;
  const view = _prTokenView ?? (_prTokenView = prPerceptionView());
  return !!view.preview && !_prPreviewed(view, token.document) && !prPerceives(view, groups);
}

function _prTokenSyncLight(token) {
  if (typeof token._isLightSource !== "function") return;
  // v12 and v13 move lights to the config sheet's preview
  if (token.hasPreview && !token.renderable) return;
  const effects = canvas.effects;
  const on = !!(effects?.lightSources?.has(token.sourceId) || effects?.darknessSources?.has(token.sourceId));
  const lit = !!token._isLightSource();
  if (on !== lit || (lit && _prTokenLightDim.has(token) !== _prTokenLightDimmed(token))) token.initializeLightSource();
}

Hooks.once("setup", function() {
  const proto = CONFIG.Token.objectClass.prototype;
  const original = proto._isLightSource;
  if (typeof original !== "function") return;
  proto._isLightSource = function() { return original.call(this) && _prTokenLightAllowed(this); };
  const sourceData = proto._getLightSourceData;
  if (typeof sourceData !== "function") return;
  proto._getLightSourceData = function() {
    const data = sourceData.call(this);
    if (!_prTokenLightDimmed(this)) {
      _prTokenLightDim.delete(this);
      return data;
    }
    _prTokenLightDim.add(this);
    data.alpha = (data.alpha ?? 0.5) * PR_GM_DIM_ALPHA;
    data.luminosity = (data.luminosity ?? 0.5) * PR_GM_DIM_ALPHA;
    return data;
  };
});

Hooks.on("refreshToken", function(token) {
  const tokenGroups = token.document.getFlag(PR_MODULE_ID, PR_FLAG_PERCEPTION_GROUPS);
  const baseVisible = token.visible;

  if (!tokenGroups || tokenGroups.length === 0) {
    if (!_prTokenTouched.delete(token.id)) return;
    const baseAlpha = token.document.alpha ?? 1;
    token.visible = baseVisible;
    token.alpha = baseAlpha;
    if (token.mesh) { token.mesh.visible = baseVisible; token.mesh.alpha = baseAlpha; prApplyDesaturation(token.mesh, false); }
    return;
  }

  _prTokenTouched.add(token.id);
  const view = _prTokenView ?? (_prTokenView = prPerceptionView());

  const ownsIt = (!view.isGM && token.document.isOwner) || _prPreviewed(view, token.document);
  const matches = ownsIt || prPerceives(view, tokenGroups);

  if (view.preview) {
    // GM preview mode: stay selectable and dim instead of hiding
    const baseAlpha = token.document.alpha ?? 1;
    const dim = token.document.hidden || !matches;
    const alpha = dim ? Math.min(baseAlpha, PR_GM_DIM_ALPHA) : baseAlpha;
    token.visible = baseVisible;
    token.alpha = alpha;
    if (token.mesh) { token.mesh.visible = baseVisible; token.mesh.alpha = alpha; prApplyDesaturation(token.mesh, dim); }
    return;
  }

  const visible = baseVisible && matches;

  token.visible = visible;
  if (token.mesh) { token.mesh.visible = visible; prApplyDesaturation(token.mesh, false); }
  // v13+ draws movement paths even for hidden tokens
  if (!matches && token.ruler) token.ruler.visible = false;

  if (view.isGM) {
    const baseAlpha = token.document.alpha ?? 1;
    token.alpha = baseAlpha;
    if (token.mesh) token.mesh.alpha = baseAlpha;
  }
});

Hooks.on("canvasReady", function() { _prTokenTouched.clear(); prRefreshTokenPerception(); });
Hooks.on("controlToken", function() { prRefreshTokenPerception(); });
Hooks.on("updateToken", function(_doc, change) {
  if (change.detectionModes || change.flags?.[PR_MODULE_ID]) prRequestRefresh("prRefreshTokenPerception");
});
