import test from 'node:test';
import assert from 'node:assert/strict';
import {checkoutLanguage, languageNames, publicDemoLinks, themeBootstrap} from '../app/appearance.js';
import {checkoutCopy} from '../app/checkout-copy.js';
import {memberDocument, memberResponse, memberText} from '../app/member-document.js';
import {runInNewContext} from 'node:vm';

test('query language, script and region aliases, and browser preferences', () => {
  for (const [query, accepted, expected] of [
    ['zh-CN','en','zh-Hans'], ['zh-TW','en','zh-Hant'], ['zh-Hans-TW','','zh-Hans'],
    [null,'fr-FR,zh-HK;q=0.9,zh-CN;q=0.2','zh-Hant'],
    [null,'zh-TW;q=0,zh-CN;q=0.1,ko;q=0.8','ko'], ['ko','en','ko'], ['bad','ja','en'],
  ]) assert.equal(checkoutLanguage(query, accepted), expected);
});

test('all checkout states have translated text in each language', () => {
  for (const lang of Object.keys(languageNames)) {
    assert.deepEqual(Object.keys(checkoutCopy[lang]).sort(), Object.keys(checkoutCopy.en).sort());
    for (const text of Object.values(checkoutCopy[lang])) assert.ok(text.trim());
  }
});

test('member page, locked response and downloadable text preserve locale', async () => {
  for (const lang of Object.keys(languageNames)) {
    const entitled = await memberDocument(lang, true);
    const locked = await memberDocument(lang, false);
    for (const html of [entitled, locked]) {
      assert.ok(html.includes('<html lang="' + lang + '">'));
      assert.ok(html.includes('href="../?lang=' + lang + '"'));
      assert.ok(html.includes('href="#content">' + checkoutCopy[lang].skip));
      assert.ok(html.includes('id="content"'));
      const summary = html.match(/<summary aria-label="([^"]+)">([^<]+)<\/summary>/);
      assert.equal(summary?.[2], languageNames[lang]);
      assert.ok(summary[1].startsWith(summary[2] + ' · '));
      assert.ok(html.includes('href="https://0to1pay.com/?lang=' + lang + '" rel="noreferrer"'));
      assert.ok(html.includes('href="https://0to1pay.com/docs/quickstart?lang=' + lang + '" rel="noreferrer"'));
      assert.ok(html.includes('<meta name="referrer" content="no-referrer">'));
    }
    for (const other of Object.keys(languageNames)) assert.ok(locked.includes('lang=' + other + '"'));
    assert.ok(memberText(lang, {entitled:true,order_ref:'order-12'}).endsWith('order-12'));
    assert.ok(!memberText(lang, {entitled:false}).includes('order-12'));
    if (lang.startsWith('zh')) assert.ok(!locked.includes('An active pass is required'));
  }
});

test('public navigation only exposes a canonical language', () => {
  assert.deepEqual(publicDemoLinks('zh-TW'), {
    home:'https://0to1pay.com/?lang=zh-Hant',
    quickstart:'https://0to1pay.com/docs/quickstart?lang=zh-Hant',
  });
  assert.equal(publicDemoLinks('xx&order=private').quickstart, 'https://0to1pay.com/docs/quickstart?lang=en');
});

test('member responses keep both outcomes private and prevent transformation of HTML', async () => {
  for (const entitled of [true, false]) for (const html of [true, false]) {
    const response = await memberResponse('ko', {entitled, order_ref:'order-12'}, html);
    assert.equal(response.status, entitled ? 200 : 403);
    assert.equal(response.headers.get('content-language'), 'ko');
    assert.equal(response.headers.get('content-type'), html ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8');
    assert.equal(response.headers.get('cache-control'), html ? 'private, no-store, no-transform' : 'private, no-store');
  }
});

test('member theme control follows the device until the buyer chooses a preference', async () => {
  const html = await memberDocument('ko', false);
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)[1];
  const saved = new Map(), dataset = {}, icon = {};
  const button = Object.assign(new EventTarget(), {
    hidden:true, dataset:{lightLabel:checkoutCopy.ko.lightMode, darkLabel:checkoutCopy.ko.darkMode},
    setAttribute(name, value) { this[name] = value; }, querySelector() { return icon; },
  });
  const colors = Object.assign(new EventTarget(), {matches:true});
  runInNewContext(script, {
    document:{documentElement:{dataset},querySelector:() => button},
    localStorage:{setItem:(key, value) => saved.set(key, value)}, matchMedia:() => colors,
  });
  assert.equal(button.hidden, false);
  assert.equal(button['aria-label'], checkoutCopy.ko.lightMode);
  colors.matches = false;
  colors.dispatchEvent(new Event('change'));
  assert.equal(button['aria-label'], checkoutCopy.ko.darkMode);
  button.dispatchEvent(new Event('click'));
  assert.equal(saved.get('0to1pay.theme'), 'dark');
  assert.equal(dataset.theme, 'dark');
  colors.dispatchEvent(new Event('change'));
  assert.equal(button['aria-label'], checkoutCopy.ko.lightMode);
});

test('saved Chinese language survives brand navigation and explicit selection wins', () => {
  function bootstrap(search) {
    let next;
    const element = {lang:'en',dataset:{}};
    const location = {href:'https://example.test/demo' + search,replace(url) {next = url;}};
    const localStorage = {getItem:()=> 'zh-TW',setItem() {}};
    runInNewContext(themeBootstrap,{URL,location,document:{documentElement:element},window:{stop() {}},
      navigator:{languages:['en-US']},localStorage});
    return [element.lang,next];
  }
  assert.deepEqual(bootstrap('?lang=zh-CN'), ['zh-Hans',undefined]);
  assert.deepEqual(bootstrap(''), ['en','https://example.test/demo?lang=zh-Hant']);
});
