console.log("[perceived-reality] Loading module...");

window.PR_MODULE_ID = "perceived-reality";

window.PR_MODULE_ICON = "fa-solid fa-eye-low-vision";

window.PR_FLAG_PERCEPTION_GROUPS = "perceptionGroups";

window.PR_FLAG_LIGHT_OWN = "lightOwn";

window.PR_FLAG_LIGHT_GROUPS = "lightGroups";

window.PR_GM_DIM_ALPHA = 0.5;

window.PR_GM_DIM_ALPHA_ICON = 0.2;

window.PR_PERCEPTION_GROUPS = [
  { id: "group-a", labelKey: "perceived-reality.Groups.A.Label", icon: "modules/perceived-reality/assets/icons/group-a.svg" },
  { id: "group-b", labelKey: "perceived-reality.Groups.B.Label", icon: "modules/perceived-reality/assets/icons/group-b.svg" },
  { id: "group-c", labelKey: "perceived-reality.Groups.C.Label", icon: "modules/perceived-reality/assets/icons/group-c.svg" },
  { id: "group-d", labelKey: "perceived-reality.Groups.D.Label", icon: "modules/perceived-reality/assets/icons/group-d.svg" },
  { id: "group-e", labelKey: "perceived-reality.Groups.E.Label", icon: "modules/perceived-reality/assets/icons/group-e.svg" },
  { id: "group-f", labelKey: "perceived-reality.Groups.F.Label", icon: "modules/perceived-reality/assets/icons/group-f.svg" },
];

// v14 deletes by operator; `-=` is gone in v16
window.prUnsetKey = function(parent, key) {
  const Deletion = foundry.data?.operators?.ForcedDeletion;
  return Deletion ? { [`${parent}.${key}`]: new Deletion() } : { [`${parent}.-=${key}`]: null };
};

// v14 opens new popups with unknown window ids
window.prDialogWindow = function(element) {
  const windowId = element?.ownerDocument?.defaultView?.id;
  return foundry.applications.detached?.windows?.has(windowId) ? { renderOptions: { window: { windowId } } } : {};
};

window.prStatusIdForGroup = function(groupId) {
  return `${PR_MODULE_ID}.${groupId}`;
};

window.prDetectionModeIdForGroup = function(groupId) {
  return `${PR_MODULE_ID}-detect-${groupId}`;
};

// Viewer fallback when nothing is controlled, players only.
window.prGetDefaultPlayerToken = function() {
  const placeables = canvas.tokens?.placeables ?? [];

  const characterId = game.user?.character?.id;
  if (characterId) {
    const own = placeables.find(t => t.actor?.id === characterId);
    if (own) return own;
  }

  return placeables.find(t => t.actor?.isOwner) ?? null;
};

const PR_SAVE_GRACE = 30000;
let _prSaveStalled = false;

// queue saves because Foundry skips updates matching stored data
function prSaveQueue(idle) {
  let last = Promise.resolve(), waiting = 0;
  const out = [];

  function send(save) {
    const mine = { save, landed: false, late: false };
    out.push(mine);
    mine.done = Promise.resolve().then(save).then(() => {
      _prSaveStalled = false;
      if (!mine.late) return;
      for (const newer of out.slice(out.indexOf(mine) + 1)) {
        queue(newer.save).catch(err => console.error("[perceived-reality] saving again after a slow save failed:", err));
      }
    }).finally(() => {
      mine.landed = true;
      while (out[0]?.landed) out.shift();
      if (!out.length && !waiting) idle?.();
    });
    mine.done.catch(() => {});
    return mine;
  }

  function queue(save) {
    waiting++;
    const turn = last.then(() => {
      waiting--;
      const mine = send(save);
      let timer;
      const grace = new Promise(resolve => {
        timer = setTimeout(() => {
          mine.late = true;
          if (!_prSaveStalled) ui.notifications.warn(game.i18n.localize("perceived-reality.Notify.StillSaving"));
          _prSaveStalled = true;
          resolve();
        }, PR_SAVE_GRACE);
      });
      return Promise.race([mine.done, grace]).finally(() => clearTimeout(timer));
    });
    last = turn.catch(() => {});
    return turn;
  }

  return queue;
}

// Stronger GM preview mismatch indicator
// one pass per frame, controlToken still runs immediately
const _prRefreshQueue = new Set();
let _prRefreshFrame = 0;

function _prRunRefreshQueue() {
  _prRefreshFrame = 0;
  const names = Array.from(_prRefreshQueue);
  _prRefreshQueue.clear();
  for (const name of names) {
    try {
      window[name]?.();
    } catch (err) {
      console.error(`[perceived-reality] ${name} failed during a coalesced refresh`, err);
    }
  }
}

window.prRequestRefresh = function(name) {
  if (!name) return;
  _prRefreshQueue.add(name);
  if (_prRefreshFrame) return;
  _prRefreshFrame = requestAnimationFrame(_prRunRefreshQueue);
};

// only used by tests and teardown
window.prFlushRefreshQueue = function() {
  if (_prRefreshFrame) cancelAnimationFrame(_prRefreshFrame);
  _prRunRefreshQueue();
};

window.prApplyDesaturation = function(obj, desaturate) {
  if (!obj) return;

  if (desaturate) {
    if (!obj._prDesatFilter) {
      const ColorMatrixFilter = PIXI.ColorMatrixFilter ?? PIXI.filters.ColorMatrixFilter;
      obj._prDesatFilter = new ColorMatrixFilter();
      obj._prDesatFilter.desaturate();
    }
    const filters = obj.filters ?? [];
    if (!filters.includes(obj._prDesatFilter)) obj.filters = [...filters, obj._prDesatFilter];
  } else if (obj.filters?.length) {
    const filters = obj.filters.filter(f => f !== obj._prDesatFilter);
    obj.filters = filters.length ? filters : null;
  }
};
