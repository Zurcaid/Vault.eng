import { NextResponse } from "next/server";
import type { Address } from "viem";
import {
  ANVIL_CHAIN_ID,
  BASE_SEPOLIA_CHAIN_ID,
  ETH_SEPOLIA_CHAIN_ID,
  isAnvilEnabled,
  type SupportedChainId,
} from "@/config/chains";
import {
  getDemoWalletsForChain,
  getDeploymentForChain,
  isCoreProtocolDeployed,
} from "@/config/contracts";
import {
  DEMO_PERSONA_CATALOG,
  DEMO_WALLET_IDS,
  type SandboxPersonaInfo,
  type SandboxStatusResponse,
} from "@/lib/protocol";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function getAllowedSandboxChainIds(): readonly SupportedChainId[] {
  return isAnvilEnabled()
    ? [ANVIL_CHAIN_ID, BASE_SEPOLIA_CHAIN_ID, ETH_SEPOLIA_CHAIN_ID]
    : [BASE_SEPOLIA_CHAIN_ID, ETH_SEPOLIA_CHAIN_ID];
}

function hasServerSignerConfigForChain(chainId: SupportedChainId): boolean {
  if (chainId === ANVIL_CHAIN_ID) {
    return isAnvilEnabled();
  }
  return Boolean(
    process.env.DEPLOYER_PRIVATE_KEY?.trim() &&
      process.env.DEMO_MNEMONIC?.trim(),
  );
}

export async function GET() {
  const enabled = process.env.SANDBOX_ENABLED === "true";

  const allowedChains: number[] = [];
  const personasByChain: Record<number, SandboxPersonaInfo[]> = {};

  for (const chainId of getAllowedSandboxChainIds()) {
    const deployment = getDeploymentForChain(chainId);
    const demoWallets = getDemoWalletsForChain(chainId);
    const deployed = isCoreProtocolDeployed(chainId);

    const personas: SandboxPersonaInfo[] = [];

    if (demoWallets) {
      for (const walletId of DEMO_WALLET_IDS) {
        const addr = demoWallets[walletId];
        const meta = DEMO_PERSONA_CATALOG.find((item) => item.id === walletId);
        if (addr && meta) {
          personas.push({
            id: walletId,
            label: meta.shortName,
            role: meta.role,
            address: addr as Address,
          });
        }
      }
    }

    if (deployment.deployer) {
      const adminMeta = DEMO_PERSONA_CATALOG.find((item) => item.id === "ADMIN");
      personas.push({
        id: "ADMIN",
        label: adminMeta?.shortName ?? "Admin / Compliance",
        role: adminMeta?.role ?? "Papéis COMPLIANCE_ROLE e GOVERNANCE_ROLE",
        address: deployment.deployer,
      });
    }

    personasByChain[chainId] = personas;

    if (enabled && deployed && personas.length > 0 && hasServerSignerConfigForChain(chainId)) {
      allowedChains.push(chainId);
    }
  }

  const body: SandboxStatusResponse = {
    enabled,
    allowedChains,
    personasByChain,
  };

  return NextResponse.json(body, {
    headers: {
      "Cache-Control": "no-store",
    },
  });
}
