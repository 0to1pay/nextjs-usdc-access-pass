import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { canonicalJson, sha256, signWebhook } from '@0to1pay/fulfillment-sdk';
import { ZeroToOnePayClient } from '@0to1pay/server-sdk';
import pg from 'pg';
import { createHostedPass, initializeHostedPass } from './merchant.mjs';
import { createOrderPass, initializeOrderPass } from './order.mjs';
import { checkoutRail, walletAddress } from './rails.mjs';


const scope = { merchant_id: randomUUID(), project_id: randomUUID(), environment: 'test' };
const network = 'eip155:84532';
const productRef = 'course-pass';
const linkId = randomUUID();
const secret = randomBytes(32);
const keyId = 'test-signing-key';
const buyer = '0x' + randomBytes(20).toString('hex');
const otherBuyer = '0x' + randomBytes(20).toString('hex');

function grant(changes = {}) {
  const now = new Date().toISOString();
  const payload = { link_id: linkId, product_ref: productRef };
  const command = {
    ...scope, command_id: randomUUID(), decision_id: randomUUID(), grant_key: randomUUID(), payment_id: randomUUID(),
    order_ref: randomUUID(), kind: 'grant', desired_version: 1, action: 'grant_access', action_ref: productRef,
    target_ref: 'wallet:' + network + ':' + buyer, payload, delivery_status: 'pending', execution_status: 'pending',
    created_at: now, updated_at: now, ...changes,
  };
  command.payload_hash = sha256(canonicalJson(command.payload));
  return command;
}

function event(command) {
  const {merchant_id, project_id, environment} = command;
  return {
    merchant_id, project_id, environment, schema_type: 'stablepay.event.v1', event_id: randomUUID(), type: 'fulfillment.requested',
    occurred_at: command.created_at, resource_id: command.command_id, resource_version: command.desired_version,
    data: { kind: 'fulfillment_command', command },
  };
}

// Only the remote claim and result endpoints are simulated. The worker, inbox and transactions use the installed SDK.
function platform() {
  const reports = new Map();
  const claims = [], reportCalls = [];
  return {
    reports, claims, reportCalls,
    async claimFulfillment(id, body, key) {
      assert.equal(key, 'claim:' + body.execution_id);
      claims.push(id);
      return {
        command_id: id, claim_id: randomUUID(), execution_id: body.execution_id, decision: 'execute', valid: true,
        generation: 1, decision_version: 1, desired_version: body.expected_desired_version,
        issued_at: new Date().toISOString(), expires_at: new Date(Date.now() + 60_000).toISOString(),
        reason_codes: ['CURRENT_EXECUTION_AUTHORIZED'],
      };
    },
    async reportFulfillmentResult(id, body, key) {
      assert.equal(key, 'result:' + body.execution_id);
      reportCalls.push(id);
      if (!reports.has(id)) reports.set(id, { command_id: id, result_id: randomUUID(), ...body });
      const receipt = reports.get(id);
      assert.equal(receipt.execution_id, body.execution_id);
      return receipt;
    },
  };
}

