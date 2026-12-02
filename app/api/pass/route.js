import { cookieName, readOrder } from '../../../lib/checkout.mjs';
import { checkoutLanguage } from '../../appearance.js';
import { memberResponse } from '../../member-document.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function GET(request) {
  const token = request.cookies.get(cookieName)?.value;
  const order = await readOrder(token && /^[\w-]{43}$/.test(token) ? token : null);
  const params = new URL(request.url).searchParams;
  const lang = checkoutLanguage(params.get('lang'), request.headers.get('accept-language') || '');
  return memberResponse(lang, order, params.get('view') === 'page');
}
