const _PR_SOCKET = "module.perceived-reality";

// One shared overlay winner per stretch of time. Ties go to the most recent clip
function _prTrackSegments(moment, type, evaluate) {
  const clips = (moment.clips ?? []).filter(c => c.type === type);
  if (!clips.length) return [];

  const boundarySet = new Set([0]);
  for (const c of clips) {
    const start = c.start ?? 0;
    boundarySet.add(start);
    boundarySet.add(start + Math.max(c.dur ?? 0, 0.001));
  }
  const boundaries = Array.from(boundarySet).sort((a, b) => a - b);

  const windows = [];
  for (let i = 0; i < boundaries.length - 1; i++) {
    const wStart = boundaries[i];
    const wEnd = boundaries[i + 1];
    if (wEnd <= wStart) continue;
    const active = clips.filter(c => (c.start ?? 0) <= wStart && (c.start ?? 0) + Math.max(c.dur ?? 0, 0.001) > wStart);

    let winner = null;
    let bestSpecificity = -Infinity;
    for (const c of active) {
      const { eligible, specificity } = evaluate(c, wStart);
      if (!eligible) continue;
      const better = !winner || specificity > bestSpecificity ||
        (specificity === bestSpecificity && (c.start ?? 0) > (winner.start ?? 0));
      if (better) { winner = c; bestSpecificity = specificity; }
    }
    windows.push({ start: wStart, end: wEnd, winner });
  }

  const segments = [];
  for (const w of windows) {
    const last = segments[segments.length - 1];
    if (last && (last.winner?.id ?? null) === (w.winner?.id ?? null)) last.end = w.end;
    else segments.push({ start: w.start, end: w.end, winner: w.winner });
  }
  return segments;
}

let _prRunTimers = [];
let _prRunSerial = 0;
let _prRunFx = new Set();
let _prFxStops = 0;
let _prStateQueue = Promise.resolve();
const _prAtmoEndTimers = new Map();

function _prLater(fn, ms) {
  _prRunTimers.push(setTimeout(fn, ms));
}

function _prCancelRun() {
  for (const id of _prRunTimers) clearTimeout(id);
  _prRunTimers = [];
  _prRunSerial++;
}

const _prStateTimers = new Set();
let _prStateSerial = 0;

function _prCancelState() {
  for (const id of _prStateTimers) clearTimeout(id);
  _prStateTimers.clear();
  _prStateSerial++;
}

window.prCurrentRunId = function() {
  return _prRunSerial;
};

function _prEndRunFx(record) {
  if (!_prRunFx.delete(record)) return;
  prFxStopGlobal(record);
}

function _prScheduleTrack(moment, type, evaluate, playFn, stopFn) {
  for (const seg of _prTrackSegments(moment, type, evaluate)) {
    _prLater(() => {
      if (seg.winner) playFn(seg.winner, seg.end - seg.start);
      else stopFn();
    }, seg.start * 1000);
  }
}

function _prNarrationSpecificity(clip, moment, atTime) {
  const cfg = clip.config ?? {};
  const resolved = prResolveNarrationText(cfg, moment, atTime);
  return resolved && resolved !== (cfg.textDefault ?? "") ? 1 : 0;
}

function _prPresentMoment(moment) {
  _prCancelRun();

  _prScheduleTrack(moment, "narration",
    (clip, atTime) => ({ eligible: true, specificity: _prNarrationSpecificity(clip, moment, atTime) }),
    (clip, durSec) => prPlayNarrationClip(clip.config, durSec, moment, clip.start ?? 0),
    () => prClearNarrationLocal()
  );

  _prScheduleTrack(moment, "transition",
    (clip, atTime) => ({ eligible: prAudienceMatch(clip.config.audience, clip.config.group, moment, atTime), specificity: 0 }),
    (clip, durSec) => prPlayTransitionClip(clip.config, durSec),
    () => prStopTransitionLocal()
  );

  for (const clip of moment.clips ?? []) {
    const delay = (clip.start ?? 0) * 1000;
    if (clip.type === "sound") {
      _prLater(() => {
        if (prAudienceMatch(clip.config.audience, clip.config.group, moment, clip.start ?? 0)) {
          prPlaySoundClip(clip.config, clip.dur);
        }
      }, delay);
    } else if (clip.type === "fx" && clip.config.audience !== "all") {
      _prLater(() => {
        if (prAudienceMatch(clip.config.audience, clip.config.group, moment, clip.start ?? 0)) {
          prFxPlayLocal(clip);
        }
      }, delay);
    }
  }
}

