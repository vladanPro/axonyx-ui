import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const baselineRef = process.env.AXONYX_UI_BASELINE_REF;
function stylesheet(ref) {
  const read = file => ref
    ? execFileSync('git', ['show', `${ref}:src/css/${file}`], { cwd: root, encoding: 'utf8' })
    : readFileSync(resolve(root, 'src/css', file), 'utf8');
  return read('index.css').replace(/@import '\.\/([^']+)';/g, (_, file) => read(file));
}
const css = stylesheet();
const baselineCss = baselineRef ? stylesheet(baselineRef) : null;
const markup = size => `<form id="fixture" style="max-width:560px;margin:auto">
  <div class="ax-field"><label for="name">Name</label><input class="ax-input" id="name" name="name" data-size="${size}"></div>
  <div class="ax-field"><label for="status">Status</label><select class="ax-select" id="status" name="status" data-size="${size}">
    <option value="draft">Draft</option><option value="published">Published</option><option value="locked" disabled>Locked</option>
  </select></div>
  <div class="ax-field"><label for="summary">Summary</label><textarea class="ax-textarea" id="summary" name="summary" data-size="${size}"></textarea></div>
</form><label for="appearance">Appearance</label><select id="appearance" class="ax-select"><option>Light</option><option>Dark</option></select>
<input id="standalone-input" class="ax-input" aria-label="Standalone input">
<textarea id="standalone-textarea" class="ax-textarea" aria-label="Standalone textarea"></textarea>
<div id="input-group" class="ax-input-group">
  <span class="ax-input-addon">https://</span>
  <input id="grouped-input" class="ax-input" aria-label="Domain">
</div>`;

async function geometry(page) {
  return page.evaluate(() => Object.fromEntries(['name', 'status', 'summary'].map(id => {
    const node = document.getElementById(id);
    const css = getComputedStyle(node);
    return [id, { height: node.getBoundingClientRect().height, padding: css.padding,
      radius: css.borderRadius, font: css.font, resize: css.resize }];
  })));
}

