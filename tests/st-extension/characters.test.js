import { expect, it } from 'vitest';
import { bootPage, disposePage, page } from '../legacyPage';
import { getActiveCharacters, resolveSceneCharacters, importFromChatu8, resolveSizeForRatio, buildSceneDrawOptions } from '../../st-extension/st-workbench-illust/characters.js';

const a = { id: 'a', name: '阿澄', aliases: 'A Cheng|她', global: true };
const b = { id: 'b', name: '许蓝', aliases: 'Lan|她|我|他|它|你|男|女' };
const c = { id: 'c', name: '程远', aliases: '他' };
const settings = { characters: [a, b, c], cardBindings: { 林间: { enabledCharIds: ['a', 'b'], preset: 'forest' } } };

it('searches the workbench catalog through the Agent by name, series and trigger', async () => {
    bootPage();
    const rows = page.WB.CHARS;
    const size = rows.length;
    try {
        rows.push({ name: '测试角色', en: 'Test', cp: '测试作品', cpen: 'ExampleSeries', tr: 'hidden_trigger', tg: [] },
            { name: 'Legacy', zh: '旧版角色', game: '旧版作品', tag: 'legacy_trigger' });
        const search = async query => (await page.agentQuery({ mode: 'search', kind: 'characters', query, limit: 8 })).items;
        for (const q of ['Yuuka', '优香']) {
            expect(await search(q)).toContainEqual(expect.objectContaining({ name: '优香', cp: '蔚蓝档案' }));
        }
        expect(await search('sayaka')).toContainEqual(expect.objectContaining({ name: '美树沙耶香' }));
        for (const q of ['blue archive', '蔚蓝档案']) {
            expect((await search(q))[0].cp).toBe('蔚蓝档案');
        }
        for (const q of ['ExampleSeries', 'hidden trigger', '测试作品']) {
            expect((await search(q))[0].name).toBe('测试角色');
        }
        for (const q of ['旧版角色', '旧版作品', 'legacy trigger']) {
            expect((await search(q))[0].name).toBe('Legacy');
        }
    } finally {
        rows.length = size;
        disposePage();
    }
});

it('selects a unique union and matches model names before scanning for nontrivial references', () => {
    expect(getActiveCharacters(settings, '林间')).toEqual([a, b]);
    expect(getActiveCharacters(settings, '山下')).toEqual([a]);
    expect(resolveSceneCharacters({ characters: ['aCHENG', '阿 澄'], excerpt: '她和我向他挥手，男女' }, [a, b, c])).toEqual([a]);
    expect(resolveSceneCharacters({ characters: ['Lan'], anchor: '阿澄走近' }, [a, b, c])).toEqual([b, a]);
    expect(resolveSceneCharacters({ excerpt: '我告诉她，他看见它。' }, [a, b, c])).toEqual([]);
    expect(resolveSceneCharacters({ excerpt: '许 蓝拂过额头' }, [a, b])).toEqual([b]);
});

it('imports only text from Chatu8, preserves edits and bindings, and is idempotent', () => {
    const source = {
        characterPresets: {
            默认角色: { nameCN: '', characterTraits: '  ' },
            许蓝: { nameCN: '蓝', nameEN: 'Blue', characterTraits: 'red coat' },
            青鸟: { nameCN: '阿青||青|', nameEN: 'Blue Bird|青', characterTraits: 'wings,, blue,',
                facialFeatures: 'blue, green \\(eyes\\)', upperBodySFW: 'white \\(silk\\)', fullBodySFW: ',white (silk), boots',
                photoMedia: ['private'], audioMedia: ['private'], fullBodyNSFW: 'private' },
        },
        characterCommonPresets: { shared: { characters: ['青鸟'] } },
        characterEnablePresets: { forest: { bindCharacterCard: '林间', characters: ['许蓝', { characterPresetName: '青鸟' }] },
            other: { bindCharacterCard: '沙滩', characters: ['青鸟', 'missing'] } },
    };
    const before = JSON.stringify([source, settings]);
    const first = importFromChatu8(source, settings);
    expect(JSON.stringify([source, settings])).toBe(before);
    expect(first).toMatchObject({ importedCount: 1, updatedCount: 1, boundCards: 2 });
    const patch = first.settingsPatch;
    expect(patch.characters[1]).toMatchObject({ aliases: b.aliases, traits: 'red coat' });
    const bird = patch.characters[3];
    expect(bird).toMatchObject({ name: '青鸟', aliases: '阿青|青|Blue Bird', global: true,
        traits: 'wings, blue, green (eyes)', outfit: 'white (silk), boots' });
    expect(JSON.stringify(patch)).not.toContain('private');
    expect(patch.cardBindings.林间).toEqual({ enabledCharIds: ['a', 'b', bird.id], preset: 'forest' });
    expect(patch.cardBindings.沙滩.enabledCharIds).toEqual([bird.id]);
    expect(importFromChatu8(source, patch)).toMatchObject({ settingsPatch: patch, importedCount: 0, updatedCount: 0 });
});