// the server clock restarts when the world does
function _prScheduleAtmoEnds() {
  for (const timer of _prAtmoEndTimers.values()) clearTimeout(timer);
  _prAtmoEndTimers.clear();
  if (game.user !== game.users?.activeGM) return;
  for (const scene of game.scenes?.contents ?? []) {
    for (const [group, record] of Object.entries(scene.getFlag(PR_MODULE_ID, PR_ATMO_FLAG) ?? {})) {
      const endsAt = Number(record?.endsAt);
      if (!endsAt) continue;
      const wait = Math.min(Math.max(0, endsAt - Date.now()), 2147483647);
      _prAtmoEndTimers.set(`${scene.id}.${group}`, setTimeout(() => _prEndAtmosphere(scene.id, group, endsAt), wait));
    }
  }
}

async function _prEndAtmosphere(sceneId, group, endsAt) {
  const scene = game.scenes.get(sceneId);
  if (!scene || game.user !== game.users?.activeGM) return;
  if (Number(scene.getFlag(PR_MODULE_ID, PR_ATMO_FLAG)?.[group]?.endsAt) !== endsAt) return;
  if (Date.now() < endsAt) return _prScheduleAtmoEnds();
  await _prClearAtmosphereGroup(scene, group);
}

async function _prClearAtmosphereGroup(scene, group) {
  await scene.update(prUnsetKey(`flags.${PR_MODULE_ID}.${PR_ATMO_FLAG}`, group));
  if (scene.id === canvas?.scene?.id) prApplyAtmosphereFromScene();
}

function _prAtmoLeavesBehind(was, now) {
  if (!was || typeof was !== "object") return true;
  return Object.keys(was).some(k => !(k in now)
    || (was[k] && typeof was[k] === "object" && now[k] && typeof now[k] === "object" && _prAtmoLeavesBehind(was[k], now[k])));
}

const PR_MOMENT_GROUPS = "momentGroups";
function _prMomentGroupFlags() {
  return ["viewerGroups", PR_FLAG_PERCEPTION_GROUPS];
}

function _prMomentRecord(doc) {
  const stored = doc.getFlag(PR_MODULE_ID, PR_MOMENT_GROUPS) ?? {};
  const record = Object.fromEntries(_prMomentGroupFlags().map(flag => [flag, new Set(stored[flag] ?? [])]));
  record.disguises = new Map((stored.disguises ?? []).map(entry => [entry.group, entry.was ?? null]));
  record.light = stored.light ? { own: typeof stored.light.own === "boolean" ? stored.light.own : null, groups: Array.isArray(stored.light.groups) ? stored.light.groups : null } : null;
  return record;
}

function _prMomentRecordChange(doc, record) {
  const scope = `flags.${PR_MODULE_ID}`;
  if (_prMomentGroupFlags().every(flag => !record[flag].size) && !record.disguises.size && !record.light) {
    return doc.getFlag(PR_MODULE_ID, PR_MOMENT_GROUPS) ? prUnsetKey(scope, PR_MOMENT_GROUPS) : {};
  }
  const data = Object.fromEntries(_prMomentGroupFlags().map(flag => [flag, Array.from(record[flag])]));
  data.disguises = [...record.disguises].map(([group, was]) => ({ group, was }));
  // flag updates merge so removed lights need explicit nulls
  data.light = record.light ?? null;
  return { [`${scope}.${PR_MOMENT_GROUPS}`]: data };
}

async function _prMomentSetGroup(doc, flag, group, on) {
  const current = new Set(doc.getFlag(PR_MODULE_ID, flag) ?? []);
  const record = _prMomentRecord(doc);
  if (on && !current.has(group)) record[flag].add(group);
  if (!on) record[flag].delete(group);
  if (on) current.add(group);
  else current.delete(group);
  await doc.update({ [`flags.${PR_MODULE_ID}.${flag}`]: Array.from(current), ..._prMomentRecordChange(doc, record) }, { prMoment: true });
}