test('hosted access uses signed commands and the merchant-authenticated wallet', async t => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, 'Provide a disposable PostgreSQL DATABASE_URL for this test');
  const schema = 'pass_' + randomBytes(12).toString('hex');
  const admin = new pg.Pool({ connectionString });
  await admin.query('CREATE SCHEMA ' + schema);
  const openPool = () => new pg.Pool({ connectionString, options: '-c search_path=' + schema });
  let pool = openPool();
  t.after(async () => {
    await pool.end();
    await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
    await admin.end();
  });
  await initializeHostedPass(pool);
  const client = platform();
  const buyerSession = 'session=' + randomUUID(), otherSession = 'session=' + randomUUID();
  const sessions = new Map([[buyerSession, buyer], [otherSession, otherBuyer]]);
  const config = {
    scope, client, keyId, secret, linkId, productRef,
    async getVerifiedWallet(request) {
      const address = sessions.get(request.headers.get('cookie'));
      return address ? { network_id: network, address } : null;
    },
  };
  let service = createHostedPass({ ...config, pool });
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const request = new Request('http://localhost/events', {
        method: req.method, headers: req.headers, body: Buffer.concat(chunks),
      });
      const response = await service.webhook(request);
      res.writeHead(response.status);
      res.end(await response.text());
    } catch { res.writeHead(500); res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  async function post(message, signingKey = secret, deliveryId = randomUUID(), signedAt = Math.floor(Date.now() / 1000)) {
    const body = Buffer.from(canonicalJson(message));
    const headers = signWebhook(body, message.event_id, deliveryId, signedAt, keyId, signingKey);
    return fetch('http://127.0.0.1:' + server.address().port + '/events', { method:'POST', headers, body });
  }
  const purchase = grant(), original = event(purchase);
  const supplied = new URLSearchParams({
    wallet: buyer, user_id: buyer, order_id: purchase.order_ref, grant_key: purchase.grant_key, tx_hash: '0x' + 'ab'.repeat(32),
  });
  function access(session, handler = service) {
    return handler.access(new Request('http://localhost/access?' + supplied, { headers: session ? { cookie: session } : {} }));
  }
  async function rowCount(table) {
    return (await pool.query('SELECT count(*)::int AS n FROM ' + table)).rows[0].n;
  }

  await t.test('reject signed out-of-scope inputs and unauthenticated or unrelated wallets', async () => {
    assert.equal((await post(original, randomBytes(32))).status, 401);
    assert.equal((await post({ ...original, project_id: randomUUID() })).status, 403);
    assert.equal((await post(event(grant({ project_id: randomUUID() })))).status, 403);
    for (const change of [
      { action: 'grant_plan' }, { action_ref: 'other-pass' },
      { payload: { link_id: randomUUID(), product_ref: productRef } },
      { payload: { link_id: linkId, product_ref: 'other-pass' } },
      { target_ref: 'wallet:eip155:1:' + buyer }, { target_ref: buyer },
      { target_ref: 'wallet:' + network + ':not-an-address' }, { target_ref: 'wallet:' + network + ':0x' + '0'.repeat(40) },
    ]) assert.equal((await post(event(grant(change)))).status, 422);
    assert.equal(await rowCount('merchant_commands'), 0);
    assert.equal((await access()).status, 401);
    assert.equal((await access(buyerSession)).status, 403);
  });

  await t.test('a restarted worker delivers the result; replaying the signed event keeps the same pass', async () => {
    const firstTimestamp = Math.floor(Date.now() / 1000) - 1;
    const first = await post(original, secret, randomUUID(), firstTimestamp);
    assert.equal(first.status, 200);
    assert.equal((await first.json()).duplicate, false);
    const secondWorker = createHostedPass({ ...config, pool }).worker;
    const leases = await Promise.all([service.worker.processCommand(), secondWorker.processCommand()]);
    assert.deepEqual(leases.sort(), [false, true]);
    assert.equal(await rowCount('hosted_access_grants'), 1);
    assert.equal(client.reports.size, 0);
    await pool.end();
    pool = openPool();
    service = createHostedPass({ ...config, pool });
    assert.equal(await service.worker.deliverResult(), true);
    const receipt = client.reports.get(purchase.command_id);
    assert.equal(receipt.result, 'applied');

    // The platform signs the same immutable event body for a new delivery attempt.
    const redelivery = await post(original);
    assert.equal(redelivery.status, 200);
    assert.equal((await redelivery.json()).duplicate, true);
    assert.deepEqual(await service.worker.tick(), { command:false, receipt:false });
    assert.deepEqual(client.claims, [purchase.command_id]);
    assert.deepEqual(client.reportCalls, [purchase.command_id]);
    assert.equal(await rowCount('merchant_event_inbox'), 1);
    assert.equal(await rowCount('merchant_commands'), 1);
    assert.equal(await rowCount('hosted_access_grants'), 1);
    const outbox = await pool.query('SELECT delivery_state,platform_receipt_id FROM merchant_result_outbox');
    assert.deepEqual(outbox.rows, [{ delivery_state:'delivered', platform_receipt_id:receipt.result_id }]);
    const allowed = await access(buyerSession);
    assert.equal(allowed.status, 200);
    const data = await allowed.json();
    assert.equal(data.active, true);
    assert.equal(data.product_ref, productRef);
    assert.equal((await access(otherSession)).status, 403);
    assert.equal((await access()).status, 401);
    const otherProject = createHostedPass({ ...config, pool, scope: { ...scope, project_id: randomUUID() } });
    assert.equal((await access(buyerSession, otherProject)).status, 403);
  });

  await t.test('synthetic revoke and reinstate commands preserve the original grant and monotonic version', async () => {
    // Hosted checkout has no automatic refund/revoke policy. These fixtures exercise explicit versioned commands.
    async function advance(kind, version, changes = {}) {
      const command = grant({ ...purchase, command_id:randomUUID(), decision_id:randomUUID(), kind, desired_version:version, ...changes });
      assert.equal((await post(event(command))).status, 200);
      assert.deepEqual(await service.worker.tick(), { command:true, receipt:true });
      return client.reports.get(command.command_id).result;
    }
    assert.equal(await advance('revoke', 2), 'applied');
    assert.equal((await access(buyerSession)).status, 403);
    assert.equal(await advance('reinstate', 3), 'applied');
    assert.equal((await access(buyerSession)).status, 200);
    assert.equal(await advance('revoke', 2), 'noop');
    assert.equal((await access(buyerSession)).status, 200);
    assert.equal(await advance('reinstate', 4, { target_ref: 'wallet:' + network + ':' + otherBuyer }), 'failed');
    assert.equal((await access(otherSession)).status, 403);
    assert.equal(await rowCount('hosted_access_grants'), 1);
  });
  await t.test('live worker and signed deliveries are scoped while sharing the database', async () => {
    // Recreate the legacy constraint on a table containing a completed test order.
    await pool.query(`ALTER TABLE hosted_access_grants DROP CONSTRAINT hosted_access_grants_environment_valid,
      ADD CONSTRAINT hosted_access_grants_environment_check CHECK (environment='test'),
      DROP CONSTRAINT hosted_access_grants_payer_format,
      ADD CONSTRAINT hosted_access_grants_payer_address_check CHECK (payer_address ~ '^0x[0-9a-f]{40}$')`);
    await initializeHostedPass(pool);
    assert.equal((await access(buyerSession)).status, 200);
    const liveClient = platform();
    const live = createHostedPass({
      ...config, pool, scope:{...scope, environment:'live'}, client:liveClient,
      async getVerifiedWallet(request) {
        const address = sessions.get(request.headers.get('cookie'));
        return address ? {network_id:'eip155:8453', address} : null;
      },
    });
    const livePurchase = grant({
      environment:'live', order_ref:purchase.order_ref, target_ref:'wallet:eip155:8453:' + buyer,
    });
    const message = event(livePurchase);
    const body = Buffer.from(canonicalJson(message));
    const liveDelivery = () => live.webhook(new Request('http://localhost/live-events', {
      method:'POST',
      headers:signWebhook(body, message.event_id, randomUUID(), Math.floor(Date.now()/1000), keyId, secret),
      body,
    }));
    assert.equal((await post(message)).status, 403);
    const first = await liveDelivery();
    assert.equal(first.status, 200);
    assert.equal((await first.json()).duplicate, false);
    assert.deepEqual(await service.worker.tick(), {command:false, receipt:false});
    assert.deepEqual(await live.worker.tick(), {command:true, receipt:true});
    assert.deepEqual(liveClient.claims, [livePurchase.command_id]);
    assert.equal((await access(buyerSession, live)).status, 200);
    assert.equal((await access(otherSession, live)).status, 403);
    assert.equal((await (await liveDelivery()).json()).duplicate, true);
    assert.deepEqual(await live.worker.tick(), {command:false, receipt:false});
    assert.equal(await rowCount('hosted_access_grants'), 2);
  });
  await t.test('one live worker routes four links and preserves the TRON payer identity',async()=>{
    const links = [
      {linkId:randomUUID(),networkId:'eip155:8453',asset:'stable:USDC'},
      {linkId:randomUUID(),networkId:'eip155:1',asset:'stable:USDC'},
      {linkId:randomUUID(),networkId:'eip155:1',asset:'stable:USDT'},
      {linkId:randomUUID(),networkId:'tron:728126428',asset:'stable:USDT'},
    ];
    let wallet;
    const service = createHostedPass({...config,pool,links,scope:{...scope,environment:'live'},client:platform(),
      getVerifiedWallet:async()=>wallet});
    const tron = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8';
    const postCommand = async command => {
      const message = event(command);
      const body = Buffer.from(canonicalJson(message));
      return service.webhook(new Request('http://localhost/live', {method:'POST',body,
        headers:signWebhook(body,message.event_id,randomUUID(),Math.floor(Date.now()/1000),keyId,secret)}));
    };
    for (const link of links) {
      const address=link.networkId.startsWith('tron:') ? tron : buyer;
      const command=grant({environment:'live',payload:{link_id:link.linkId,product_ref:productRef},
        target_ref:'wallet:'+link.networkId+':'+address});
      const delivery=await postCommand(command);
      assert.equal(delivery.status,200,link.networkId+' '+await delivery.text());
      assert.deepEqual(await service.worker.tick(),{command:true,receipt:true});
      wallet={network_id:link.networkId,address};
      assert.equal((await service.access(new Request('http://localhost/access'))).status,200);
    }
    const tronLink = links[3];
    const invalidAddress = tron.slice(0,-1)+'1';
    assert.equal(walletAddress(tronLink.networkId,invalidAddress),null);
    assert.equal((await postCommand(grant({environment:'live',payload:{link_id:tronLink.linkId,product_ref:productRef},
      target_ref:'wallet:tron:728126428:'+invalidAddress}))).status,422);
    wallet={network_id:tronLink.networkId,address:tron.toLowerCase()};
    assert.equal((await service.access(new Request('http://localhost/access'))).status,403);
  });

});


