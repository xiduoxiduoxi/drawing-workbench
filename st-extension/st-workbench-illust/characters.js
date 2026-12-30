const clean = s => typeof s === 'string' ? s.trim() : '';
const key = s => clean(s).toLowerCase().replace(/\s+/g, '');
const names = c => [c.name, ...clean(c.aliases).split('|')].map(key).filter(Boolean);

export function getActiveCharacters(settings, cardKey) {
    const enabled = new Set(settings.cardBindings?.[cardKey]?.enabledCharIds);
    const active = new Map();
    for (const c of settings.characters || []) {
        if (clean(c.name) && (c.global || enabled.has(c.id))) active.set(c.id, c);
    }
    return [...active.values()];
}

export function resolveSceneCharacters(scene, activeChars) {
    const found = new Set();
    for (const name of scene.characters || []) {
        const wanted = key(name);
        const match = activeChars.find(c => key(c.name) === wanted)
            ?? activeChars.find(c => names(c).includes(wanted));
        if (match) found.add(match);
    }
    const text = key([scene.excerpt, scene.anchor].join('\n'));
    for (const c of activeChars) {
        if (names(c).some(s => [...s].length > 1 && text.includes(s))) found.add(c);
    }
    return [...found];
}

function uniqueFields(fields) {
    const values = new Map();
    for (const value of fields.map(clean)) {
        if (value && !values.has(key(value))) values.set(key(value), value);
    }
    return [...values.values()];
}

function mergeTags(...fields) {
    return uniqueFields(fields.flatMap(s => clean(s).replace(/\\+([()])/g, '$1').split(/[,，\n]+/))).join(', ');
}

function references(preset) {
    const entries = Array.isArray(preset) ? preset : preset?.characters;
    if (!Array.isArray(entries)) return [];
    return entries.map(c => key(c?.characterPresetName ?? c?.name ?? c)).filter(Boolean);
}

export function importFromChatu8(chatu8Settings = {}, currentSettings = {}) {
    const characters = (currentSettings.characters || []).map(c => ({ ...c }));
    const cardBindings = { ...currentSettings.cardBindings };
    const byName = new Map(characters.map(c => [key(c.name), c]));
    const ids = new Set(characters.map(c => c.id));
    const common = new Set(Object.values(chatu8Settings.characterCommonPresets || {}).flatMap(references));
    let importedCount = 0, updatedCount = 0, next = 1;
    for (const [label, entry] of Object.entries(chatu8Settings.characterPresets || {})) {
        if (!entry) continue;
        const src = typeof entry === 'string' ? { nameCN: entry } : entry;
        const name = clean(Array.isArray(chatu8Settings.characterPresets)
            ? src.name || src.nameCN || src.nameEN : label);
        const aliases = uniqueFields([src.nameCN, src.nameEN].flatMap(s => clean(s).split(/[|,，、;\n；]/))).join('|');
        const traits = mergeTags(src.characterTraits, src.facialFeatures);
        const outfit = mergeTags(src.upperBodySFW, src.fullBodySFW);
        if (!name || (name === '默认角色' && !traits && !outfit && !aliases)) continue;
        const global = common.has(key(name));
        const old = byName.get(key(name));
        if (old) {
            let changed = false;
            if (aliases && !clean(old.aliases)) { old.aliases = aliases; changed = true; }
            if (traits && !clean(old.traits)) { old.traits = traits; changed = true; }
            if (outfit && !clean(old.outfit)) { old.outfit = outfit; changed = true; }
            if (global && !old.global) { old.global = true; changed = true; }
            if (changed) updatedCount++;
            continue;
        }
        while (ids.has('chatu8-' + next)) next++;
        const c = { id: 'chatu8-' + next++, name, aliases, traits, outfit, global,
            preset: '', loraName: '', loraWeight: 1 };
        characters.push(c);
        byName.set(key(name), c);
        importedCount++;
    }
    const cards = new Set();
    for (const preset of Object.values(chatu8Settings.characterEnablePresets || {})) {
        const card = clean(preset?.bindCharacterCard);
        if (!card) continue;
        const enabled = references(preset).map(n => byName.get(n)?.id).filter(Boolean);
        if (!enabled.length) continue;
        const prev = Object.hasOwn(cardBindings, card) ? cardBindings[card] : {};
        const enabledCharIds = [...new Set([...(prev.enabledCharIds || []), ...enabled])];
        Object.defineProperty(cardBindings, card, { value: { ...prev, enabledCharIds },
            enumerable: true, configurable: true, writable: true });
        cards.add(card);
    }
    return { settingsPatch: { characters, cardBindings }, importedCount, updatedCount, boundCards: cards.size };
}

const sizes = {
    '9:16': [768, 1344], '3:4': [896, 1152], '16:9': [1344, 768],
    '4:3': [1152, 896], '1:1': [1024, 1024],
};

export function resolveSizeForRatio(ratio, ratioMode = 'ai') {
    if (ratioMode === 'workbench') return null;
    const selected = ratioMode === 'ai' ? ratio : ratioMode;
    if (!Object.hasOwn(sizes, selected)) return null;
    const [width, height] = sizes[selected];
    return { width, height };
}

export function buildSceneDrawOptions(settings, cardBinding = {}, matchedChars = [], sceneRatio, presetsMeta = {}) {
    const drawing = presetsMeta.drawing || settings.drawPresets || presetsMeta;
    const choices = [...matchedChars.map(c => c.preset), cardBinding.preset, settings.preset];
    const preset = choices.find(name => name && (!settings.drawPresets || drawing.some(p => p.name === name)))
        || settings.drawPresets?.[0]?.name;
    const options = { ...resolveSizeForRatio(sceneRatio, cardBinding.ratioMode || settings.ratioMode) };
    if (preset) options.preset = preset;
    if (settings.aiPreset) options.ai_preset = settings.aiPreset;
    if (settings.enginePreset) options.engine_preset = settings.enginePreset;
    const name = preset || presetsMeta.current;
    const meta = Array.isArray(drawing) ? drawing.find(p => p.name === name) : drawing[name];
    const loras = matchedChars.filter(c => clean(c.loraName)).map(c => ({
        name: clean(c.loraName), w: Number.isFinite(c.loraWeight) ? c.loraWeight : 1,
    }));
    if (loras.length) options.char_lora = loras[0];
    if (loras.length > 1 && (settings.drawPresets || (meta && !meta.custom))) options.add_loras = loras.slice(1);
    return options;
}
