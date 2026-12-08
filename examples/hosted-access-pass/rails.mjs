import { createHash } from 'node:crypto';
import { base58check } from '@scure/base';

export const baseUsdcNetworks = Object.freeze({test:'eip155:84532', live:'eip155:8453'});
const tokens = {
  test: {
    'eip155:84532': {USDC:'0x036cbd53842c5426634e7929541ec2318f3dcf7e'},
    'eip155:11155111': {USDC:'0x1c7d4b196cb0c7b01d743fbc6116a902379c7238'},
    'tron:3448148188': {USDT:'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf'},
  },
  live: {
    'eip155:8453': {USDC:'0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'},
    'eip155:1': {USDC:'0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', USDT:'0xdac17f958d2ee523a2206206994597c13d831ec7'},
    'tron:728126428': {USDT:'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'},
  },
};
const tron = base58check(bytes => createHash('sha256').update(bytes).digest());

export function checkoutRail(environment, networkId = baseUsdcNetworks[environment], asset) {
  if (!Object.hasOwn(tokens,environment) || !Object.hasOwn(tokens[environment],networkId)) {
    throw new Error('Unsupported network for this payment environment.');
  }
  const contracts = tokens[environment][networkId];
  const symbols = Object.keys(contracts);
  if (asset === undefined && symbols.length === 1) asset = 'stable:' + symbols[0];
  const symbol = symbols.find(s => asset === 'stable:' + s);
  if (!symbol) throw new Error('Select a supported asset explicitly for this network.');
  const standard = networkId.startsWith('tron:') ? 'trc20' : 'erc20';
  return {networkId, asset, symbol, chainAsset:networkId + '/' + standard + ':' + contracts[symbol]};
}

export function walletAddress(networkId, address) {
  if (typeof address !== 'string') return null;
  if (networkId.startsWith('tron:')) {
    if (!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(address)) return null;
    try {
      const bytes = tron.decode(address);
      return bytes.length === 21 && bytes[0] === 0x41 && bytes.slice(1).some(Boolean) ? address : null;
    } catch { return null; }
  }
  return /^0x[0-9a-f]{40}$/i.test(address) && !/^0x0{40}$/i.test(address) ? address.toLowerCase() : null;
}