test('one merchant handles the same reference in test and live and records each access pass once', async t => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, 'Provide a disposable PostgreSQL DATABASE_URL for this test');
  const schema = 'order_pass_' + randomBytes(12).toString('hex');
  const admin = new pg.Pool({ connectionString });
  await admin.query('CREATE SCHEMA ' + schema);
  const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema });
  t.after(async () => {
    await pool.end();
    await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
    await admin.end();
  });
  await initializeOrderPass(pool);
  const before = new Date().toISOString();
  const reference = randomUUID();
  const memberId = randomUUID();
  const checkoutOrigin = 'https://0to1pay.com';

  function checkout(environment, network_id, amountAtomic, asset='stable:USDC', ref=reference) {
    const expected = checkoutRail(environment,network_id,asset);
    const payment_id = randomUUID(), session_id = randomUUID(), signingKey = randomBytes(32);
    const tenant = {...scope, environment};
    const checkout_url = checkoutOrigin + '/pay/' + session_id;
    const payment = {
      ...tenant, payment_id, order_ref:ref, order_revision:1, customer_ref:'hosted:' + session_id,
      price:{asset, scale:6, amount_atomic:amountAtomic}, allowed_connections:[randomUUID()],
      policy_ref:'digital_goods_standard_v1', lifecycle:'open', funding_status:'unfunded',
      verification:{status:'pending', basis:null, binding:'unbound', assurance:{kind:'none', reversible:true},
        checked_at:null, reason_codes:['AWAITING_PAYMENT']},
      decision:{id:randomUUID(), version:1, status:'awaiting', reason_codes:['AWAITING_PAYMENT'],
        policy_ref:'digital_goods_standard_v1', observed_at:before, evidence_ids:[]},
      fulfillment:{command_id:null, delivery_status:'pending', execution_status:'pending'},
      fulfillment_spec:{mode:'payment_only'},
      adjustments:[], expires_at:new Date(Date.now()+1800000).toISOString(), created_at:before, updated_at:before,
      resource_version:1,
    };
    const receipt = {payment_id,availability:'available',confirmed_received:[{
      network_id, asset:expected.chainAsset, symbol:expected.symbol, network_name:'Fixture',
      scale:6, amount_atomic:amountAtomic, last_confirmed_at:before,
    }]};
    let calls = 0;
    const apiKey = 'sp_' + environment + '_fixture';
    const client = new ZeroToOnePayClient({
      origin:'http://127.0.0.1',
      apiKey,
      async fetch(url, init) {
        assert.equal(init.headers.authorization, 'Bearer ' + apiKey);
        if (url.pathname === '/v1/checkout-sessions') {
          calls++;
          assert.equal(init.method.toUpperCase(), 'POST');
          assert.deepEqual(JSON.parse(init.body), {
            order_ref:ref, title:'Course pass', network_id, amount_atomic:amountAtomic,
            locale:'zh-Hant',
            ...(environment === 'live' && {asset}),
          });
          assert.equal(init.headers['idempotency-key'], 'access-pass:' + ref);
          return Response.json({payment_id, session_id, order_ref:ref, expires_at:payment.expires_at, checkout_url}, {status:201});
        }
        assert.equal(init.method.toUpperCase(), 'GET');
        if (url.pathname === '/v1/payments/' + payment_id + '/receipt') return Response.json(receipt);
        assert.equal(url.pathname, '/v1/payments/' + payment_id);
        return Response.json(payment);
      },
    });
    const service = createOrderPass({
      pool, scope:tenant, client, checkoutOrigin, title:'Course pass', amountAtomic,
      ...(network_id === 'eip155:84532' || network_id === 'eip155:8453' ? {} : {networkId:network_id,asset}),
      keyId, secret:signingKey,
    });
    const args = {reference:ref, memberId, locale:'zh-Hant'};
    return {
      start:() => service.start(args), access:() => service.access(args),
      accessAsOther:() => service.access({...args, memberId:randomUUID()}),
      startAsOther:() => service.start({...args, memberId:randomUUID()}),
      successfulUrl:checkout_url, payment, receipt, callCount:() => calls,
      confirm() {
        payment.funding_status = 'funded';
        payment.verification = {status:'valid', basis:'canonical_chain', binding:'bound',
          assurance:{kind:'chain_finalized', reversible:false}, checked_at:before, reason_codes:['CHAIN_FINALITY_CONFIRMED']};
        payment.decision = {...payment.decision, status:'eligible', version:2};
        payment.resource_version = 2;
        const message = {
          ...tenant, schema_type:'stablepay.event.v1', event_id:randomUUID(), type:'payment.decision_changed',
          occurred_at:before, resource_id:payment_id, resource_version:2,
          data:{kind:'payment_snapshot', payment},
        };
        return async () => {
          const body = Buffer.from(canonicalJson(message));
          const headers = signWebhook(body, message.event_id, randomUUID(), Math.floor(Date.now()/1000), keyId, signingKey);
          return service.webhook(new Request('http://localhost/events', {method:'POST', headers, body}));
        };
      },
    };
  }

  const sandbox = checkout('test', 'eip155:84532', '10000');
  const live = checkout('live', 'eip155:8453', '2500000');
  const opened = await Promise.all([sandbox.start(), live.start()]);
  assert.deepEqual(opened, [sandbox, live].map(service => ({status:200, checkout_url:service.successfulUrl})));
  assert.deepEqual(await live.start(), opened[1]);
  assert.equal(live.callCount(), 1);
  assert.deepEqual(await sandbox.accessAsOther(), {status:404});
  assert.deepEqual(await live.startAsOther(), {status:404});

  const replay = sandbox.confirm();
  const [first, duplicate] = await Promise.all([replay(), replay()]);
  assert.deepEqual([first.status, duplicate.status], [204,204]);
  assert.deepEqual(await sandbox.access(), {status:200, active:true});
  assert.deepEqual(await live.access(), {status:200, active:false});
  const premature = live.confirm();
  live.payment.environment = 'test';
  assert.equal((await premature()).status, 503);
  live.payment.environment = 'live';
  assert.equal((await premature()).status, 204);
  assert.deepEqual(await live.access(), {status:200, active:true});
  const seen = await pool.query('SELECT environment,granted_at FROM access_pass_orders ORDER BY environment');
  assert.equal(seen.rowCount, 2);
  assert.ok(seen.rows.every(row => row.granted_at instanceof Date));
  assert.equal((await premature()).status, 204);
  assert.deepEqual((await pool.query('SELECT environment,granted_at FROM access_pass_orders ORDER BY environment')).rows, seen.rows);

  for (const [environment,network,asset] of [
    ['live','eip155:1','stable:USDC'], ['live','eip155:1','stable:USDT'], ['live','tron:728126428','stable:USDT'],
    ['test','eip155:11155111','stable:USDC'], ['test','tron:3448148188','stable:USDT'],
  ]) {
    const order = checkout(environment, network, '12003456', asset, randomUUID());
    assert.equal((await order.start()).status,200);
    const deliver = order.confirm();
    const original = order.receipt.confirmed_received[0];
    for (const change of [
      {network_id:'eip155:8453'}, {asset:original.asset.replace(/.$/,'x')},
      {amount_atomic:'12003455'}, {amount_atomic:'12003457'}, {scale:18},
    ]) {
      order.receipt.confirmed_received = [{...original,...change}];
      assert.notEqual((await deliver()).status,204);
    }
    order.payment.price.asset = asset === 'stable:USDT' ? 'stable:USDC' : 'stable:USDT';
    order.receipt.confirmed_received = [original];
    assert.notEqual((await deliver()).status,204);
    order.payment.price.asset = asset;
    assert.equal((await deliver()).status,204);
    assert.deepEqual(await order.access(),{status:200,active:true});
  }
  assert.throws(()=>checkoutRail('live','eip155:1'),/explicitly/);
  assert.throws(()=>checkoutRail('live','eip155:8453','stable:USDT'),/supported asset/);
  assert.throws(()=>checkoutRail('test','tron:728126428','stable:USDT'),/environment/);

});
