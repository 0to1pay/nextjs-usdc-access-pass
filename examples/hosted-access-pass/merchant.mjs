import { DeliveryError, FulfillmentInbox, FulfillmentWorker, migrateFulfillmentInbox, sameScope, verifyDelivery } from '@0to1pay/fulfillment-sdk';

import { checkoutRail, walletAddress } from './rails.mjs';
export { baseUsdcNetworks } from './rails.mjs';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const maxBodyBytes = 1024 * 1024;
const readHeaders = { 'Cache-Control': 'private, no-store' };

export async function initializeHostedPass(pool) {
  await migrateFulfillmentInbox(pool);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS hosted_access_grants (
      merchant_id uuid NOT NULL, project_id uuid NOT NULL,
      environment text NOT NULL CONSTRAINT hosted_access_grants_environment_valid
        CHECK (environment IN ('test', 'live')),
      link_id uuid NOT NULL, product_ref text NOT NULL,
      order_ref uuid NOT NULL, payment_id uuid NOT NULL, grant_key uuid NOT NULL,
      payer_address text NOT NULL CONSTRAINT hosted_access_grants_payer_format
        CHECK (payer_address ~ '^0x[0-9a-f]{40}$' OR payer_address ~ '^T[1-9A-HJ-NP-Za-km-z]{33}$'),
      active boolean NOT NULL, desired_version bigint NOT NULL CHECK (desired_version > 0),
      PRIMARY KEY (merchant_id, project_id, environment, order_ref),
      UNIQUE (merchant_id, project_id, environment, grant_key),
      UNIQUE (merchant_id, project_id, environment, payment_id)
    );
    DO $migration$ BEGIN
      IF EXISTS (
        SELECT 1 FROM pg_constraint WHERE conrelid='hosted_access_grants'::regclass
          AND conname='hosted_access_grants_payer_address_check'
      ) THEN
        ALTER TABLE hosted_access_grants ADD CONSTRAINT hosted_access_grants_payer_format
          CHECK (payer_address ~ '^0x[0-9a-f]{40}$' OR payer_address ~ '^T[1-9A-HJ-NP-Za-km-z]{33}$');
        ALTER TABLE hosted_access_grants DROP CONSTRAINT hosted_access_grants_payer_address_check;
      END IF;
      IF EXISTS (
        SELECT 1 FROM pg_constraint WHERE conrelid='hosted_access_grants'::regclass
          AND conname='hosted_access_grants_environment_check'
      ) THEN
        ALTER TABLE hosted_access_grants ADD CONSTRAINT hosted_access_grants_environment_valid
          CHECK (environment IN ('test', 'live'));
        ALTER TABLE hosted_access_grants DROP CONSTRAINT hosted_access_grants_environment_check;
      END IF;
    END $migration$;
    CREATE INDEX IF NOT EXISTS hosted_access_by_payer
    ON hosted_access_grants (merchant_id, project_id, environment, link_id, product_ref, payer_address) WHERE active
  `);
}

export async function rawBody(request) {
  if (!request.body || Number(request.headers.get('content-length')) > maxBodyBytes) {
    throw new DeliveryError(413, 'INVALID_DELIVERY_SIZE');
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of request.body) {
    length += chunk.byteLength;
    if (length > maxBodyBytes) throw new DeliveryError(413, 'INVALID_DELIVERY_SIZE');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks, length);
}

export function createHostedPass({pool, client, scope, keyId, secret, linkId, productRef, getVerifiedWallet, networkId, asset, links}) {
  const configured = links ?? [{linkId,networkId,asset}];
  if (!Array.isArray(configured) || !configured.length || !uuid.test(scope?.merchant_id) || !uuid.test(scope?.project_id) ||
      !/^[A-Za-z0-9._-]{1,64}$/.test(productRef ?? '') || !keyId || !Buffer.isBuffer(secret) ||
      secret.length < 32 || typeof getVerifiedWallet !== 'function') {
    throw new Error('Set the project scope, hosted links, product, signing key and verified wallet adapter.');
  }
  const rails = new Map();
  for (const link of configured) {
    if (!link || !uuid.test(link.linkId) || rails.has(link.linkId.toLowerCase())) {
      throw new Error('Set a distinct hosted link ID for each checkout.');
    }
    rails.set(link.linkId.toLowerCase(),checkoutRail(scope.environment,link.networkId,link.asset));
  }
  const tenant = [scope.merchant_id, scope.project_id, scope.environment];
  const options = {scope, keys:new Map([[keyId, {secret}]]), maxBodyBytes};
  const inbox = new FulfillmentInbox(pool, options);

  function payerFor(command) {
    if (!sameScope(scope, command) || !['grant', 'revoke', 'reinstate'].includes(command.kind) ||
        command.action !== 'grant_access' || command.action_ref !== productRef ||
        command.payload?.product_ref !== productRef || !rails.has(command.payload.link_id) ||
        Object.keys(command.payload).length !== 2 || !uuid.test(command.order_ref)) return null;
    const network = rails.get(command.payload.link_id).networkId;
    const walletPrefix = 'wallet:' + network + ':';
    if (!command.target_ref.startsWith(walletPrefix)) return null;
    const address = command.target_ref.slice(walletPrefix.length);
    return walletAddress(network,address);
  }

  async function apply(tx, command) {
    const payer = payerFor(command);
    if (!payer) return {result:'failed', error_code:'UNEXPECTED_HOSTED_PASS'};
    const saved = await tx.query(`
      INSERT INTO hosted_access_grants AS g
        (merchant_id,project_id,environment,link_id,product_ref,order_ref,payment_id,grant_key,payer_address,active,desired_version)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
      ON CONFLICT (merchant_id,project_id,environment,order_ref) DO UPDATE
        SET active=excluded.active, desired_version=excluded.desired_version
        WHERE g.grant_key=excluded.grant_key AND g.payment_id=excluded.payment_id AND g.link_id=excluded.link_id
          AND g.product_ref=excluded.product_ref AND g.payer_address=excluded.payer_address
          AND g.desired_version < excluded.desired_version
      RETURNING statement_timestamp() AS applied_at`,
      [...tenant, command.payload.link_id, productRef, command.order_ref, command.payment_id, command.grant_key,
        payer, command.kind !== 'revoke', command.desired_version]);
    if (!saved.rowCount) return {result:'failed', error_code:'HOSTED_PASS_CONFLICT'};
    return {result:'applied', applied_version:command.desired_version, effect_reference:'hosted-pass:' + command.grant_key,
      applied_at:saved.rows[0].applied_at.toISOString()};
  }

  async function webhook(request) {
    if (request.method !== 'POST') return new Response(null, {status:405, headers:{Allow:'POST'}});
    try {
      const body = await rawBody(request);
      const headers = Object.fromEntries(request.headers);
      // Limit this endpoint to the configured link before the SDK queues a merchant effect.
      const {command} = verifyDelivery(body, headers, options);
      if (!command) return new Response(null, {status:204});
      if (!payerFor(command)) throw new DeliveryError(422, 'UNEXPECTED_HOSTED_PASS');
      const accepted = await inbox.receive(body, headers);
      return Response.json({received:true, duplicate:accepted.duplicate});
    } catch (error) {
      if (error instanceof DeliveryError) return Response.json({error:error.code}, {status:error.status});
      return Response.json({error:'INBOX_UNAVAILABLE'}, {status:503});
    }
  }

  async function access(request) {
    if (request.method !== 'GET') return new Response(null, {status:405, headers:{...readHeaders, Allow:'GET'}});
    const wallet = await getVerifiedWallet(request);
    if (!wallet) return new Response(null, {status:401, headers:readHeaders});
    const candidates = [...rails].filter(([,rail]) => rail.networkId === wallet.network_id).map(([id]) => id);
    const address = candidates.length ? walletAddress(wallet.network_id,wallet.address) : null;
    if (!address) return new Response(null, {status:403, headers:readHeaders});
    const result = await pool.query(`SELECT 1 FROM hosted_access_grants
      WHERE merchant_id=$1 AND project_id=$2 AND environment=$3 AND link_id=ANY($4::uuid[]) AND product_ref=$5
        AND payer_address=$6 AND active LIMIT 1`, [...tenant, candidates, productRef, address]);
    if (!result.rowCount) return new Response(null, {status:403, headers:readHeaders});
    return Response.json({active:true, product_ref:productRef}, {headers:readHeaders});
  }

  const worker = new FulfillmentWorker({pool, client, scope, apply, renewExpiredTransactionalClaims:true});
  return {webhook, access, worker};
}