function _prMomentHandChange(doc, changes, options) {
  if (options?.prMoment || options?.prKeptFlags || !doc.getFlag(PR_MODULE_ID, PR_MOMENT_GROUPS)) return;
  const ours = changes?.flags?.[PR_MODULE_ID];
  if (!ours) return;
  const trusted = prGuardTrusts(game.user?.id);
  const record = _prMomentRecord(doc);
  let dropped = false;
  for (const flag of _prMomentGroupFlags()) {
    if (!trusted && flag === "viewerGroups") continue;
    let next;
    if (Array.isArray(ours[flag])) next = new Set(ours[flag]);
    // v12 and v13 delete with -=key, v14 uses ForcedDeletion
    else if ((`-=${flag}` in ours) || (flag in ours)) next = new Set();
    else continue;
    const had = new Set(doc.getFlag(PR_MODULE_ID, flag) ?? []);
    for (const group of [...record[flag]]) {
      if (had.has(group) === next.has(group)) continue;
      record[flag].delete(group);
      dropped = true;
    }
  }
  if (record.light && [PR_FLAG_LIGHT_OWN, PR_FLAG_LIGHT_GROUPS].some(flag => (flag in ours) || (`-=${flag}` in ours))) {
    record.light = null;
    dropped = true;
  }
  const looks = ours[PR_FLAG_DISGUISES];
  const allLooks = (`-=${PR_FLAG_DISGUISES}` in ours) || ((PR_FLAG_DISGUISES in ours) && (!looks || looks.constructor !== Object));
  for (const group of [...record.disguises.keys()]) {
    if (!allLooks && !(looks && ((group in looks) || (`-=${group}` in looks)))) continue;
    record.disguises.delete(group);
    dropped = true;
  }
  if (!dropped) return;
  // keys arrive dotted even though changes is already expanded
  const prefix = `flags.${PR_MODULE_ID}.`;
  for (const [path, value] of Object.entries(_prMomentRecordChange(doc, record))) ours[path.slice(prefix.length)] = value;
}

for (const type of ["Token", "Tile", "AmbientLight", "Wall"]) Hooks.on(`preUpdate${type}`, _prMomentHandChange);

async function _prMomentSetLight(tokenDoc, action, group) {
  if (!["add", "remove", "same", "own"].includes(action)) return;
  const state = prTokenLightState(tokenDoc);
  const next = prNextTokenLight(state, { type: action, group });
  const record = _prMomentRecord(tokenDoc);
  const stored = tokenDoc.getFlag(PR_MODULE_ID, PR_FLAG_LIGHT_OWN);
  record.light ??= { own: typeof stored === "boolean" ? stored : null, groups: state.saved };
  const scope = `flags.${PR_MODULE_ID}`;
  const data = { [`${scope}.${PR_FLAG_LIGHT_OWN}`]: next.own };
  if (Array.isArray(next.groups)) data[`${scope}.${PR_FLAG_LIGHT_GROUPS}`] = next.groups;
  await tokenDoc.update({ ...data, ..._prMomentRecordChange(tokenDoc, record) }, { prMoment: true });
}

