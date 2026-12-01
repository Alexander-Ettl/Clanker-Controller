'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parse, palette, contrast, tuneSyntaxTheme, fallbackSyntaxTheme } = require('../media/theme-palette');

test('IDE palette parsing and absent-host fallback', () => {
  assert.deepEqual(parse('#abc'), [170, 187, 204, 1]);
  assert.deepEqual(parse('#0008'), [0, 0, 0, 136 / 255]);
  assert.deepEqual(parse('rgba(12, 24, 36, 0.5)'), [12, 24, 36, .5]);
  assert.equal(parse('not a colour'), null);
  assert.deepEqual(palette({}), {});
});

test('coloured host surfaces, buttons and status text stay readable without recolouring artwork', () => {
  for (const background of ['#18263a', '#fff4dc', '#808080']) {
    const colours = palette({ 'editor.background': background, 'editor.foreground': '#888888',
      'button.background': '#653589', 'button.foreground': '#68388b', 'editorError.foreground': '#777777' });
    assert.equal(colours['--chat-bg'], `rgb(${parse(background).slice(0, 3).join(', ')})`);
    assert.ok(contrast(parse(colours['--text-primary']), parse(colours['--chat-bg'])) >= 4.5);
    assert.ok(contrast(parse(colours['--text-primary']), parse(colours['--charcoal'])) >= 4.5);
    assert.ok(contrast(parse(colours['--on-strong']), parse(colours['--strong'])) >= 4.5);
    assert.ok(contrast(parse(colours['--fg-red']), parse(colours['--chat-bg'])) >= 4.5);
    assert.equal(colours['--claude-color'], undefined);
    assert.equal(colours['--sheen'], undefined);
  }
});

test('transparent host panels composite over the editor; high contrast surfaces are opaque', () => {
  const values = { 'editor.background': '#000000', 'editor.foreground': '#ffffff', 'editorWidget.background': '#ffffff20', 'contrastBorder': '#ffff00' };
  const colours = palette(values, true);
  assert.equal(colours['--charcoal'], 'rgb(32, 32, 32)');
  assert.equal(colours['--eo-surface'], colours['--charcoal']);
  assert.equal(colours['--charcoal-rim'], 'rgb(255, 255, 0)');
  const transparent = palette({ ...values, contrastBorder: '#00000000' }, true);
  assert.ok(contrast(parse(transparent['--charcoal-rim']), parse(transparent['--charcoal'])) >= 3);
});

test('light elevation brightens tinted panels while dark materials retain their previous values', () => {
  const values = { 'editor.background': '#e6e7ee', 'editorWidget.background': '#d9dbe5', 'editor.foreground': '#38405e' };
  const light = palette(values, false, true);
  const panel = light['--panel'].split(' ').map(Number), raised = light['--panel-raised'].split(' ').map(Number);
  assert.ok(panel.every((v, i) => v >= [217, 219, 229][i]));
  assert.ok(raised.every((v, i) => v >= panel[i]));
  assert.ok(contrast(parse(light['--text-primary']), raised) >= 4.5);
  assert.equal(light['--shadow-k'], '0.18');
  const dark = palette({ 'editor.background': '#172437', 'editorWidget.background': '#213149', 'editor.foreground': '#e4edf7' }, false, false);
  assert.equal(dark['--panel'], '33 49 73');
  assert.equal(dark['--panel-raised'], '47 62 85');
  assert.equal(dark['--shadow-k'], '1');
  assert.equal(palette(values, true, true)['--shadow-k'], '0');
});

test('tuneSyntaxTheme keeps readable native tokens verbatim and lifts low-contrast tokens on --code-bg', () => {
  const darkInput = {
    type: 'dark', bg: '#121212', fg: '#eeebe3',
    tokenColors: [
      { scope: ['keyword'], settings: { foreground: '#ff5a1f' } },
      { scope: ['entity.name.function'], settings: { foreground: '#7a6cf0' } }, // 4.01:1 on #212121
      { scope: ['comment', 'punctuation.definition.comment'], settings: { foreground: '#5c5a54', fontStyle: 'italic' } },
    ],
  };
  const tunedDark = tuneSyntaxTheme(darkInput, '#212121');
  assert.equal(tunedDark.tokenColors[0].settings.foreground, '#ff5a1f'); // already 5.65:1 -> untouched
  assert.notEqual(tunedDark.tokenColors[1].settings.foreground, '#7a6cf0');
  assert.ok(contrast(parse(tunedDark.tokenColors[1].settings.foreground), parse('#212121')) >= 4.6);
  assert.ok(contrast(parse(tunedDark.tokenColors[2].settings.foreground), parse('#212121')) >= 4.0);
  assert.equal(tunedDark.tokenColors[2].settings.fontStyle, 'italic');

  const lightInput = {
    type: 'light', bg: '#eeebe3', fg: '#121212',
    tokenColors: [
      { scope: ['keyword'], settings: { foreground: '#c84b1f' } }, // 4.02:1 on #dcdad2
      { scope: ['entity.name.function'], settings: { foreground: '#5e52c8' } }, // 3.93:1 on #dcdad2
    ],
  };
  const tunedLight = tuneSyntaxTheme(lightInput, '#dcdad2');
  for (const rule of tunedLight.tokenColors) {
    assert.ok(contrast(parse(rule.settings.foreground), parse('#dcdad2')) >= 4.6);
  }
});

test('fallbackSyntaxTheme provides readable dark and light token palettes', () => {
  for (const [light, bg] of [[false, '#111318'], [false, '#212121'], [true, '#f4f5f8'], [true, '#dcdad2']]) {
    const theme = tuneSyntaxTheme(fallbackSyntaxTheme(light), bg);
    assert.ok(contrast(parse(theme.fg), parse(bg)) >= 4.6);
    assert.ok(theme.tokenColors.length >= 10);
    for (const rule of theme.tokenColors) {
      const isComment = rule.scope.every(s => /comment/i.test(s));
      assert.ok(contrast(parse(rule.settings.foreground), parse(bg)) >= (isComment ? 4.0 : 4.6));
    }
  }
});
