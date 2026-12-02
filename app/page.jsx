import {cookies,headers} from 'next/headers';
import {checkoutLanguage} from './appearance.js';
import {cookieName,readOrder} from '../lib/checkout.mjs';
import {checkoutCopy} from './checkout-copy.js';
import PassCheckout from './checkout.jsx';

export const dynamic = 'force-dynamic';

export async function generateMetadata({searchParams}) {
  const lang = checkoutLanguage((await searchParams).lang, (await headers()).get('accept-language') || '');
  const descriptions = {
    en:'Buy a pass for 0.01 test USDC on Base Sepolia or recover your existing purchase.',
    ko:'Base Sepolia에서 0.01 테스트 USDC로 이용권을 구매하거나 기존 구매를 복구하세요.',
    'zh-Hans':'在 Base Sepolia 上使用 0.01 测试 USDC 购买开发者通行证，或找回已有订单。',
    'zh-Hant':'在 Base Sepolia 上使用 0.01 測試 USDC 購買開發者通行證，或找回現有訂單。',
  };
  return {title:checkoutCopy[lang].title + ' · 0to1pay', description:descriptions[lang]};
}

export default async function Page({searchParams}) {
  const [query,jar,requestHeaders] = await Promise.all([searchParams,cookies(),headers()]);
  const lang = checkoutLanguage(query.lang, requestHeaders.get('accept-language') || '');
  const token = jar.get(cookieName)?.value;
  const hasSession = Boolean(token && /^[\w-]{43}$/.test(token));
  // A returning buyer sees their own status in the first private HTML response.
  // New browsers obtain the HttpOnly guest cookie from the checkout GET route.
  const initialOrder = hasSession ? await readOrder(token).catch(() => null) : {entitled:false};
  return <PassCheckout lang={lang} initialOrder={initialOrder} initialNow={Date.now()} sessionReady={hasSession && initialOrder !== null}/>;
}
