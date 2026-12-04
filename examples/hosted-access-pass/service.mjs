import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { ZeroToOnePayClient } from '@0to1pay/server-sdk';
import { baseUsdcNetworks, createHostedPass, initializeHostedPass } from './merchant.mjs';
import { createOrderPass, initializeOrderPass } from './order.mjs';

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error('Missing ' + name);
  return value;
}

function prefix(environment) {
  if (!Object.hasOwn(baseUsdcNetworks, environment)) throw new Error('Unknown payment environment.');
  return environment === 'live' ? 'LIVE_' : '';
}

function project(environment) {
  const stem = prefix(environment);
  const key = required(stem + 'MERCHANT_API_KEY');
  if (!key.startsWith('sp_' + environment + '_')) throw new Error('Use a project key for ' + environment + '.');
  return {
    client: new ZeroToOnePayClient({origin:'https://api.0to1pay.com', apiKey:key}),
    scope: {merchant_id:required('MERCHANT_ID'), project_id:required('PROJECT_ID'), environment},
  };
}

export function connectDatabase(environment = 'test') {
  return new pg.Pool({connectionString:required(prefix(environment) + 'DATABASE_URL')});
}

export function configureHostedPass(pool, getVerifiedWallet, environment = 'test') {
  const stem = prefix(environment);
  return createHostedPass({
    pool, ...project(environment),
    keyId:required(stem + 'WEBHOOK_KEY_ID'), secret:Buffer.from(required(stem + 'WEBHOOK_SECRET'), 'base64url'),
    linkId:required(stem + 'HOSTED_LINK_ID'), productRef:required(stem + 'HOSTED_PRODUCT_REF'), getVerifiedWallet,
  });
}

export function configureOrderPass(pool, environment = 'test') {
  const stem = prefix(environment);
  return createOrderPass({
    pool, ...project(environment),
    checkoutOrigin:'https://0to1pay.com',
    title:required(stem + 'ORDER_TITLE'),
    amountAtomic:required(stem + 'ORDER_AMOUNT_ATOMIC'),
    // Use the signing key of the dedicated payment.decision_changed endpoint.
    keyId:required(stem + 'ORDER_WEBHOOK_KEY_ID'),
    secret:Buffer.from(required(stem + 'ORDER_WEBHOOK_SECRET'), 'base64url'),
    successUrl:process.env[stem + 'ORDER_SUCCESS_URL'],
  });
}

async function main(mode) {
  if (!['migrate','worker'].includes(mode)) throw new Error('Use migrate or worker.');
  const environments = process.env.LIVE_DATABASE_URL ? ['test', 'live'] : ['test'];
  const pools = environments.map(environment => ({environment, pool:connectDatabase(environment)}));
  try {
    if (mode === 'migrate') {
      for (const {pool} of pools) {
        await initializeHostedPass(pool);
        await initializeOrderPass(pool);
      }
      return;
    }
    const workers = pools
      .filter(({environment}) => process.env[prefix(environment) + 'HOSTED_LINK_ID'])
      .map(({environment, pool}) => configureHostedPass(pool, async () => null, environment).worker);
    if (!workers.length) throw new Error('Configure a hosted payment link before starting the worker.');
    let running = true;
    process.once('SIGTERM', () => { running = false; });
    process.once('SIGINT', () => { running = false; });
    while (running) {
      let didWork = false;
      for (const worker of workers) {
        const {command, receipt} = await worker.tick();
        didWork ||= command || receipt;
      }
      if (!didWork && running) await delay(1000);
    }
  } finally { await Promise.all(pools.map(({pool}) => pool.end())); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main(process.argv[2]);
