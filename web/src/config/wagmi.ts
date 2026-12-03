import { createConfig, fallback, http, injected } from "wagmi";
import {
  ANVIL_CHAIN_ID,
  BASE_SEPOLIA_CHAIN_ID,
  DEFAULT_RPC_URLS,
  ETH_SEPOLIA_CHAIN_ID,
  SUPPORTED_CHAINS,
  getRpcUrlsForChain,
} from "./chains";

function buildResilientTransport(urls: readonly string[], timeout = 12_000) {
  const unique = Array.from(new Set(urls.filter(Boolean)));
  if (unique.length <= 1) {
    return http(unique[0], { timeout });
  }
  return fallback(
    unique.map((url) => http(url, { timeout })),
    { rank: false, retryCount: 2 },
  );
}

export const wagmiConfig = createConfig({
  chains: SUPPORTED_CHAINS,
  connectors: [
    injected({
      shimDisconnect: true,
    }),
  ],
  transports: {
    [BASE_SEPOLIA_CHAIN_ID]: buildResilientTransport(
      getRpcUrlsForChain(BASE_SEPOLIA_CHAIN_ID),
      12_000,
    ),
    [ETH_SEPOLIA_CHAIN_ID]: buildResilientTransport(
      getRpcUrlsForChain(ETH_SEPOLIA_CHAIN_ID),
      12_000,
    ),
    [ANVIL_CHAIN_ID]: http(DEFAULT_RPC_URLS[ANVIL_CHAIN_ID], { timeout: 5_000 }),
  },
  ssr: true,
});