it('fills only empty outfits and counts each updated character once', () => {
    const current = { characters: [{ ...a, traits: 'manual', outfit: '  ' }, { ...b, outfit: 'custom' }] };
    const source = { characterPresets: {
        阿澄: { characterTraits: 'other', upperBodySFW: 'scarf', fullBodySFW: 'scarf， boots' },
        许蓝: { fullBodySFW: 'dress' },
    } };
    const { settingsPatch, importedCount, updatedCount } = importFromChatu8(source, current);
    expect([importedCount, updatedCount]).toEqual([0, 1]);
    expect(settingsPatch.characters[0]).toMatchObject({ traits: 'manual', outfit: 'scarf, boots' });
    expect(settingsPatch.characters[1].outfit).toBe('custom');
    expect(current.characters[0].outfit).toBe('  ');
    expect(importFromChatu8(source, settingsPatch).updatedCount).toBe(0);
});

it.each([['9:16', 768, 1344], ['3:4', 896, 1152], ['1:1', 1024, 1024], ['16:9', 1344, 768], ['4:3', 1152, 896]])(
    'resolves %s for AI and explicit sizes', (ratio, width, height) => {
        expect(resolveSizeForRatio(ratio, 'ai')).toEqual({ width, height });
        expect(resolveSizeForRatio('invalid', ratio)).toEqual({ width, height });
        expect(resolveSizeForRatio(ratio, 'workbench')).toBeNull();
    });

it('prioritizes character, card, then global presets and respects custom workflows', () => {
    const s = { preset: 'default', ratioMode: 'ai', aiPreset: 'api', enginePreset: 'eng' };
    const card = { preset: 'local', ratioMode: 'workbench' };
    const actors = [{ preset: 'custom', loraName: 'bird', loraWeight: 0 }, { loraName: 'blue', loraWeight: 0.7 }];
    const meta = { drawing: [{ name: 'custom', custom: true }, { name: 'local', custom: false }] };
    expect(buildSceneDrawOptions(s, card, actors, '1:1', meta)).toEqual({
        preset: 'custom', ai_preset: 'api', engine_preset: 'eng', char_lora: { name: 'bird', w: 0 },
    });
    delete actors[0].preset;
    expect(buildSceneDrawOptions(s, card, actors, '9:16', meta)).toMatchObject({ preset: 'local', add_loras: [{ name: 'blue', w: 0.7 }] });
    expect(buildSceneDrawOptions(s, {}, [], '3:4')).toMatchObject({ preset: 'default', width: 896, height: 1152 });
    expect(buildSceneDrawOptions({}, {}, [], 'invalid')).toEqual({});
});

it('resolves local presets and keeps every matched LoRA even for a custom graph', () => {
    const cfg = { preset: 'global', ratioMode: 'ai', drawPresets: ['role', 'card', 'global'].map(name =>
        ({ name, comfy: { workflow: 'custom' } })) };
    const binding = { preset: 'card', ratioMode: '4:3' };
    const roles = [{ preset: 'role', loraName: 'red', loraWeight: 0 }, { loraName: 'blue', loraWeight: -0.2 }];
    expect(buildSceneDrawOptions(cfg, binding, roles, '3:4')).toEqual({
        preset: 'role', width: 1152, height: 896, char_lora: { name: 'red', w: 0 }, add_loras: [{ name: 'blue', w: -.2 }],
    });
    roles[0].preset = 'deleted';
    expect(buildSceneDrawOptions(cfg, binding, roles).preset).toBe('card');
    expect(buildSceneDrawOptions(cfg, {}, roles).preset).toBe('global');
});
