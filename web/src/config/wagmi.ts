import { createConfig, fallback, http, injected } from "wagmi";
import {
  ANVIL_CHAIN_ID,
  BASE_SEPOLIA_CHAIN_ID,
  DEFAULT_RPC_URLS,
  ETH_SEPOLIA_CHAIN_ID,
  SUPPORTED_CHAINS,
  getRpcUrlForChain,
} from "./chains";

function buildResilientTransport(
  primaryUrl: string,
  fallbackUrl: string,
) {
  if (primaryUrl === fallbackUrl) {
    return http(primaryUrl, { timeout: 10_000 });
  }
  return fallback([
    http(primaryUrl, { timeout: 10_000 }),
    http(fallbackUrl, { timeout: 10_000 }),
  ]);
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
      getRpcUrlForChain(BASE_SEPOLIA_CHAIN_ID),
      DEFAULT_RPC_URLS[BASE_SEPOLIA_CHAIN_ID],
    ),
    [ETH_SEPOLIA_CHAIN_ID]: buildResilientTransport(
      getRpcUrlForChain(ETH_SEPOLIA_CHAIN_ID),
      DEFAULT_RPC_URLS[ETH_SEPOLIA_CHAIN_ID],
    ),
    [ANVIL_CHAIN_ID]: http(DEFAULT_RPC_URLS[ANVIL_CHAIN_ID], { timeout: 5_000 }),
  },
  ssr: true,
});