async function _prExecuteStateClip(clip, scene) {
  const cfg = clip.config ?? {};
  try {
    if (clip.type === "perception") {
      for (const tokenId of cfg.tokenIds ?? []) {
        const tokenDoc = scene.tokens.get(tokenId);
        if (!tokenDoc) continue;
        await _prMomentSetGroup(tokenDoc, "viewerGroups", cfg.group, cfg.action === "grant");
        await prReconcileDetectionModes(tokenDoc);
      }
    } else if (clip.type === "object" && cfg.targetType === "tokenLight") {
      for (const id of cfg.ids ?? []) {
        const tokenDoc = scene.tokens.get(id);
        if (tokenDoc) await _prMomentSetLight(tokenDoc, cfg.action, cfg.group);
      }
    } else if (clip.type === "object") {
      const collections = { token: scene.tokens, tile: scene.tiles, light: scene.lights, wall: scene.walls };
      const collection = collections[cfg.targetType];
      if (!collection) return;
      for (const id of cfg.ids ?? []) {
        const doc = collection.get(id);
        if (!doc) continue;
        await _prMomentSetGroup(doc, PR_FLAG_PERCEPTION_GROUPS, cfg.group, cfg.action === "add");
      }
    } else if (clip.type === "atmosphere") {
      if (cfg.preset === "none") {
        await scene.update(prUnsetKey(`flags.${PR_MODULE_ID}.${PR_ATMO_FLAG}`, cfg.group));
      } else {
        const atmo = prAtmoToV2(cfg);
        const record = foundry.utils.deepClone({
          v: 2, preset: atmo.preset, mood: atmo.mood,
          bg: atmo.bg, fg: atmo.fg, pt: atmo.pt, glow: atmo.glow, ptGlow: atmo.ptGlow
        });
        if (cfg.autoEnd > 0) record.endsAt = Date.now() + cfg.autoEnd * 1000;
        // setFlag merges so replace it if old fields would staY
        const stored = scene.getFlag(PR_MODULE_ID, PR_ATMO_FLAG)?.[cfg.group];
        if (stored !== undefined && _prAtmoLeavesBehind(stored, record)) {
          await scene.update(prUnsetKey(`flags.${PR_MODULE_ID}.${PR_ATMO_FLAG}`, cfg.group));
        }
        const byGroup = foundry.utils.deepClone(scene.getFlag(PR_MODULE_ID, PR_ATMO_FLAG) ?? {});
        byGroup[cfg.group] = record;
        await scene.setFlag(PR_MODULE_ID, PR_ATMO_FLAG, byGroup);
      }
      if (scene.id === canvas?.scene?.id) prApplyAtmosphereFromScene();
      _prScheduleAtmoEnds();
    } else if (clip.type === "disguise") {
      const targetDocs = (cfg.action === "unset" && cfg.allTokens)
        ? (scene.tokens?.contents ?? [])
        : (cfg.tokenIds ?? []).map(id => scene.tokens.get(id)).filter(Boolean);
      for (const tokenDoc of targetDocs) {
        const existing = tokenDoc.getFlag(PR_MODULE_ID, PR_FLAG_DISGUISES) ?? {};
        if (cfg.action === "set") {
          const next = Object.assign({}, existing[cfg.group], {
            enabled: true, img: cfg.img, name: cfg.name,
            hideNameplate: !!cfg.hideNameplate, disposition: cfg.disposition || ""
          });
          const record = _prMomentRecord(tokenDoc);
          if (!record.disguises.has(cfg.group)) record.disguises.set(cfg.group, existing[cfg.group] ? foundry.utils.deepClone(existing[cfg.group]) : null);
          await tokenDoc.update({ [`flags.${PR_MODULE_ID}.${PR_FLAG_DISGUISES}.${cfg.group}`]: next, ..._prMomentRecordChange(tokenDoc, record) }, { prMoment: true });
        } else {
          const current = existing[cfg.group];
          if (current) {
            await tokenDoc.update({ [`flags.${PR_MODULE_ID}.${PR_FLAG_DISGUISES}.${cfg.group}.enabled`]: false }, { prMoment: true });
          }
        }
      }
    }
  } catch (err) {
    console.error("[perceived-reality] state step failed:", err);
  }

  canvas.perception?.update({ refreshVision: true, refreshLighting: true });
  prRefreshTilePerception();
  prRefreshLightPerception();
  prRefreshTokenPerception();
  prRefreshWallPerception();
  prRefreshTokenDisguises();
}

window.prRunMoment = function(moment, scene) {
  if (!game.user.isGM) {
    ui.notifications.warn(game.i18n.localize("perceived-reality.Moments.Notify.GMOnly"));
    return;
  }
  scene = scene ?? canvas.scene;
  if (!scene || !moment) return;

  game.socket.emit(_PR_SOCKET, { type: "pr-run-moment", moment });
  _prPresentMoment(moment);

  for (const clip of moment.clips ?? []) {
    if (clip.type === "fx") {
      if (clip.config?.audience !== "all") continue;
      if (!prFxAvailable()) {
        console.info("[perceived-reality] fxmaster not active; skipping fx clip");
        continue;
      }
      _prLater(async () => {
        const stops = _prFxStops;
        const record = await prFxPlayGlobal(clip, scene);
        if (!record) return;
        if (stops !== _prFxStops) {
          prFxStopGlobal(record);
          return;
        }
        _prRunFx.add(record);
        // separate timer so it ends even if replaced
        setTimeout(() => _prEndRunFx(record), Math.max(0.5, clip.dur ?? 0) * 1000);
      }, (clip.start ?? 0) * 1000);
      continue;
    }
    if (PR_CLIP_ROW[clip.type] !== "state") continue;
    const stateId = _prStateSerial;
    const timer = setTimeout(() => {
      _prStateTimers.delete(timer);
      _prStateQueue = _prStateQueue.then(() => {
        if (stateId === _prStateSerial) return _prExecuteStateClip(clip, scene);
      });
    }, (clip.start ?? 0) * 1000);
    _prStateTimers.add(timer);
  }
};

