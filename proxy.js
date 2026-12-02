import {NextResponse} from 'next/server';
import {checkoutLanguage} from './app/appearance.js';

export function proxy(request) {
  const headers = new Headers(request.headers);
  headers.set('x-demo-language', checkoutLanguage(request.nextUrl.searchParams.get('lang'), headers.get('accept-language') || ''));
  return NextResponse.next({request: {headers}});
}

export const config = {matcher: ['/']};