const browser = await chromium.launch();
try {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    for (const style of ['plain', 'classic', 'alloy', 'forge']) {
      for (const palette of ['bronze', 'silver', 'gold']) {
        for (const size of ['sm', 'md', 'lg']) {
          const boundary = style === 'plain' ? '' : `data-foundry="${palette}" data-foundry-style="${style}"`;
          const html = styles => `<html ${boundary}><head><style>${styles}</style></head><body>${markup(size)}</body></html>`;
          let baseline;
          if (baselineCss) {
            await page.setContent(html(baselineCss));
            baseline = await geometry(page);
          }
          await page.setContent(html(css));
          if (baseline) assert.deepEqual(await geometry(page), baseline, `default changed: ${style}/${size}`);
          await page.locator('#fixture').evaluate(node => {
            node.style.cssText += ';--ax-input-min-height:44px;--ax-input-padding:0 12px;--ax-input-radius:6px;'
              + '--ax-select-min-height:48px;--ax-select-padding:0 36px 0 12px;--ax-select-radius:8px;'
              + '--ax-textarea-min-height:140px;--ax-textarea-padding:12px;--ax-textarea-radius:10px;--ax-textarea-resize:none';
          });
          const result = await geometry(page);
          assert.equal(result.name.height, 44);
          assert.equal(result.name.radius, '6px');
          assert.equal(result.status.height, 48);
          assert.equal(result.status.radius, '8px');
          assert.equal(result.status.padding, '0px 36px 0px 12px');
          assert.equal(result.summary.height, 140);
          assert.equal(result.summary.radius, '10px');
          assert.equal(result.summary.padding, '12px');
          assert.equal(result.summary.resize, 'none');
          await page.locator('#fixture').evaluate(node => {
            for (const key of ['--ax-select-min-height', '--ax-select-padding', '--ax-select-radius',
              '--ax-textarea-min-height', '--ax-textarea-padding', '--ax-textarea-radius', '--ax-textarea-resize']) {
              node.style.removeProperty(key);
            }
          });
          const inherited = await geometry(page);
          assert.equal(inherited.status.radius, '6px');
          assert.equal(inherited.status.padding, '0px 12px');
          assert.equal(inherited.summary.radius, '6px');
          assert.equal(inherited.summary.padding, '0px 12px');
          assert.equal(inherited.summary.resize, 'vertical');
          assert.deepEqual(await page.evaluate(() => ['status', 'summary'].map(id =>
            getComputedStyle(document.getElementById(id)).minHeight)), ['44px', '44px']);
          for (const id of ['name', 'status', 'summary']) {
            await page.locator(`label[for="${id}"]`).click();
            assert.equal(await page.locator(`#${id}`).evaluate(node => node === document.activeElement), true);
          }
          await page.locator('#name').fill('Foundry');
          const focusStyle = id => page.locator('#' + id).evaluate(node => {
            const css = getComputedStyle(node);
            return { outline: css.outlineStyle, border: css.borderColor, width: css.borderWidth, shadow: css.boxShadow };
          });
          const assertBorderOnly = async id => {
            await page.locator('#' + id).evaluate(node => node.blur());
            const before = await focusStyle(id);
            await page.locator('#' + id).focus();
            const after = await focusStyle(id);
            assert.equal(after.outline, 'none', `${id} must not add an outer outline`);
            assert.notEqual(after.border, before.border, `${id} must have a visible focus border`);
            assert.equal(after.width, before.width, `${id} must keep its existing border width`);
            assert.equal(after.shadow, before.shadow, `${id} must not add a focus shadow`);
            return after;
          };
          for (const id of ['name', 'status', 'summary', 'standalone-input', 'standalone-textarea']) {
            await assertBorderOnly(id);
          }
          const groupBefore = await focusStyle('input-group');
          await page.locator('#grouped-input').focus();
          await page.waitForFunction(before =>
            getComputedStyle(document.getElementById('input-group')).borderColor !== before,
          groupBefore.border, { timeout: 1000 });
          const groupAfter = await focusStyle('input-group');
          const groupedInput = await focusStyle('grouped-input');
          assert.notEqual(groupAfter.border, groupBefore.border, 'InputGroup must focus its wrapper border');
          assert.equal(groupAfter.shadow, groupBefore.shadow);
          assert.equal(groupedInput.width, '0px', 'InputGroup must not show a second border on the inner input');
          assert.equal(groupedInput.outline, 'none');
          for (const surface of ['', 'forged']) {
            await page.locator('#appearance').evaluate((node, surface) => { node.dataset.surface = surface; node.blur(); }, surface);
            const standalone = await assertBorderOnly('appearance');
            if (style !== 'plain') {
              await page.locator('#name').focus();
              assert.deepEqual(standalone, await focusStyle('name'), 'Standalone select must use the shared Foundry focus recipe');
            }
            await page.locator('#appearance').evaluate(node => node.setAttribute('aria-invalid', 'true'));
            await page.locator('#appearance').focus();
            const invalid = await focusStyle('appearance');
            assert.equal(invalid.outline, 'none');
            assert.notEqual(invalid.border, standalone.border, 'Standalone select must preserve error state');
            await page.locator('#appearance').evaluate(node => node.removeAttribute('aria-invalid'));
          }
          if (style !== 'plain') {
            await page.locator('#name').focus();
            const inputFocus = await focusStyle('name');
            await page.keyboard.press('Tab');
            assert.equal(await page.locator('#status').evaluate(node => node === document.activeElement), true);
            assert.deepEqual(await focusStyle('status'), inputFocus, 'Select focus must match the input border, without an outer ring');
            assert.equal((await focusStyle('status')).outline, 'none');
            assert.deepEqual(await geometry(page), inherited, 'Focus must not change field geometry');
            for (const id of ['name', 'status']) await page.locator('#' + id).evaluate(node => node.setAttribute('aria-invalid', 'true'));
            await page.locator('#name').focus();
            const inputError = await focusStyle('name');
            await page.keyboard.press('Tab');
            assert.deepEqual(await focusStyle('status'), inputError, 'Select focus must preserve the error border');
            assert.notEqual(inputError.border, inputFocus.border);
            for (const id of ['name', 'status']) await page.locator('#' + id).evaluate(node => node.removeAttribute('aria-invalid'));
          }
          await page.locator('#summary').fill('Editable summary');
          await page.locator('#status').selectOption('published');
          assert.deepEqual(await page.locator('#fixture').evaluate(node => Object.fromEntries(new FormData(node))),
            { name: 'Foundry', status: 'published', summary: 'Editable summary' });
          assert.equal(await page.locator('#status option[value="locked"]').evaluate(node => node.disabled), true);
          await page.locator('#summary').evaluate(node => { node.disabled = true; });
          assert.equal(await page.locator('#fixture').evaluate(node => new FormData(node).has('summary')), false);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
          console.log(`PASS form geometry ${width}px ${style}/${palette}/${size}${baseline ? ' + baseline' : ''}`);
        }
      }
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
} finally {
  await browser.close();
}
