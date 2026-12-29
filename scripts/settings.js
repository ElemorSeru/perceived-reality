Hooks.once("init", () => {

  // Per group display label overrides
  for (const group of PR_PERCEPTION_GROUPS) {
    game.settings.register(PR_MODULE_ID, `label.${group.id}`, {
      name: "perceived-reality.Settings.GroupLabel.Name",
      hint: game.i18n.localize("perceived-reality.Settings.GroupLabel.Hint"),
      scope: "world",
      config: true,
      type: String,
      default: "",
    });
  }

  game.settings.register(PR_MODULE_ID, "momentLibrary", {
    scope: "world",
    config: false,
    type: Array,
    default: [],
  });

  game.settings.register(PR_MODULE_ID, "effectDetail", {
    name: game.i18n.localize("perceived-reality.Settings.EffectDetail.Name"),
    hint: game.i18n.localize("perceived-reality.Settings.EffectDetail.Hint"),
    scope: "client",
    config: true,
    type: String,
    choices: {
      full: game.i18n.localize("perceived-reality.Settings.EffectDetail.Full"),
      balanced: game.i18n.localize("perceived-reality.Settings.EffectDetail.Balanced"),
      light: game.i18n.localize("perceived-reality.Settings.EffectDetail.Light")
    },
    default: "full",
    onChange: () => { if (window.prApplyAtmosphereFromScene) prApplyAtmosphereFromScene(); }
  });

  game.settings.register(PR_MODULE_ID, "momentLibraryMigrated", {
    scope: "world",
    config: false,
    type: Boolean,
    default: false,
  });

  game.settings.register(PR_MODULE_ID, "atmosphereSections", {
    scope: "world",
    config: false,
    type: Boolean,
    default: false,
  });

  game.settings.register(PR_MODULE_ID, "soundClipLengths", {
    scope: "world",
    config: false,
    type: Boolean,
    default: false,
  });

  game.settings.register(PR_MODULE_ID, "soundClipsWaiting", {
    scope: "world",
    config: false,
    type: Array,
    default: [],
  });

  game.settings.register(PR_MODULE_ID, "fxLedger", {
    scope: "world",
    config: false,
    type: Array,
    default: [],
  });

  game.settings.register(PR_MODULE_ID, "updateCheckCache", {
    scope: "client",
    config: false,
    type: Object,
    default: null,
  });

  const ownScope = CONST.SETTING_SCOPES?.USER ?? "client";

  game.settings.register(PR_MODULE_ID, "gmSeeAll", {
    name: game.i18n.localize("perceived-reality.Settings.GmSeeAll.Name"),
    hint: game.i18n.localize("perceived-reality.Settings.GmSeeAll.Hint"),
    scope: ownScope,
    config: true,
    type: Boolean,
    default: true,
    // Re run perception immediately on save so visibility/dimming updates without needing to reload
    onChange: (_value, _options, userId) => {
      // v13+ sends every client another user's setting
      if (userId && userId !== game.user.id) return;
      prRefreshTokenPerception();
      prRefreshTilePerception();
      prRefreshLightPerception();
      prRefreshWallPerception();
      prRefreshRegionPerception();
    },
  });

  game.settings.register(PR_MODULE_ID, "gmSeeAllDisguises", {
    name: game.i18n.localize("perceived-reality.Settings.GmSeeAllDisguises.Name"),
    hint: game.i18n.localize("perceived-reality.Settings.GmSeeAllDisguises.Hint"),
    scope: ownScope,
    config: true,
    type: Boolean,
    default: true,
    onChange: (_value, _options, userId) => {
      if (userId && userId !== game.user.id) return;
      prRefreshTokenDisguises();
    },
  });

  game.settings.register(PR_MODULE_ID, "playersGrantGroups", {
    name: "perceived-reality.Settings.PlayersGrantGroups.Name",
    hint: "perceived-reality.Settings.PlayersGrantGroups.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: false,
    onChange: () => {
      prGuardApplyHud();
      if (canvas?.hud?.token?.rendered) canvas.hud.token.render();
    },
  });

});

const PR_GM_VIEW_SETTINGS = ["gmSeeAll", "gmSeeAllDisguises"];

Hooks.once("setup", () => {
  for (const key of PR_GM_VIEW_SETTINGS) {
    const setting = game.settings.settings.get(`${PR_MODULE_ID}.${key}`);
    if (setting) setting.config = game.user.isGM;
  }
});

Hooks.once("ready", async () => {
  if (!game.user.isGM) return;
  const world = game.settings.storage.get("world");
  for (const key of PR_GM_VIEW_SETTINGS) {
    const id = `${PR_MODULE_ID}.${key}`;
    const old = world.getSetting(id);
    const inBrowser = game.settings.storage.get("client").getItem(id);
    const own = CONST.SETTING_SCOPES?.USER ? world.getSetting(id, game.user.id) : inBrowser;
    try {
      const unset = own === null || own === undefined;
      if (unset && CONST.SETTING_SCOPES?.USER && inBrowser === "false") await game.settings.set(PR_MODULE_ID, key, false);
      if (!old || old._stats?.lastModifiedBy !== game.user.id) continue;
      if (old.value === false && unset) await game.settings.set(PR_MODULE_ID, key, false);
      await old.delete();
    } catch (err) {
      console.error("[perceived-reality] couldn't move the old " + key + " setting:", err);
    }
  }
});

// translations load after init, so fill in each group's letter
Hooks.once("i18nInit", () => {
  for (const group of PR_PERCEPTION_GROUPS) {
    const setting = game.settings.settings.get(`${PR_MODULE_ID}.label.${group.id}`);
    if (setting) setting.name = game.i18n.format("perceived-reality.Settings.GroupLabel.Name", { group: group.id.slice(-1).toUpperCase() });
  }
});

// Calling at render time and after "ready"
window.prGetGroupLabel = function(groupId) {
  const group = PR_PERCEPTION_GROUPS.find(g => g.id === groupId);
  if (!group) return groupId;
  const override = game.settings.get(PR_MODULE_ID, `label.${groupId}`);
  if (override && override.trim().length > 0) return override.trim();
  return game.i18n.localize(group.labelKey);
}
