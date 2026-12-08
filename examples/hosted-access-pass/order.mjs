import { DeliveryError, verifyDelivery } from '@0to1pay/fulfillment-sdk';
import { rawBody } from './merchant.mjs';
import { checkoutRail } from './rails.mjs';

const scopeColumns = 'merchant_id, project_id, environment, order_ref';
const orderScope = 'merchant_id=$1 AND project_id=$2 AND environment=$3 AND order_ref=$4';
const orderReference = /^[A-Za-z0-9._-]{1,64}$/;
const locales = new Set(['en', 'ko', 'zh-Hans', 'zh-Hant']);

export async function initializeOrderPass(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS access_pass_orders (
      merchant_id uuid NOT NULL, project_id uuid NOT NULL,
      environment text NOT NULL CHECK (environment IN ('test', 'live')),
      order_ref text NOT NULL, member_id text NOT NULL, checkout_request jsonb NOT NULL,
      payment_id uuid, checkout_url text, granted_at timestamptz,
      PRIMARY KEY (${scopeColumns}),
      UNIQUE (merchant_id, project_id, environment, payment_id),
      CHECK ((payment_id IS NULL) = (checkout_url IS NULL)),
      CHECK (granted_at IS NULL OR payment_id IS NOT NULL)
    )
  `);
}

// The calling Next.js route selects an instance. Its environment, project, price and rail
// come from merchant configuration, while memberId comes from the authenticated session.
export function createOrderPass({pool, client, scope, checkoutOrigin, title, amountAtomic, keyId, secret, successUrl, networkId, asset}) {
  const environment = scope.environment;
  const rail = checkoutRail(environment,networkId,asset);
  if (!title || !/^[1-9][0-9]{0,19}$/.test(amountAtomic) ||
      BigInt(amountAtomic) >= (1n << 64n) || !keyId || !Buffer.isBuffer(secret) || secret.length < 32) {
    throw new Error('Configure the project, order title, amount in six-decimal atomic units and webhook key.');
  }
  const tenant = [scope.merchant_id, scope.project_id, environment];
  const signing = {scope, keys:new Map([[keyId, {secret}]])};

  async function get(ref) {
    const {rows:[order]} = await pool.query(`SELECT * FROM access_pass_orders WHERE ${orderScope}`, [...tenant, ref]);
    return order;
  }

  async function start({memberId, reference, locale}) {
    if (!memberId || typeof reference !== 'string' || !orderReference.test(reference)) return {status:400};
    const request = {
      order_ref:reference, title, network_id:rail.networkId, amount_atomic:amountAtomic,
      ...(environment === 'live' && {asset:rail.asset}),
      ...(successUrl && {success_url:successUrl}),
      ...(locales.has(locale) && {locale}),
    };
    const key = [...tenant, reference];
    const inserted = await pool.query(`INSERT INTO access_pass_orders (${scopeColumns}, member_id, checkout_request)
      VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (${scopeColumns}) DO NOTHING
      RETURNING member_id, checkout_request, checkout_url`, [...key, memberId, request]);
    const order = inserted.rows[0] ?? await get(reference);
    if (order.member_id !== memberId) return {status:404};
    if (order.checkout_url) return {status:200, checkout_url:order.checkout_url};

    const session = await client.createCheckoutSession(order.checkout_request, 'access-pass:' + reference);
    const checkoutUrl = new URL(session.checkout_url);
    if (session.order_ref !== reference || checkoutUrl.origin !== checkoutOrigin || checkoutUrl.username ||
        checkoutUrl.password || checkoutUrl.pathname !== '/pay/' + session.session_id) {
      throw new Error('Unexpected hosted checkout response.');
    }
    const saved = await pool.query(`UPDATE access_pass_orders SET payment_id=$5,checkout_url=$6
      WHERE ${orderScope} AND (payment_id IS NULL OR (payment_id=$5 AND checkout_url=$6))`,
    [...key, session.payment_id, checkoutUrl.href]);
    if (!saved.rowCount) throw new Error('Hosted checkout changed for an existing order.');
    return {status:200, checkout_url:checkoutUrl.href};
  }

  async function reconcile(order) {
    if (order.granted_at || !order.payment_id) return Boolean(order.granted_at);
    const request = order.checkout_request;
    const expected = checkoutRail(environment,request.network_id,request.asset);
    const payment = await client.getPayment(order.payment_id);
    if (payment.merchant_id !== scope.merchant_id || payment.project_id !== scope.project_id ||
        payment.environment !== environment || payment.payment_id !== order.payment_id ||
        payment.order_ref !== order.order_ref || payment.price.asset !== expected.asset ||
        payment.price.amount_atomic !== order.checkout_request.amount_atomic || payment.price.scale !== 6) {
      throw new Error('Payment does not match the stored order.');
    }
    if (payment.funding_status !== 'funded' || payment.decision.status !== 'eligible' ||
        payment.verification.status !== 'valid' || payment.verification.basis !== 'canonical_chain' ||
        payment.verification.binding !== 'bound') return false;
    const receipt = await client.getPaymentReceipt(order.payment_id);
    const [total] = receipt.confirmed_received;
    if (receipt.payment_id !== order.payment_id || receipt.availability !== 'available' ||
        receipt.confirmed_received.length !== 1 || total.asset !== expected.chainAsset ||
        total.network_id !== expected.networkId || total.symbol !== expected.symbol ||
        total.scale !== 6 || total.amount_atomic !== request.amount_atomic) {
      throw new Error('Confirmed funds do not match the stored checkout.');
    }
    await pool.query(`UPDATE access_pass_orders SET granted_at=statement_timestamp()
      WHERE ${orderScope} AND payment_id=$5 AND granted_at IS NULL`,
    [...tenant, order.order_ref, order.payment_id]);
    return true;
  }

  async function access({memberId, reference}) {
    if (!memberId || typeof reference !== 'string' || !orderReference.test(reference)) return {status:404};
    const order = await get(reference);
    if (!order || order.member_id !== memberId) return {status:404};
    return {status:200, active:await reconcile(order)};
  }

  async function webhook(request) {
    if (request.method !== 'POST') return new Response(null, {status:405, headers:{Allow:'POST'}});
    try {
      const raw = await rawBody(request);
      const {event} = verifyDelivery(raw, Object.fromEntries(request.headers), signing);
      if (event.type !== 'payment.decision_changed') return new Response(null, {status:204});
      // The signed event is a wake-up signal. Fetch the current payment using the same
      // project/environment credential before changing the merchant's access records.
      const order = await get(event.data.payment.order_ref);
      if (order?.payment_id && order.payment_id === event.resource_id) await reconcile(order);
      return new Response(null, {status:204});
    } catch (error) {
      if (error instanceof DeliveryError) return Response.json({error:error.code}, {status:error.status});
      return Response.json({error:'PAYMENT_VERIFICATION_UNAVAILABLE'}, {status:503});
    }
  }

  return {start, access, webhook};
}