window.prRunMomentByName = function(nameOrId, scene) {
  scene = scene ?? canvas.scene;
  if (!scene) return;
  const moments = prGetMomentsForScene(scene.id);
  const moment = moments.find(m => m.id === nameOrId || m.name === nameOrId);
  if (!moment) {
    ui.notifications.warn(game.i18n.format("perceived-reality.Moments.Notify.NotFound", { name: nameOrId }));
    return;
  }
  prRunMoment(moment, scene);
};

async function _prMigrateSceneMoments() {
  if (game.user !== game.users.activeGM) return;
  if (game.settings.get(PR_MODULE_ID, "momentLibraryMigrated")) return;

  const all = prGetAllMoments();
  const seen = new Set(all.map(m => m.id));
  let changed = false;

  for (const scene of game.scenes?.contents ?? []) {
    const raw = scene.getFlag(PR_MODULE_ID, PR_MOMENT_FLAG);
    if (!Array.isArray(raw) || !raw.length) continue;
    for (const m of raw) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      all.push(Object.assign({}, m, { sceneId: scene.id }));
      changed = true;
    }
    await scene.unsetFlag(PR_MODULE_ID, PR_MOMENT_FLAG);
  }

  if (changed) await prSaveAllMoments(all);
  await game.settings.set(PR_MODULE_ID, "momentLibraryMigrated", true);
}

async function _prMigrateAtmospheres() {
  // active GM only so writes dont overlap
  if (game.user !== game.users.activeGM) return;
  if (game.settings.get(PR_MODULE_ID, "atmosphereSections")) return;

  const all = prGetAllMoments();
  let clips = 0;
  for (const moment of all) {
    for (const clip of moment.clips ?? []) {
      if (clip.type !== "atmosphere" || clip.config?.v === 2) continue;
      clip.config = prAtmoToV2(clip.config);
      clips++;
    }
  }
  if (clips) await prSaveAllMoments(all);

  let scenes = 0;
  for (const scene of game.scenes?.contents ?? []) {
    const byGroup = scene.getFlag(PR_MODULE_ID, PR_ATMO_FLAG);
    if (!byGroup || typeof byGroup !== "object") continue;
    const stale = Object.values(byGroup).some(cfg => cfg && typeof cfg === "object" && cfg.v !== 2);
    if (!stale) continue;
    const next = {};
    for (const [group, cfg] of Object.entries(byGroup)) {
      next[group] = cfg && typeof cfg === "object" ? prAtmoToV2(cfg) : cfg;
    }
    // setFlag merges so unset it first to replace it
    await scene.unsetFlag(PR_MODULE_ID, PR_ATMO_FLAG);
    await scene.setFlag(PR_MODULE_ID, PR_ATMO_FLAG, next);
    scenes++;
  }

  await game.settings.set(PR_MODULE_ID, "atmosphereSections", true);
  if (clips || scenes) {
    console.log("[perceived-reality] Atmospheres updated to the current format: " +
      clips + " saved clip(s), " + scenes + " scene(s).");
  }
}

function _prSoundLength(path) {
  return new Promise(resolve => {
    const audio = new Audio();
    const done = length => { clearTimeout(timer); audio.removeAttribute("src"); resolve(length); };
    const timer = setTimeout(() => done(null), 30000);
    audio.preload = "metadata";
    audio.addEventListener("loadedmetadata", () => done(Number.isFinite(audio.duration) ? audio.duration : 0));
    audio.addEventListener("error", () => done(0));
    audio.src = path;
  });
}

