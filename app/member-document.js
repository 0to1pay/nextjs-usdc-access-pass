import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bindThemeToggle, brandIcon, languageNames, publicDemoLinks, themeBootstrap } from './appearance.js';
import { checkoutCopy } from './checkout-copy.js';

const copy = {
  en: {
    switchLanguage:'Change language', unlocked:'Your Base Sepolia payment unlocked this issue.', order:'Order',
    membership: 'Developer pass', heading: 'Members’ edition', active: 'Your pass is active.',
    lesson: 'Reading a USDC payment', first: 'USDC on Base Sepolia uses six decimal places. A transfer of 10,000 atomic units appears in your wallet as 0.01 USDC.',
    second: 'Your wallet shows the network fee separately in test ETH. To see the token amount, recipient and fee for your own transfer, follow the transaction link in checkout.',
    locked: 'An active pass is required', recover: 'Already paid? Open checkout in the browser you used, or recover your purchase with the wallet that sent the USDC.',
    checkout: 'Back to checkout', guide: 'Open checkout', nav: 'Member navigation',
  },
  ko: {
    switchLanguage:'언어 변경', unlocked:'Base Sepolia 결제로 이 호를 열었습니다.', order:'주문',
    membership: '개발자 이용권', heading: '회원 콘텐츠', active: '이용권이 활성화됐습니다.',
    lesson: 'USDC 결제 금액 읽기', first: 'Base Sepolia의 USDC는 소수점 아래 여섯 자리까지 표시합니다. 거래에 최소 단위로 10,000이 기록되면 지갑에 표시되는 금액은 0.01 USDC입니다.',
    second: '지갑에는 네트워크 수수료가 테스트 ETH로 따로 표시됩니다. 내 거래의 금액과 수취 주소, 수수료는 결제 화면에서 내 거래 링크를 열어 확인할 수 있습니다.',
    locked: '활성 이용권이 필요합니다', recover: '이미 결제했다면 결제한 브라우저에서 주문을 여세요. 다른 브라우저를 사용 중이라면 USDC를 보낸 지갑으로 기존 구매를 복구할 수 있습니다.',
    checkout: '결제 화면으로 돌아가기', guide: '결제 화면 열기', nav: '회원 메뉴',
  },
  'zh-Hans': {
    membership:'开发者通行证', heading:'会员内容', active:'你的通行证已生效。', lesson:'如何查看 USDC 付款',
    first:'Base Sepolia 上的 USDC 有六位小数。转账 10,000 个最小单位，对应钱包中显示的 0.01 USDC。',
    second:'钱包会以测试 ETH 单独列出网络手续费。打开结账页面上的交易链接，即可查看转账金额、收款地址和手续费。',
    locked:'需要有效的通行证', recover:'已付款？请在付款时使用的浏览器中打开订单，或用转出 USDC 的钱包找回订单。',
    checkout:'返回结账页面', guide:'打开订单', nav:'会员导航', switchLanguage:'切换语言',
    unlocked:'你在 Base Sepolia 上的付款已解锁本期内容。', order:'订单号',
  },
  'zh-Hant': {
    membership:'開發者通行證', heading:'會員內容', active:'你的通行證已生效。', lesson:'如何查看 USDC 付款',
    first:'Base Sepolia 上的 USDC 有六位小數。轉帳 10,000 個最小單位，對應錢包中顯示的 0.01 USDC。',
    second:'錢包會以測試 ETH 另外列出網路手續費。開啟結帳頁面上的交易連結，即可查看轉帳金額、收款地址和手續費。',
    locked:'需要有效的通行證', recover:'已付款？請在付款時使用的瀏覽器中開啟訂單，或用轉出 USDC 的錢包找回訂單。',
    checkout:'返回結帳頁面', guide:'開啟訂單', nav:'會員導覽', switchLanguage:'切換語言',
    unlocked:'你在 Base Sepolia 上的付款已解鎖本期內容。', order:'訂單編號',
  },
};

let stylesheet;
async function memberStyles() {
  const assets = join(process.cwd(), 'app');
  const [css, fontFace, font] = await Promise.all([
    readFile(join(assets, 'checkout.css'), 'utf8'),
    readFile(join(assets, 'font.css'), 'utf8'),
    readFile(join(assets, 'fonts/dm-sans-latin.woff2')),
  ]);
  return fontFace.replace('./fonts/dm-sans-latin.woff2', 'data:font/woff2;base64,' + font.toString('base64')) + '\n' + css;
}

export function memberText(lang, order) {
  const t = copy[lang];
  if (!order.entitled) return t.locked + (lang === 'en' || lang === 'ko' ? '.' : '。');
  return t.heading + '\n\n' + t.unlocked + '\n' + t.order + ' ' + order.order_ref;
}

export async function memberResponse(lang, order, html) {
  const body = html ? await memberDocument(lang, order.entitled) : memberText(lang, order);
  return new Response(body, {
    status: order.entitled ? 200 : 403,
    headers: {
      'Content-Type': html ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8',
      'Content-Language': lang,
      'Cache-Control': html ? 'private, no-store, no-transform' : 'private, no-store',
    },
  });
}

export async function memberDocument(lang, entitled) {
  const t = copy[lang];
  const nav = checkoutCopy[lang];
  const links = publicDemoLinks(lang);
  const title = entitled ? t.heading : t.locked;
  const checkout = '../?lang=' + lang;
  stylesheet ??= await memberStyles();
  return `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark"><meta name="referrer" content="no-referrer"><link rel="icon" href="${brandIcon}"><title>${title} · 0to1pay</title>
<script>${themeBootstrap}</script><style>${stylesheet}</style></head>
<body>
<a class="site-skip" href="#content">${nav.skip}</a>
<header class="site-header"><nav class="site-bar" aria-label="${t.nav}">
<a class="wordmark" href="${links.home}" rel="noreferrer"><span class="wordmark-glyph" aria-hidden="true"></span>0to1pay</a>
<div class="site-links"><a href="${links.quickstart}" rel="noreferrer">${nav.docs}</a>
<details class="language-menu"><summary aria-label="${languageNames[lang]} · ${t.switchLanguage}">${languageNames[lang]}</summary><div>
${Object.entries(languageNames).map(([code, name]) => `<a lang="${code}" hreflang="${code}" href="?view=page&amp;lang=${code}"${code === lang ? ' aria-current="true"' : ''}>${name}</a>`).join('')}
</div></details><button class="theme-toggle" type="button" hidden data-light-label="${nav.lightMode}" data-dark-label="${nav.darkMode}"><span aria-hidden="true"></span></button></div>
</nav></header>
<main id="content" class="checkout" tabindex="-1"><header class="summary">
<p class="network">${t.membership}</p><h1>${title}</h1>${entitled ? `<p>${t.active}</p>` : ''}</header>
<div class="panel">${entitled ? `<article><h2>${t.lesson}</h2><p>${t.first}</p><p>${t.second}</p></article>` : `<p>${t.recover}</p>`}
<a class="${entitled ? 'secondary' : 'primary'}" href="${checkout}">${entitled ? t.checkout : t.guide}</a></div></main>
<script>(${bindThemeToggle.toString()})(document.querySelector('.theme-toggle'))</script></body></html>`;
}
