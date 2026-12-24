import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

const listeners = [];
const window = { addEventListener: (...args) => listeners.push(args) };
const context = vm.createContext({ window, console, URLSearchParams, location: { search: '', hostname: 'example.org' }, localStorage: { getItem: () => null, setItem() {} }, setTimeout, clearTimeout });
for (const file of ['image-effects.js', 'image-panel.js']) vm.runInContext(readFileSync(new URL('../public/' + file, import.meta.url), 'utf8'), context);
const { EFFECTS, PRESETS, defaults, normalize, sameLook } = window.PPSSPPImageEffects;
const { parseStore, coreEffects } = window.PPSSPPImagePanel;
const plain = value => JSON.parse(JSON.stringify(value));

test('every preset is already normalized and the original preset has no effects', () => {
  for (const preset of Object.values(PRESETS)) assert.deepEqual(plain(normalize(preset.make())), plain(preset.make()));
  assert.ok(Object.values(PRESETS.original.make().fx).every(fx => !fx.on));
  for (const effect of EFFECTS) for (const p of effect.params) assert.ok(p.def >= p.min && p.def <= p.max, effect.id + '.' + p.key);
});
test('imported settings are clamped, unknown keys dropped and the order completed', () => {
  const result = plain(normalize({ enabled: false, order: ['cas', 'cas', 'constructor', 7], extra: 1,
    fx: { cas: { on: true, sharpness: 99, amount: 'x' }, bloom: { on: 1, radius: NaN }, evil: { on: true } } }));
  assert.equal(result.enabled, false);
  assert.deepEqual(result.order, ['cas', 'fxaa', 'deband', 'bloom', 'color']);
  assert.deepEqual(result.fx.cas, { on: true, sharpness: 1, amount: 0.8 });
  assert.equal(result.fx.bloom.on, false);
  assert.equal(result.fx.evil, undefined); assert.equal(result.extra, undefined);
  for (const bad of [null, 3, 'x', [], { fx: null }]) assert.deepEqual(plain(normalize(bad)), plain(defaults()));
});
test('turning everything off does not count as a different look', () => {
  assert.ok(sameLook({ ...PRESETS.clear.make(), enabled: false }, PRESETS.clear.make()));
  assert.ok(!sameLook(PRESETS.clear.make(), PRESETS.lowres.make()));
});
test('a damaged store falls back to defaults and refuses game keys as hotkey', () => {
  assert.deepEqual(plain(parseStore('{')), { version: 1, hotkey: 'Home', menuKey: 'Backquote', games: {}, presets: {} });
  assert.equal(parseStore('{"hotkey":"KeyZ"}').hotkey, 'Home');
  assert.equal(parseStore('{"hotkey":"F5"}').hotkey, 'Home');
  assert.equal(parseStore('{"hotkey":"F9"}').hotkey, 'F9');
  // The two keys never share one, also where ` already opened the settings.
  const { hotkey, menuKey } = parseStore('{"hotkey":"Backquote"}');
  assert.deepEqual([hotkey, menuKey], ['Home', 'Backquote']);
  assert.equal(parseStore('{"menuKey":"Home"}').hotkey, 'End');
  assert.ok(parseStore('{"games":{"NPJH50505":{"fx":{"cas":{"on":true}}}}}').games.NPJH50505.fx.cas.on);
});
test('effects enabled in the PPSSPP menu are listed from its settings file', () => {
  assert.deepEqual(plain(coreEffects('[Graphics]\nFoo = 1\n[PostShaderList]\nPostShader1 = FXAA\nPostShader2 = Bloom\n[PostShaderSetting]\nBloomSettingValue1 = 0.6\n')), ['FXAA', 'Bloom']);
  assert.deepEqual(plain(coreEffects('[PostShaderList]\r\nPostShader1 = FXAA\r\n')), ['FXAA']);
  assert.deepEqual(plain(coreEffects('[PostShaderList]\n[Other]\nPostShader1 = FXAA\n')), []);
  assert.deepEqual(plain(coreEffects('')), []);
});

test('effects share a pass only where the picture stays right', () => {
  const plan = ids => plain(window.PPSSPPImageEffects.planPasses(ids)).map(pass => pass.join('+')).join(' ');
  assert.equal(plan(['cas', 'deband']), 'cas+deband');
  assert.equal(plan(['cas', 'deband', 'bloom', 'color']), 'cas+deband+bloom+color');
  assert.equal(plan(['fxaa', 'cas', 'deband']), 'fxaa cas+deband'); // cas must see the smoothed neighbours
  assert.equal(plan(['color', 'cas']), 'color cas');
  assert.equal(plan(['color', 'bloom']), 'color bloom'); // the glow is made from the graded picture
  assert.equal(plan([]), '');
});