// through 1.2, unlooped sounds always played to the end
async function _prMigrateSoundClips() {
  if (game.user !== game.users.activeGM) return;
  const done = game.settings.get(PR_MODULE_ID, "soundClipLengths");
  const waiting = game.settings.get(PR_MODULE_ID, "soundClipsWaiting");
  if (done && !waiting.length) return;
  const unlooped = moments => moments.flatMap(m => m.clips ?? [])
    .filter(c => c.type === "sound" && c.config?.path && !c.config.loop && (!done || waiting.includes(c.id)));

  const lengths = new Map();
  for (const path of new Set(unlooped(prGetAllMoments()).map(c => c.config.path))) lengths.set(path, await _prSoundLength(path));

  const all = prGetAllMoments();
  const left = [];
  let clips = 0;
  for (const clip of unlooped(all)) {
    if (lengths.get(clip.config.path) === null) { left.push(clip.id); continue; }
    const length = Math.ceil((lengths.get(clip.config.path) ?? 0) * 10) / 10;
    if (length <= (clip.dur ?? 0)) continue;
    clip.dur = length;
    clips++;
  }
  if (clips) await prSaveAllMoments(all);
  if (left.length || waiting.length) await game.settings.set(PR_MODULE_ID, "soundClipsWaiting", left);
  if (!done) await game.settings.set(PR_MODULE_ID, "soundClipLengths", true);
  if (clips) console.log("[perceived-reality] " + clips + " sound clip(s) are now as long as their file, so they still play to the end.");
}

Hooks.on("deleteScene", async function(scene) {
  if (game.user !== game.users.activeGM) return;
  const all = prGetAllMoments();
  let changed = false;
  for (const m of all) {
    if (m.sceneId === scene.id) { m.sceneId = null; changed = true; }
  }
  if (changed) await prSaveAllMoments(all);
});

async function _prClearScenePerception(scene) {
  let cleared = 0;
  if (!scene) return cleared;
  const scope = `flags.${PR_MODULE_ID}`;

  for (const collection of [scene.tokens, scene.tiles, scene.lights, scene.walls]) {
    for (const doc of collection ?? []) {
      if (!doc.getFlag(PR_MODULE_ID, PR_MOMENT_GROUPS)) continue;
      const record = _prMomentRecord(doc);
      if (_prMomentGroupFlags().every(flag => !record[flag].size) && !record.light) continue;
      const changes = {};
      for (const flag of _prMomentGroupFlags()) {
        const current = doc.getFlag(PR_MODULE_ID, flag);
        if (record[flag].size && Array.isArray(current)) {
          const kept = current.filter(group => !record[flag].has(group));
          if (kept.length) changes[`${scope}.${flag}`] = kept;
          else Object.assign(changes, prUnsetKey(scope, flag));
        }
        record[flag].clear();
      }
      if (record.light) {
        const { own, groups } = record.light;
        if (own !== null) changes[`${scope}.${PR_FLAG_LIGHT_OWN}`] = own;
        else if (doc.getFlag(PR_MODULE_ID, PR_FLAG_LIGHT_OWN) !== undefined) Object.assign(changes, prUnsetKey(scope, PR_FLAG_LIGHT_OWN));
        if (groups) changes[`${scope}.${PR_FLAG_LIGHT_GROUPS}`] = groups;
        else if (doc.getFlag(PR_MODULE_ID, PR_FLAG_LIGHT_GROUPS) !== undefined) Object.assign(changes, prUnsetKey(scope, PR_FLAG_LIGHT_GROUPS));
        record.light = null;
      }
      Object.assign(changes, _prMomentRecordChange(doc, record));
      await doc.update(changes, { prMoment: true });
      if (collection === scene.tokens) await prReconcileDetectionModes(doc);
      cleared++;
    }
  }
  return cleared;
}

async function _prClearUnrecorded(kind, docs, unset, element) {
  const loc = key => game.i18n.localize("perceived-reality.Moments." + key);
  if (!docs.length) {
    ui.notifications.info(loc("Notify.NothingToClear"));
    return false;
  }
  const all = await foundry.applications.api.DialogV2.wait({
    classes: ["pr-mb-dialog"],
    window: { title: loc(`ClearLeft${kind}Title`) },
    content: `<p>${game.i18n.format(`perceived-reality.Moments.ClearLeft${kind}Content`, { count: docs.length })}</p>`,
    buttons: [
      { action: "clear", label: loc("ClearLeftAll"), icon: "fa-solid fa-trash", callback: () => true },
      { action: "keep", label: loc("ClearLeftKeep"), icon: "fa-solid fa-xmark", default: true, callback: () => false }
    ],
    rejectClose: false,
    ...prDialogWindow(element)
  });
  if (all !== true) return false;
  for (const doc of docs) {
    await doc.update(unset(doc), { prMoment: true });
    if (doc.documentName === "Token") await prReconcileDetectionModes(doc);
  }
  return true;
}

