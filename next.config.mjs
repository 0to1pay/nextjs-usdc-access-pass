export default {
  basePath: process.env.NEXT_PUBLIC_BASE_PATH || '',
  async headers() {
    return [{
      source: '/',
      missing: [{type:'header', key:'rsc', value:'1'}, {type:'header', key:'next-action'}],
      headers: [{key:'Cache-Control', value:'private, no-cache, no-store, max-age=0, must-revalidate, no-transform'}],
    }];
  },
  experimental: { inlineCss: true },
  serverExternalPackages: ['@0to1pay/server-sdk', '@0to1pay/fulfillment-sdk', 'pg'],
};
