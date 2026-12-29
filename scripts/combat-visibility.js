function _prCombatTokenGroups(combatant) {
  const groups = combatant?.token?.getFlag?.(PR_MODULE_ID, PR_FLAG_PERCEPTION_GROUPS);
  return Array.isArray(groups) ? groups : [];
}

Hooks.once("setup", () => {
  const Combatant = CONFIG.Combatant?.documentClass;
  if (!Combatant) return;
  let proto = Combatant.prototype;
  let descriptor = null;
  while (proto && !(descriptor = Object.getOwnPropertyDescriptor(proto, "visible"))) proto = Object.getPrototypeOf(proto);
  if (!descriptor?.get) {
    console.warn("[perceived-reality] Combatant#visible not found, the combat tracker shows every combatant.");
    return;
  }
  const original = descriptor.get;
  Object.defineProperty(Combatant.prototype, "visible", {
    configurable: true,
    get() {
      const visible = original.call(this);
      if (!visible || game.user?.isGM || this.isOwner) return visible;
      const groups = _prCombatTokenGroups(this);
      return !groups.length || prPerceives(prPerceptionView(), groups);
    }
  });
});

window.prRefreshCombatTracker = function() {
  if (!game.combat) return;
  ui.combat?.render();
  if (ui.combat?._popout?.rendered) ui.combat._popout.render();
};

Hooks.on("renderCombatTracker", (app, html) => {
  if (game.user?.isGM) return;
  const root = html instanceof HTMLElement ? html : html?.[0];
  const combat = app.viewed ?? game.combat;
  if (!root || !combat) return;
  const seenAs = new Map();
  for (const li of root.querySelectorAll("li.combatant[data-combatant-id]")) {
    const combatant = combat.combatants.get(li.dataset.combatantId);
    const entry = combatant?.token ? prDisguiseFor(combatant.token) : null;
    if (!entry) continue;
    seenAs.set(li, entry);
    const img = li.querySelector("img.token-image");
    if (img) {
      img.src = entry.img;
      // v12 lazy loads from data-src
      if (img.dataset.src) img.dataset.src = entry.img;
      img.alt = "";
    }
    const name = li.querySelector(".token-name span.name") ?? li.querySelector(".token-name .name, .token-name h4");
    if (name) {
      if (entry.hideNameplate) name.textContent = "";
      else if (entry.name) name.textContent = entry.name;
    }
  }
  // dnd5e 4.4+ builds group headers from the real combatants
  for (const group of root.querySelectorAll("li.combatant-group")) {
    const rows = [...group.querySelectorAll("li.combatant[data-combatant-id]")];
    const first = seenAs.get(rows[0]);
    if (!rows.some(li => seenAs.has(li))) continue;
    const alike = !!first && rows.every(li => {
      const entry = seenAs.get(li);
      return entry && (entry.img === first.img) && (entry.name === first.name) && (!!entry.hideNameplate === !!first.hideNameplate);
    });
    if (!alike) {
      group.before(...rows);
      group.remove();
      continue;
    }
    const img = group.querySelector(".group-header img");
    if (img) {
      img.src = first.img;
      img.alt = "";
    }
    const name = group.querySelector(".group-header .name");
    if (!name) continue;
    if (first.hideNameplate) name.textContent = "";
    else if (first.name) {
      const title = "DND5E.COMBAT.Group.Title";
      name.textContent = game.i18n.has(title) ? game.i18n.format(title, { name: first.name }) : first.name;
    }
  }
});

for (const hook of ["controlToken", "createActiveEffect", "updateActiveEffect", "deleteActiveEffect"]) {
  Hooks.on(hook, () => prRequestRefresh("prRefreshCombatTracker"));
}
Hooks.on("updateToken", (tokenDoc, change) => {
  if (change.flags?.[PR_MODULE_ID] || change.detectionModes) prRequestRefresh("prRefreshCombatTracker");
});

function _prIsInitiativeMessage(message) {
  return !!message.getFlag?.("core", "initiativeRoll")
    || message.system?.type === "initiative"
    || message.flags?.pf2e?.context?.type === "initiative";
}

Hooks.on("preCreateChatMessage", message => {
  if (!_prIsInitiativeMessage(message)) return;
  const speaker = message.speaker ?? {};
  const token = game.scenes?.get(speaker.scene)?.tokens.get(speaker.token);
  if (!token || !(token.getFlag(PR_MODULE_ID, PR_FLAG_PERCEPTION_GROUPS) ?? []).length) return;
  const gms = game.users.filter(u => u.isGM).map(u => u.id);
  message.updateSource({ whisper: gms });
});