window.prStopMomentLocal = function() {
  _prCancelRun();
  _prCancelState();
  prStopTransitionLocal();
  prClearNarrationLocal();
  prStopMomentSoundsLocal();
  prFxStopAllLocal();
};

window.prStopMoment = function() {
  if (!game.user.isGM) return;
  game.socket.emit(_PR_SOCKET, { type: "pr-stop-moment" });
  prStopMomentLocal();
  _prFxStops++;
  for (const record of [..._prRunFx]) _prEndRunFx(record);
  ui.notifications.info(game.i18n.localize("perceived-reality.Moments.Notify.Stopped"));
};

window.prClearAllMomentEffects = async function() {
  if (!game.user.isGM) return;
  const scene = canvas?.scene;
  if (scene) {
    await scene.unsetFlag(PR_MODULE_ID, PR_ATMO_FLAG);
  }

  _prFxStops++;
  const records = new Map([..._prRunFx].map(record => [record.key, record]));
  for (const record of _prFxLedgerRead()) if (!records.has(record.key)) records.set(record.key, record);
  _prRunFx.clear();
  for (const record of records.values()) await prFxStopGlobal(record);

  game.socket.emit(_PR_SOCKET, { type: "pr-clear-overlay" });
  prStopMomentLocal();
  prClearOverlayLocal();
  ui.notifications.info(game.i18n.localize("perceived-reality.Moments.Notify.Cleared"));
};

window.prClearAllPerceptionState = async function(element) {
  if (!game.user.isGM) return;
  const scene = canvas?.scene;
  if (!await _prClearScenePerception(scene)) {
    const set = doc => _prMomentGroupFlags().filter(flag => doc.getFlag(PR_MODULE_ID, flag)?.length);
    const left = [scene?.tokens, scene?.tiles, scene?.lights, scene?.walls].flatMap(docs => [...(docs ?? [])]).filter(doc => set(doc).length);
    if (!await _prClearUnrecorded("Perception", left, doc => Object.assign({}, ...set(doc).map(flag => prUnsetKey(`flags.${PR_MODULE_ID}`, flag))), element)) return;
  }

  canvas.perception?.update({ refreshVision: true, refreshLighting: true });
  prRefreshTilePerception();
  prRefreshLightPerception();
  prRefreshTokenPerception();
  prRefreshWallPerception();

  ui.notifications.info(game.i18n.localize("perceived-reality.Moments.Notify.PerceptionCleared"));
};

async function _prClearSceneDisguises(scene) {
  let cleared = 0;
  if (!scene) return cleared;
  const looks = `flags.${PR_MODULE_ID}.${PR_FLAG_DISGUISES}`;

  for (const tokenDoc of scene.tokens ?? []) {
    const record = _prMomentRecord(tokenDoc);
    if (!record.disguises.size) continue;
    const current = tokenDoc.getFlag(PR_MODULE_ID, PR_FLAG_DISGUISES) ?? {};
    const removed = {};
    const restored = {};
    for (const [group, was] of record.disguises) {
      if (group in current) Object.assign(removed, prUnsetKey(looks, group));
      if (was) restored[`${looks}.${group}`] = was;
    }
    record.disguises.clear();
    // updates merge entries, so remove the disguise before restoring it
    await tokenDoc.update({ ...removed, ..._prMomentRecordChange(tokenDoc, record) }, { prMoment: true });
    if (Object.keys(restored).length) await tokenDoc.update(restored, { prMoment: true });
    cleared++;
  }
  return cleared;
}

window.prClearAllDisguises = async function(element) {
  if (!game.user.isGM) return;
  const scene = canvas?.scene;
  if (!await _prClearSceneDisguises(scene)) {
    const left = [...(scene?.tokens ?? [])].filter(doc => Object.keys(doc.getFlag(PR_MODULE_ID, PR_FLAG_DISGUISES) ?? {}).length);
    if (!await _prClearUnrecorded("Disguises", left, () => prUnsetKey(`flags.${PR_MODULE_ID}`, PR_FLAG_DISGUISES), element)) return;
  }

  prRefreshTokenDisguises();

  ui.notifications.info(game.i18n.localize("perceived-reality.Moments.Notify.DisguisesCleared"));
};

