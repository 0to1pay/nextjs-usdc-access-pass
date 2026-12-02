export const languageNames = { en: 'English', ko: '한국어', 'zh-Hans': '简体中文', 'zh-Hant': '繁體中文' };

export function normalizeLanguage(value) {
  if (typeof value !== 'string') return null;
  const tag = value.trim().toLowerCase().replaceAll('_', '-');
  if (/^zh(?:-|$)/.test(tag)) {
    if (tag.includes('-hans')) return 'zh-Hans';
    if (tag.includes('-hant') || /-(?:tw|hk|mo)(?:-|$)/.test(tag)) return 'zh-Hant';
    return 'zh-Hans';
  }
  if (/^ko(?:-|$)/.test(tag)) return 'ko';
  if (/^en(?:-|$)/.test(tag)) return 'en';
  return null;
}

export function checkoutLanguage(query, accepted = '') {
  const preferred = accepted.split(',').map(range => {
    const [tag, weight] = range.trim().split(';');
    return {language: normalizeLanguage(tag), quality: weight ? Number(weight.trim().replace(/^q=/i, '')) : 1};
  }).filter(item => item.language && item.quality > 0 && item.quality <= 1)
    .sort((a, b) => b.quality - a.quality);
  return normalizeLanguage(query) || preferred[0]?.language || 'en';
}

export function publicDemoLinks(lang) {
  const query = '?lang=' + (normalizeLanguage(lang) || 'en');
  return {
    home: 'https://0to1pay.com/' + query,
    quickstart: 'https://0to1pay.com/docs/quickstart' + query,
  };
}

// Both the interactive checkout and the standalone member document use this control.
export function bindThemeToggle(button) {
  const page = document.documentElement;
  const colors = matchMedia('(prefers-color-scheme: dark)');
  const isDark = () => (page.dataset.theme || (colors.matches ? 'dark' : 'light')) === 'dark';
  function sync() {
    const dark = isDark();
    button.title = dark ? button.dataset.lightLabel : button.dataset.darkLabel;
    button.setAttribute('aria-label', button.title);
    button.querySelector('span').textContent = dark ? '☼' : '◐';
    button.hidden = false;
  }
  function toggle() {
    page.dataset.theme = isDark() ? 'light' : 'dark';
    try { localStorage.setItem('0to1pay.theme', page.dataset.theme); } catch {}
    sync();
  }
  sync();
  colors.addEventListener('change', sync);
  button.addEventListener('click', toggle);
  return () => {
    colors.removeEventListener('change', sync);
    button.removeEventListener('click', toggle);
  };
}

// Apply the site's saved color and language choices before checkout paints.
export const themeBootstrap = `(() => {
  const normalize = ${normalizeLanguage.toString()};
  const page = document.documentElement;
  let saved;
  try {
    const theme = localStorage.getItem('0to1pay.theme');
    if (theme === 'light' || theme === 'dark') page.dataset.theme = theme;
    saved = normalize(localStorage.getItem('0to1pay.language'));
  } catch {}
  const url = new URL(location.href);
  const explicit = normalize(url.searchParams.get('lang'));
  if (explicit) {
    page.lang = explicit;
    try { localStorage.setItem('0to1pay.language', explicit); } catch {}
    return;
  }
  const preferred = saved || (navigator.languages || [navigator.language]).map(normalize).find(Boolean);
  if (preferred && preferred !== page.lang) {
    url.searchParams.set('lang', preferred);
    window.stop();
    location.replace(url.href);
  }
})();`;

// The same icon works at the site root and on a mounted checkout.
export const brandIcon = 'data:image/svg+xml,' + encodeURIComponent(
  "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"48\" height=\"48\" viewBox=\"0 0 48 48\"><rect width=\"48\" height=\"48\" rx=\"11\" fill=\"#4055f5\"/><g fill=\"#fff\" transform=\"translate(0 4) skewY(-9)\"><path fill-rule=\"evenodd\" d=\"M10 11h15a2 2 0 0 1 2 2v23a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V13a2 2 0 0 1 2-2Zm4 6v15h7V17Z\"/><rect x=\"31\" y=\"11\" width=\"7\" height=\"27\" rx=\"1.5\"/></g></svg>"
);
