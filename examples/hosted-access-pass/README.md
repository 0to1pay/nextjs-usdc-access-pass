# Grant a pass after a hosted USDC or USDT payment

[한국어](README.ko.md)

Connect a fixed-price hosted payment link to a Next.js app that already authenticates its members. The webhook receives a signed command, then the merchant worker records the pass for the paying wallet. Your existing server can then protect a page or download by looking up the wallet verified for the current member. The test profile collects Base Sepolia test USDC. The same app and project can also take live Ethereum USDC or USDT, Base native USDC and TRON USDT.

### Set up the merchant worker

1. Use Node.js 22.20+ and PostgreSQL. Give this worker its own database or schema in your existing PostgreSQL deployment. Use one schema per checkout profile and keep the root demo on its own schema.
2. In the [test dashboard](https://0to1pay.com/merchant?lang=en#payment-links), configure Base Sepolia receiving addresses and a dedicated HTTPS webhook for `fulfillment.requested`. Create the fixed-price link with that endpoint. See the [hosted link guide](https://0to1pay.com/guides/hosted-payment-links?lang=en) for the buyer button and wallet recovery.
3. From this folder run `npm ci` and `cp .env.example .env`. Set the database URL and the test project's merchant and project IDs. Use a project test API key with `fulfillment:execute` and `fulfillment:results`. Copy the endpoint's signing key ID and base64url signing secret to `WEBHOOK_KEY_ID` and `WEBHOOK_SECRET`. Set `HOSTED_LINK_ID` to the UUID in the issued link and `HOSTED_PRODUCT_REF` to its exact product code. Load these variables on the server only.
4. To enable real payments after the operator opens the selected network and the project has an active paid subscription, configure a separate product link, webhook and `sp_live_` project key in the live dashboard. Copy their credentials to the matching `LIVE_*` settings, including the live schema in `LIVE_DATABASE_URL`. Use the same `MERCHANT_ID` and `PROJECT_ID`.
5. Run `npm run migrate`, then start `npm run worker` alongside your app. One worker process picks up both profiles when configured. Use each buyer-facing URL from the dashboard on its corresponding purchase button.

### Connect the two handlers

Copy this folder into the Next.js server project, install its dependencies there or retain the nested package, and make one server-only module available to your routes. The two functions in `my-app/auth` below are adapters to **your** existing login and verified-wallet store.

```js
// lib/hosted-pass.js
import 'server-only';
import { configureHostedPass, connectDatabase } from '../examples/hosted-access-pass/service.mjs';
import { currentMember, verifiedWalletForMember } from './my-app/auth';

export const hostedPass = configureHostedPass(connectDatabase(), async request => {
  const member = await currentMember(request);
  if (!member) return null;
  return verifiedWalletForMember(member.id); // {network_id: 'eip155:84532', address} or null
});
```

```js
// app/api/webhooks/0to1pay/route.js — register this HTTPS URL on the dedicated endpoint
import { hostedPass } from '@/lib/hosted-pass';
export const runtime = 'nodejs';
export const POST = hostedPass.webhook;
```

```js
// app/api/member-download/route.js — check the grant on the protected resource itself
import { hostedPass } from '@/lib/hosted-pass';
import { openMemberDownload } from '@/lib/my-app/content';
export const runtime = 'nodejs';
export async function GET(request) {
  const access = await hostedPass.access(request);
  if (!access.ok) return access;
  return openMemberDownload(); // return the protected file with private, no-store caching
}
```

Your app must authenticate the current member and verify wallet ownership before returning a wallet. For example, have the signed-in member sign an expiring, one-time challenge bound to your origin, session, network and wallet. Consume it once on the server and keep the association unique. The example reads that association through your adapter. It supplies no login or license key. A purchase can arrive before account linking. Once linked, only the original paying wallet can read that grant. The access check returns 401 for a missing authenticated wallet, 403 for a different wallet or no active pass, and 200 for access. A query-supplied user ID, wallet, order number or transaction hash grants no access.

For live orders call `configureHostedPass(connectDatabase('live'), verifiedWallet, 'live')` and bind its webhook to a distinct path on your app. The verified-wallet adapter must return the network ID and address of the paying wallet. Preserve TRON Base58Check capitalization. Use the live profile's access handler to protect the real product.

### Configure payment networks

| Live network | Network ID | Asset |
| --- | --- | --- |
| Ethereum | `eip155:1` | `stable:USDC` or `stable:USDT` |
| Base | `eip155:8453` | `stable:USDC` (native) |
| TRON | `tron:728126428` | `stable:USDT` |

For one live rail set `LIVE_NETWORK_ID` and `LIVE_ASSET`. Leaving both unset keeps the existing Base USDC default. On Ethereum select the asset explicitly. All four use six decimals (2.50 tokens = `2500000`). In test mode the corresponding settings are `NETWORK_ID` and `ASSET` for Base Sepolia, Ethereum Sepolia USDC or TRON Nile USDT.

To offer multiple reusable links for the same pass, create one dashboard link per network and asset with the same product reference and dedicated fulfillment endpoint. Set `LIVE_HOSTED_LINKS_JSON` to the array in `.env.example` with your issued link IDs. One worker can fulfill all those links. Each new buyer quote consumes one registered merchant receiving address, including quotes that expire. Monitor the pool and replenish it using the merchant API.

### Create a hosted session for an individual order

For Ethereum USDT, a server-owned route can call `configureOrderPass(connectDatabase('live'), 'live', {networkId:'eip155:1', asset:'stable:USDT'})`. Instantiate the other rails with the identifiers above in the same process. Bind the merchant’s selected rail to the order before starting checkout.

Use the same app and database profiles. Choose the test or live profile in the merchant's server-side route. Configure `ORDER_TITLE` and `ORDER_AMOUNT_ATOMIC` for test, and the matching `LIVE_ORDER_*` values for live. Amounts use six decimal places. Use `payments:write` to issue sessions and `payments:read` to verify payments. Each profile needs a signing key for a dedicated `payment.decision_changed` webhook. Your app can also check the current payment when a signed-in customer returns.

```js
// lib/order-passes.js
import 'server-only';
import { configureOrderPass, connectDatabase } from '../examples/hosted-access-pass/service.mjs';

export const livePass = configureOrderPass(connectDatabase('live'), 'live');
```

```js
// app/api/live/orders/[reference]/checkout/route.js
import { livePass } from '@/lib/order-passes';
import { authorizedCart } from '@/lib/my-app/auth';

export const runtime = 'nodejs';
export async function POST(request, {params}) {
  // authorizedCart checks the application origin, signed-in member and ownership of
  // an existing merchant-issued cart, using the route reference solely as a lookup.
  const cart = await authorizedCart(request, (await params).reference);
  if (!cart) return new Response(null, {status:404});
  const result = await livePass.start({memberId:cart.memberId, reference:cart.id, locale:cart.locale});
  return Response.json(result.checkout_url ? {checkout_url:result.checkout_url} : {}, {
    status:result.status, headers:{'Cache-Control':'private, no-store'},
  });
}
```

Bind `livePass.webhook` to the configured webhook route. In your protected resource route, call `livePass.access({memberId, reference})` with the same authenticated merchant cart, and deliver the pass only when `active` is true. Repeat the integration with `configureOrderPass(connectDatabase())` for your test routes. The browser opens the returned checkout URL and the buyer authorizes payment from their wallet. The checkout terms are frozen by the server. The merchant stores access after the scoped API confirms a valid, bound and eligible payment and the finalized receipt matches the saved network, token contract, scale and exact amount. Concurrent checks and webhook retries preserve the first grant timestamp.

### What is recorded

The webhook verifies the raw request body and checks the project and environment, configured link and product, and the wallet's network. A 200 acknowledges persistence in the SDK inbox. The worker obtains an execution claim and records access and the result to be sent in one database transaction. Duplicate deliveries or restarting the worker after that commit keep one grant per order. The reference grants ongoing access to this product. Your app owns any expiry or refund policy. Hosted links currently request merchant review if payment eligibility is lost. The explicit, versioned revoke and reinstate paths exercised in the test do not implement automatic refunds.

### Verify locally

Use a disposable PostgreSQL database. Its user needs permission to create and drop a test schema. From this folder run `npm ci`, then `DATABASE_URL=postgresql://… npm test`. The test uses loopback HTTP, real SDK signatures and PostgreSQL. It simulates the platform claim, result and payment lookups, exercises test and live orders with the same reference, and tests the app's authenticated wallet sessions. No wallet or on-chain funds are needed. [Separate public testnet purchase evidence](../../docs/hosted-payment-link-receipt.md)