Hooks.once("ready", async function() {
  game.socket.on(_PR_SOCKET, function(data, senderId) {
    // the server relays socket messages from any user
    if (!game.users.get(senderId)?.isGM) return;
    if (data?.type === "pr-run-moment" && data.moment) _prPresentMoment(data.moment);
    if (data?.type === "pr-clear-overlay") { prStopMomentLocal(); prClearOverlayLocal(); }
    if (data?.type === "pr-stop-moment") prStopMomentLocal();
  });

  await _prMigrateSceneMoments();
  await _prMigrateAtmospheres();
  _prScheduleAtmoEnds();

  window.PerceivedRealityMoments = {
    open: (scene) => prOpenMomentBuilder(scene),
    run: (nameOrId, scene) => prRunMomentByName(nameOrId, scene),
    stop: () => prStopMoment(),
    catalog: () => prOpenMomentCatalog()
  };
  const mod = game.modules.get(PR_MODULE_ID);
  if (mod) mod.api = Object.assign(mod.api ?? {}, window.PerceivedRealityMoments);
  await _prMigrateSoundClips();
});

Hooks.on("updateScene", function(_scene, change) {
  if (foundry.utils.hasProperty(change, `flags.${PR_MODULE_ID}`)) _prScheduleAtmoEnds();
});
Hooks.on("userConnected", () => _prScheduleAtmoEnds());

Hooks.on("updateScene", function(scene, change) {
  if (!game.user.isGM || change.active !== true) return;
  const moments = prGetMomentsForScene(scene.id).filter(m => m.trigger === "activation");
  if (!moments.length) return;
  setTimeout(() => {
    if (game.user !== game.users.activeGM || !game.scenes.get(scene.id)?.active) return;
    prRunMoment({ ...moments[0], clips: moments.flatMap(moment => moment.clips ?? []) }, scene);
  }, 3000);
});

Hooks.once("init", function() {
  game.keybindings.register(PR_MODULE_ID, "openMomentBuilder", {
    name: "perceived-reality.Moments.KeybindOpen",
    editable: [{ key: "KeyM", modifiers: ["Control", "Shift"] }],
    restricted: true,
    onDown: () => { prOpenMomentBuilder(); return true; }
  });
});

function _prSceneContextEntryV12(entries) {
  entries.push({
    name: "perceived-reality.Moments.MenuOpen",
    icon: '<i class="fa-solid fa-wand-sparkles"></i>',
    condition: () => game.user.isGM,
    callback: (header) => {
      const li = header.closest(".directory-item");
      const id = li?.data?.("documentId") ?? li?.[0]?.dataset?.documentId;
      const scene = id ? game.scenes.get(id) : null;
      prOpenMomentBuilder(scene ?? undefined);
    }
  });
  entries.push({
    name: "perceived-reality.Moments.CatalogMenuOpen",
    icon: '<i class="fa-solid fa-table-cells-large"></i>',
    condition: () => game.user.isGM,
    callback: () => prOpenMomentCatalog()
  });
}

// v13 reads name, condition, and callback. v14 label, visible, and onClick
function _prSceneContextEntryV13(entries) {
  // navigation entries have sceneId directory entries entryId
  const openBuilder = target => {
    const el = target?.[0] ?? target;
    const id = el?.dataset?.sceneId ?? el?.dataset?.entryId;
    const scene = id ? game.scenes.get(id) : null;
    prOpenMomentBuilder(scene ?? undefined);
  };
  entries.push({
    name: "perceived-reality.Moments.MenuOpen",
    label: "perceived-reality.Moments.MenuOpen",
    icon: '<i class="fa-solid fa-wand-sparkles"></i>',
    condition: () => game.user.isGM,
    visible: () => game.user.isGM,
    callback: openBuilder,
    onClick: (event, target) => openBuilder(target)
  });
  entries.push({
    name: "perceived-reality.Moments.CatalogMenuOpen",
    label: "perceived-reality.Moments.CatalogMenuOpen",
    icon: '<i class="fa-solid fa-table-cells-large"></i>',
    condition: () => game.user.isGM,
    visible: () => game.user.isGM,
    callback: () => prOpenMomentCatalog(),
    onClick: () => prOpenMomentCatalog()
  });
}

Hooks.on("getSceneDirectoryEntryContext", (html, entries) => _prSceneContextEntryV12(entries));
Hooks.on("getSceneContextOptions", (app, entries) => _prSceneContextEntryV13(entries));

