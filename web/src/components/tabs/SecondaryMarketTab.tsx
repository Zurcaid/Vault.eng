"use client";

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Address } from "viem";
import { usePublicClient, useWriteContract } from "wagmi";
import {
  PriceBand,
  evaluateProposalEconomics,
  formatBpsPercentPtBr,
  translateDiagnosis,
  type ComplianceDiagnosis,
  type TranslatedDiagnosis,
} from "@rwa/shared";
import {
  ComplianceEngineAbi,
  RegulatedTokenAbi,
  SecondaryMarketAbi,
} from "@/abi";
import {
  getContractsForChain,
  getDemoWalletsForChain,
  getDeploymentForChain,
  getExplorerTxUrl,
  isCoreProtocolDeployed,
} from "@/config/contracts";
import { decodeProtocolError } from "@/lib/errorDecoder";
import {
  formatSignedTokenAmount,
  formatTimestampPtBr,
  formatTokenAmount,
  parseTokenAmount,
} from "@/lib/format";
import {
  DEMO_PERSONA_CATALOG,
  callSandboxExecute,
  resolveWalletDisplay,
  type SandboxPersonaId,
} from "@/lib/protocol";
import { useAdvancedData } from "../PreferencesProvider";
import {
  ActionFeedbackCard,
  EmptyDeploymentNotice,
  type ActionFeedbackState,
  type TabCommonProps,
} from "./types";

const OFFER_STATUS_LABELS: Record<number, { label: string; cls: string }> = {
  0: {
    label: "ABERTA",
    cls: "bg-success-soft text-success-text border border-success-border",
  },
  1: {
    label: "LIQUIDADA (DvP)",
    cls: "bg-gold-soft text-gold border border-gold-border",
  },
  2: {
    label: "CANCELADA",
    cls: "bg-elevated text-ink-secondary border border-subtle",
  },
  3: {
    label: "EXPIRADA",
    cls: "bg-warning-soft text-warning-text border border-warning-border",
  },
};

const BID_STATUS_LABELS: Record<number, { label: string; cls: string }> = {
  0: {
    label: "ABERTA",
    cls: "bg-success-soft text-success-text border border-success-border",
  },
  1: {
    label: "ACEITA (DvP)",
    cls: "bg-gold-soft text-gold border border-gold-border",
  },
  2: {
    label: "CANCELADA",
    cls: "bg-elevated text-ink-secondary border border-subtle",
  },
  3: {
    label: "REJEITADA",
    cls: "bg-danger-soft text-danger-text border border-danger-border",
  },
  4: {
    label: "EXPIRADA",
    cls: "bg-warning-soft text-warning-text border border-warning-border",
  },
};

interface OnChainOffer {
  offerId: bigint;
  seller: Address;
  baseToken: Address;
  quoteToken: Address;
  baseAmount: bigint;
  minPrice: bigint;
  createdAt: bigint;
  expiresAt: bigint;
  status: number;
}

interface OnChainBid {
  bidId: bigint;
  offerId: bigint;
  buyer: Address;
  grossPrice: bigint;
  buyerFee: bigint;
  totalEscrowed: bigint;
  createdAt: bigint;
  expiresAt: bigint;
  status: number;
}

interface BilateralPreflight {
  baseLeg: TranslatedDiagnosis;
  quoteLeg: TranslatedDiagnosis;
  allAllowed: boolean;
}

export function SecondaryMarketTab({
  chainId,
  executionMode,
  sandboxEnabledForChain,
  sandboxPersona,
  onSelectSandboxPersona,
  connectedAddress,
  walletChainId,
  refreshNonce,
  onRefreshGlobal,
}: TabCommonProps) {
  const { advancedData } = useAdvancedData();
  const isDeployed = isCoreProtocolDeployed(chainId);
  const contracts = getContractsForChain(chainId);
  const deployment = getDeploymentForChain(chainId);
  const demoWallets = getDemoWalletsForChain(chainId);
  const publicClient = usePublicClient({ chainId });
  const { writeContractAsync } = useWriteContract();

  // ---------------------------------------------------------------------------
  // 1. Painel Econômico Interativo (Corredor Ganha-Ganha)
  // ---------------------------------------------------------------------------
  const [simBaseAmount, setSimBaseAmount] = useState("30");
  const [simRefPrice, setSimRefPrice] = useState("1,10");
  const [simProposedGross, setSimProposedGross] = useState("32,34");
  const [remainingDays, setRemainingDays] = useState<number>(150);

  // ---------------------------------------------------------------------------
  // 2. Formulários: Criar Oferta & Enviar Proposta
  // ---------------------------------------------------------------------------
  const [offerAmountInput, setOfferAmountInput] = useState("30");
  const [offerMinPriceInput, setOfferMinPriceInput] = useState("31,50");
  const [offerDurationHours, setOfferDurationHours] = useState("24");

  const [bidOfferIdInput, setBidOfferIdInput] = useState("");
  const [bidGrossInput, setBidGrossInput] = useState("32,34");
  const [bidDurationHours, setBidDurationHours] = useState("12");
  const [confirmBelowFloorBid, setConfirmBelowFloorBid] = useState(false);
  const [confirmedBelowFloorBids, setConfirmedBelowFloorBids] = useState<
    Record<string, boolean>
  >({});

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<ActionFeedbackState | null>(null);

  // Limpa feedback/estados obsoletos ao trocar de rede ou modo de execução (AUD7-04)
  useEffect(() => {
    setFeedback(null);
    setConfirmedBelowFloorBids({});
  }, [chainId, executionMode]);

  useEffect(() => {
    setBidOfferIdInput("");
  }, [chainId]);

  // ---------------------------------------------------------------------------
  // 3. Leitura Direta do Livro de Ofertas, Propostas e Pré-voo Bilateral via Multicall
  // ---------------------------------------------------------------------------
  const marketQuery = useQuery({
    queryKey: ["secondary-market-book", chainId, refreshNonce],
    enabled: Boolean(
      isDeployed &&
        publicClient &&
        contracts.secondaryMarket &&
        contracts.complianceEngine,
    ),
    refetchInterval: 15_000,
    queryFn: async () => {
      if (!publicClient || !contracts.secondaryMarket || !contracts.complianceEngine) {
        return null;
      }

      const marketAddr = contracts.secondaryMarket;
      const engineAddr = contracts.complianceEngine;

      const [feeConfig, latestBlock] = await Promise.all([
        publicClient.readContract({
          address: marketAddr,
          abi: SecondaryMarketAbi,
          functionName: "getFeeConfig",
        }),
        publicClient.getBlock({ blockTag: "latest" }),
      ]);

      // Descoberta paginada segura via multicall em getOffer(1..200) e getBid(1..200) (AUD7-05)
      const MAX_DISCOVERY_ID = 200;
      const BATCH_SIZE = 20;
      const offers: OnChainOffer[] = [];
      let offersTruncated = false;
      for (let start = 1; start <= MAX_DISCOVERY_ID; start += BATCH_SIZE) {
        const calls = Array.from({ length: BATCH_SIZE }, (_, i) => ({
          address: marketAddr,
          abi: SecondaryMarketAbi,
          functionName: "getOffer" as const,
          args: [BigInt(start + i)] as const,
        }));
        const results = await publicClient.multicall({
          contracts: calls,
          allowFailure: true,
        });
        let foundInBatch = 0;
        let lastNonZero = false;
        for (const r of results) {
          if (r.status === "success" && r.result.offerId > 0n) {
            foundInBatch += 1;
            lastNonZero = true;
            offers.push({
              offerId: r.result.offerId,
              seller: r.result.seller,
              baseToken: r.result.baseToken,
              quoteToken: r.result.quoteToken,
              baseAmount: r.result.baseAmount,
              minPrice: r.result.minPrice,
              createdAt: r.result.createdAt,
              expiresAt: r.result.expiresAt,
              status: Number(r.result.status),
            });
          } else {
            lastNonZero = false;
          }
        }
        if (foundInBatch === 0 || !lastNonZero) break;
        if (start + BATCH_SIZE > MAX_DISCOVERY_ID && lastNonZero) {
          offersTruncated = true;
        }
      }

      const bids: OnChainBid[] = [];
      let bidsTruncated = false;
      for (let start = 1; start <= MAX_DISCOVERY_ID; start += BATCH_SIZE) {
        const calls = Array.from({ length: BATCH_SIZE }, (_, i) => ({
          address: marketAddr,
          abi: SecondaryMarketAbi,
          functionName: "getBid" as const,
          args: [BigInt(start + i)] as const,
        }));
        const results = await publicClient.multicall({
          contracts: calls,
          allowFailure: true,
        });
        let foundInBatch = 0;
        let lastNonZero = false;
        for (const r of results) {
          if (r.status === "success" && r.result.bidId > 0n) {
            foundInBatch += 1;
            lastNonZero = true;
            bids.push({
              bidId: r.result.bidId,
              offerId: r.result.offerId,
              buyer: r.result.buyer,
              grossPrice: r.result.grossPrice,
              buyerFee: r.result.buyerFee,
              totalEscrowed: r.result.totalEscrowed,
              createdAt: r.result.createdAt,
              expiresAt: r.result.expiresAt,
              status: Number(r.result.status),
            });
          } else {
            lastNonZero = false;
          }
        }
        if (foundInBatch === 0 || !lastNonZero) break;
        if (start + BATCH_SIZE > MAX_DISCOVERY_ID && lastNonZero) {
          bidsTruncated = true;
        }
      }

      const sellerFeeBps = BigInt(feeConfig[0]);
      const buyerFeeBps = BigInt(feeConfig[1]);
      const primaryFeeBps = BigInt(feeConfig[2]);

      // Pré-voo bilateral para todas as propostas abertas vinculadas a ofertas abertas
      const openOfferMap = new Map<string, OnChainOffer>();
      for (const o of offers) {
        if (o.status === 0) openOfferMap.set(o.offerId.toString(), o);
      }

      const pairsToCheck: { offer: OnChainOffer; bid: OnChainBid }[] = [];
      for (const b of bids) {
        if (b.status === 0) {
          const parentOffer = openOfferMap.get(b.offerId.toString());
          if (parentOffer) {
            pairsToCheck.push({ offer: parentOffer, bid: b });
          }
        }
      }

      const preflightByBidId: Record<string, BilateralPreflight> = {};
      if (pairsToCheck.length > 0) {
        const simCalls = pairsToCheck.flatMap(({ offer, bid }) => {
          const sellerFee = (bid.grossPrice * sellerFeeBps) / 10_000n;
          const sellerNet = bid.grossPrice - sellerFee;
          return [
            {
              address: engineAddr,
              abi: ComplianceEngineAbi,
              functionName: "simulateTransfer" as const,
              args: [
                offer.baseToken,
                offer.seller,
                bid.buyer,
                offer.baseAmount,
              ] as const,
            },
            {
              address: engineAddr,
              abi: ComplianceEngineAbi,
              functionName: "simulateTransfer" as const,
              args: [
                offer.quoteToken,
                bid.buyer,
                offer.seller,
                sellerNet,
              ] as const,
            },
          ];
        });

        const simResults = await publicClient.multicall({
          contracts: simCalls,
          allowFailure: true,
        });

        const resolveSymbol = (addr: Address): string => {
          const lower = addr.toLowerCase();
          if (contracts.eurt?.toLowerCase() === lower) return "EURt";
          if (contracts.usdt?.toLowerCase() === lower) return "USDt";
          if (contracts.gbpt?.toLowerCase() === lower) return "GBPt";
          return "TOKEN";
        };

        pairsToCheck.forEach(({ offer, bid }, idx) => {
          const baseRes = simResults[idx * 2];
          const quoteRes = simResults[idx * 2 + 1];
          if (baseRes?.status === "success" && quoteRes?.status === "success") {
            const toDiag = (
              r: typeof baseRes.result,
            ): ComplianceDiagnosis => ({
              allowed: r.allowed,
              primaryCode: Number(r.primaryCode),
              failureMask: Number(r.failureMask),
              maxAllowedAmount: r.maxAllowedAmount,
              lockupRemainingSeconds: r.lockupRemainingSeconds,
              kycExpiredSinceSeconds: r.kycExpiredSinceSeconds,
              recipientKycExpiredSinceSeconds: r.recipientKycExpiredSinceSeconds,
              senderJurisdiction: Number(r.senderJurisdiction),
              recipientJurisdiction: Number(r.recipientJurisdiction),
            });

            const baseLeg = translateDiagnosis(toDiag(baseRes.result), {
              tokenSymbol: resolveSymbol(offer.baseToken),
            });
            const quoteLeg = translateDiagnosis(toDiag(quoteRes.result), {
              tokenSymbol: resolveSymbol(offer.quoteToken),
            });
            preflightByBidId[bid.bidId.toString()] = {
              baseLeg,
              quoteLeg,
              allAllowed: baseLeg.allowed && quoteLeg.allowed,
            };
          }
        });
      }

      return {
        offers: [...offers].sort((a, b) => Number(b.offerId - a.offerId)),
        bids: [...bids].sort((a, b) => Number(b.bidId - a.bidId)),
        preflightByBidId,
        offersTruncated,
        bidsTruncated,
        feeConfig: {
          sellerFeeBps,
          buyerFeeBps,
          primaryFeeBps,
          feeCollector: feeConfig[3],
        },
        blockTimestamp: latestBlock.timestamp,
      };
    },
  });

  const feeConfig = marketQuery.data?.feeConfig ?? {
    sellerFeeBps: 50n,
    buyerFeeBps: 50n,
    primaryFeeBps: 50n,
    feeCollector: deployment.feeCollector,
  };

  // Cálculo econômico interativo ao vivo
  const interactiveEconomics = useMemo(() => {
    const base = parseTokenAmount(simBaseAmount);
    const ref = parseTokenAmount(simRefPrice);
    const gross = parseTokenAmount(simProposedGross);
    if (!base || !ref || !gross || base <= 0n || ref <= 0n || gross <= 0n) {
      return null;
    }
    return evaluateProposalEconomics({
      baseAmount: base,
      referencePricePerUnit: ref,
      proposedGrossTotal: gross,
      remainingSecondsToMaturity: BigInt(remainingDays) * 86_400n,
      quoteSymbol: "USDt",
      sellerFeeBps: feeConfig.sellerFeeBps,
      buyerFeeBps: feeConfig.buyerFeeBps,
      primaryFeeBps: feeConfig.primaryFeeBps,
    });
  }, [
    simBaseAmount,
    simRefPrice,
    simProposedGross,
    remainingDays,
    feeConfig.sellerFeeBps,
    feeConfig.buyerFeeBps,
    feeConfig.primaryFeeBps,
  ]);

  const openOffers = useMemo(
    () => (marketQuery.data?.offers ?? []).filter((o) => o.status === 0),
    [marketQuery.data?.offers],
  );
  const closedOffers = useMemo(
    () => (marketQuery.data?.offers ?? []).filter((o) => o.status !== 0),
    [marketQuery.data?.offers],
  );

  // Seleciona automaticamente a primeira oferta aberta para o formulário de proposta
  const selectedBidOffer = useMemo(() => {
    if (openOffers.length === 0) return null;
    if (bidOfferIdInput) {
      const found = openOffers.find(
        (o) => o.offerId.toString() === bidOfferIdInput,
      );
      if (found) return found;
    }
    return openOffers[0];
  }, [openOffers, bidOfferIdInput]);

  // Avaliação econômica da proposta que o usuário está prestes a enviar
  const formBidEconomics = useMemo(() => {
    if (!selectedBidOffer) return null;
    const gross = parseTokenAmount(bidGrossInput);
    const ref = parseTokenAmount(simRefPrice) ?? 1_100_000n;
    if (!gross || gross <= 0n) return null;
    const resolveQuote = (addr: Address): string => {
      const lower = addr.toLowerCase();
      if (contracts.eurt?.toLowerCase() === lower) return "EURt";
      if (contracts.usdt?.toLowerCase() === lower) return "USDt";
      if (contracts.gbpt?.toLowerCase() === lower) return "GBPt";
      return "TOKEN";
    };
    return evaluateProposalEconomics({
      baseAmount: selectedBidOffer.baseAmount,
      referencePricePerUnit: ref,
      proposedGrossTotal: gross,
      remainingSecondsToMaturity: BigInt(remainingDays) * 86_400n,
      quoteSymbol: resolveQuote(selectedBidOffer.quoteToken),
      sellerFeeBps: feeConfig.sellerFeeBps,
      buyerFeeBps: feeConfig.buyerFeeBps,
      primaryFeeBps: feeConfig.primaryFeeBps,
    });
  }, [
    selectedBidOffer,
    bidGrossInput,
    simRefPrice,
    remainingDays,
    contracts.eurt,
    contracts.usdt,
    contracts.gbpt,
    feeConfig.sellerFeeBps,
    feeConfig.buyerFeeBps,
    feeConfig.primaryFeeBps,
  ]);

  const activeActorAddress: Address | undefined = useMemo(() => {
    if (executionMode === "wallet") return connectedAddress;
    if (executionMode === "sandbox") {
      if (sandboxPersona === "ADMIN") return deployment.deployer ?? undefined;
      return demoWallets?.[sandboxPersona];
    }
    return undefined;
  }, [
    executionMode,
    connectedAddress,
    sandboxPersona,
    deployment.deployer,
    demoWallets,
  ]);

  const canWrite =
    (executionMode === "sandbox" && sandboxEnabledForChain) ||
    (executionMode === "wallet" &&
      Boolean(connectedAddress) &&
      walletChainId === chainId);

  const tokenSymbolOf = (addr: Address): string => {
    const lower = addr.toLowerCase();
    if (contracts.eurt?.toLowerCase() === lower) return "EURt";
    if (contracts.usdt?.toLowerCase() === lower) return "USDt";
    if (contracts.gbpt?.toLowerCase() === lower) return "GBPt";
    return "TOKEN";
  };

  const personaForAddress = (addr: Address): SandboxPersonaId | null => {
    if (!demoWallets) return null;
    for (const [k, v] of Object.entries(demoWallets)) {
      if (v.toLowerCase() === addr.toLowerCase()) {
        return k as SandboxPersonaId;
      }
    }
    return null;
  };

  // ---------------------------------------------------------------------------
  // Ações On-Chain (Sandbox + MetaMask)
  // ---------------------------------------------------------------------------
  const runMarketAction = async (
    key: string,
    fn: () => Promise<void>,
  ) => {
    setBusyKey(key);
    setFeedback(null);
    try {
      await fn();
      onRefreshGlobal();
      await marketQuery.refetch();
    } catch (err) {
      const decoded = decodeProtocolError(err, { tokenSymbol: "EURt" });
      setFeedback({
        kind: "error",
        title: decoded.translated.titlePtBr,
        message: decoded.translated.messagePtBr,
        decodedError: decoded.translated,
        errorName: decoded.errorName,
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateOffer = () =>
    runMarketAction("createOffer", async () => {
      const baseAmount = parseTokenAmount(offerAmountInput);
      const minPrice = parseTokenAmount(offerMinPriceInput);
      const hours = Number(offerDurationHours);
      if (!baseAmount || baseAmount <= 0n || !minPrice || minPrice <= 0n) {
        setFeedback({
          kind: "error",
          title: "Parâmetros inválidos",
          message: "Informe quantidade e preço mínimo maiores que zero (até 6 casas decimais).",
        });
        return;
      }
      const durationSeconds = Math.max(300, Math.floor((Number.isFinite(hours) ? hours : 24) * 3600));

      if (executionMode === "sandbox") {
        const res = await callSandboxExecute({
          action: "createOffer",
          chainId,
          persona: sandboxPersona,
          baseToken: "EURt",
          quoteToken: "USDt",
          baseAmount: baseAmount.toString(),
          minPrice: minPrice.toString(),
          durationSeconds,
        });
        setFeedback({
          kind: res.ok ? "success" : "error",
          title: res.ok ? "Oferta criada no livro!" : "Falha ao criar oferta",
          message: res.message,
          txHash: res.txHash,
          approvalTxHash: res.approvalTxHash,
          explorerUrl: res.explorerUrl,
          decodedError: res.decodedError,
          errorName: res.errorName,
        });
        return;
      }

      if (executionMode === "wallet" && connectedAddress && publicClient && contracts.eurt && contracts.usdt && contracts.secondaryMarket) {
        const allowance = await publicClient.readContract({
          address: contracts.eurt,
          abi: RegulatedTokenAbi,
          functionName: "allowance",
          args: [connectedAddress, contracts.secondaryMarket],
        });
        let approveHash: Address | undefined;
        if (allowance < baseAmount) {
          approveHash = await writeContractAsync({
            chainId,
            address: contracts.eurt,
            abi: RegulatedTokenAbi,
            functionName: "approve",
            args: [contracts.secondaryMarket, baseAmount],
          });
          await publicClient.waitForTransactionReceipt({ hash: approveHash });
        }
        const block = await publicClient.getBlock({ blockTag: "latest" });
        const expiresAt = block.timestamp + BigInt(durationSeconds);
        const txHash = await writeContractAsync({
          chainId,
          address: contracts.secondaryMarket,
          abi: SecondaryMarketAbi,
          functionName: "createOffer",
          args: [contracts.eurt, contracts.usdt, baseAmount, minPrice, expiresAt],
        });
        await publicClient.waitForTransactionReceipt({ hash: txHash });
        setFeedback({
          kind: "success",
          title: "Oferta criada com escrow de EURt!",
          message: "Sua oferta já está disponível no livro do Mercado Secundário.",
          txHash,
          approvalTxHash: approveHash,
          explorerUrl: getExplorerTxUrl(chainId, txHash),
        });
      }
    });

  const handleSubmitBid = () =>
    runMarketAction("submitBid", async () => {
      if (!selectedBidOffer) return;
      const grossPrice = parseTokenAmount(bidGrossInput);
      const hours = Number(bidDurationHours);
      if (!grossPrice || grossPrice <= 0n) {
        setFeedback({
          kind: "error",
          title: "Preço bruto inválido",
          message: "Informe o valor total da proposta em USDt (até 6 casas decimais).",
        });
        return;
      }
      if (
        formBidEconomics?.priceBand === PriceBand.ABAIXO_DO_PISO &&
        !confirmBelowFloorBid
      ) {
        setFeedback({
          kind: "error",
          title: "Confirmação do Alerta de Proteção necessária",
          message:
            "Esta proposta está abaixo do piso do vendedor (P_min). Marque a caixa de ciência abaixo do formulário para enviá-la conscientemente.",
        });
        return;
      }

      const durationSeconds = Math.max(300, Math.floor((Number.isFinite(hours) ? hours : 12) * 3600));

      if (executionMode === "sandbox") {
        const res = await callSandboxExecute({
          action: "submitBid",
          chainId,
          persona: sandboxPersona,
          offerId: selectedBidOffer.offerId.toString(),
          grossPrice: grossPrice.toString(),
          durationSeconds,
        });
        setFeedback({
          kind: res.ok ? "success" : "error",
          title: res.ok
            ? `Proposta enviada para Oferta #${selectedBidOffer.offerId.toString()}!`
            : "Falha ao enviar proposta",
          message: res.message,
          txHash: res.txHash,
          approvalTxHash: res.approvalTxHash,
          explorerUrl: res.explorerUrl,
          decodedError: res.decodedError,
          errorName: res.errorName,
        });
        return;
      }

      if (executionMode === "wallet" && connectedAddress && publicClient && contracts.secondaryMarket) {
        const buyerFee = (grossPrice * feeConfig.buyerFeeBps) / 10_000n;
        const totalEscrowed = grossPrice + buyerFee;
        const allowance = await publicClient.readContract({
          address: selectedBidOffer.quoteToken,
          abi: RegulatedTokenAbi,
          functionName: "allowance",
          args: [connectedAddress, contracts.secondaryMarket],
        });
        let approveHash: Address | undefined;
        if (allowance < totalEscrowed) {
          approveHash = await writeContractAsync({
            chainId,
            address: selectedBidOffer.quoteToken,
            abi: RegulatedTokenAbi,
            functionName: "approve",
            args: [contracts.secondaryMarket, totalEscrowed],
          });
          await publicClient.waitForTransactionReceipt({ hash: approveHash });
        }
        const block = await publicClient.getBlock({ blockTag: "latest" });
        const expiresAt = block.timestamp + BigInt(durationSeconds);
        const txHash = await writeContractAsync({
          chainId,
          address: contracts.secondaryMarket,
          abi: SecondaryMarketAbi,
          functionName: "submitBid",
          args: [selectedBidOffer.offerId, grossPrice, expiresAt],
        });
        await publicClient.waitForTransactionReceipt({ hash: txHash });
        setFeedback({
          kind: "success",
          title: "Proposta registrada com escrow em USDt!",
          message: "Valor bruto + taxa do comprador (0,50%) bloqueados em custódia.",
          txHash,
          approvalTxHash: approveHash,
          explorerUrl: getExplorerTxUrl(chainId, txHash),
        });
      }
    });

  const handleAcceptBid = (
    offer: OnChainOffer,
    bid: OnChainBid,
    forceDirect: boolean,
  ) =>
    runMarketAction(
      `accept-${bid.bidId.toString()}-${forceDirect ? "force" : "norm"}`,
      async () => {
        if (executionMode === "sandbox") {
          const sellerPersona = personaForAddress(offer.seller) ?? sandboxPersona;
          const res = await callSandboxExecute({
            action: "acceptBid",
            chainId,
            persona: sellerPersona,
            offerId: offer.offerId.toString(),
            bidId: bid.bidId.toString(),
            forceDirect,
          });
          setFeedback({
            kind:
              res.receiptStatus === "success"
                ? "success"
                : res.receiptStatus === "reverted"
                  ? "reverted"
                  : "error",
            title:
              res.receiptStatus === "success"
                ? `Liquidação Atômica DvP Concluída (Oferta #${offer.offerId.toString()})`
                : res.receiptStatus === "reverted"
                  ? "Revert Atômico DvP Provado On-Chain!"
                  : "Aceite recusado",
            message: res.message,
            txHash: res.txHash,
            explorerUrl: res.explorerUrl,
            decodedError: res.decodedError,
            errorName: res.errorName,
          });
          return;
        }

        if (executionMode === "wallet" && connectedAddress && publicClient && contracts.secondaryMarket) {
          let preSimErr: unknown = null;
          if (forceDirect) {
            try {
              await publicClient.simulateContract({
                address: contracts.secondaryMarket,
                abi: SecondaryMarketAbi,
                functionName: "acceptBid",
                args: [offer.offerId, bid.bidId],
                account: connectedAddress,
              });
            } catch (err) {
              preSimErr = err;
            }
          }
          const txHash = await writeContractAsync({
            chainId,
            address: contracts.secondaryMarket,
            abi: SecondaryMarketAbi,
            functionName: "acceptBid",
            args: [offer.offerId, bid.bidId],
            ...(forceDirect ? { gas: 350_000n } : {}),
          });
          const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
          if (receipt.status === "reverted") {
            const decoded = decodeProtocolError(
              preSimErr ?? new Error("acceptBid reverted"),
              { tokenSymbol: "EURt" },
            );
            setFeedback({
              kind: "reverted",
              title: "Revert Atômico DvP Provado On-Chain!",
              message:
                "A liquidação foi abortada atomicamente pelo contrato inteligente (status = 0). Nenhum EURt ou USDt trocou de mãos.",
              txHash,
              explorerUrl: getExplorerTxUrl(chainId, txHash),
              decodedError: decoded.translated,
              errorName: decoded.errorName,
            });
          } else {
            setFeedback({
              kind: "success",
              title: "Liquidação Atômica DvP Concluída!",
              message: "EURt entregue ao comprador, USDt líquido entregue ao vendedor e spread creditado na tesouraria.",
              txHash,
              explorerUrl: getExplorerTxUrl(chainId, txHash),
            });
          }
        }
      },
    );

  const handleLifecycleAction = (
    action: "cancelOffer" | "expireOffer" | "cancelBid" | "rejectBid" | "refundBid",
    id: bigint,
    suggestedPersona?: SandboxPersonaId | null,
  ) =>
    runMarketAction(`${action}-${id.toString()}`, async () => {
      if (executionMode === "sandbox") {
        const res = await callSandboxExecute({
          action,
          chainId,
          persona: suggestedPersona ?? sandboxPersona,
          ...(action === "cancelOffer" || action === "expireOffer"
            ? { offerId: id.toString() }
            : { bidId: id.toString() }),
        });
        setFeedback({
          kind: res.ok ? "success" : "error",
          title: res.ok ? "Ação executada no mercado" : "Ação recusada",
          message: res.message,
          txHash: res.txHash,
          explorerUrl: res.explorerUrl,
          decodedError: res.decodedError,
          errorName: res.errorName,
        });
        return;
      }

      if (executionMode === "wallet" && publicClient && contracts.secondaryMarket) {
        const txHash = await writeContractAsync({
          chainId,
          address: contracts.secondaryMarket,
          abi: SecondaryMarketAbi,
          functionName: action,
          args: [id],
        });
        await publicClient.waitForTransactionReceipt({ hash: txHash });
        setFeedback({
          kind: "success",
          title: "Operação confirmada",
          message: advancedData
            ? `Função ${action}(#${id.toString()}) executada com sucesso.`
            : `Operação #${id.toString()} confirmada com sucesso no mercado secundário.`,
          txHash,
          explorerUrl: getExplorerTxUrl(chainId, txHash),
        });
      }
    });

  // Cálculo da barra visual do Corredor Ganha-Ganha (sempre antes de qualquer return condicional — AUD7-01)
  const corridorBarMetrics = useMemo(() => {
    if (!interactiveEconomics) return null;
    const floor = Number(interactiveEconomics.sellerFloorPrice);
    const ceil = Number(interactiveEconomics.buyerCeilingPrice);
    const proposed = Number(parseTokenAmount(simProposedGross) ?? 0n);
    const minDomain = Math.min(floor, ceil, proposed) * 0.97;
    const maxDomain = Math.max(floor, ceil, proposed) * 1.03;
    const span = Math.max(1, maxDomain - minDomain);
    const pct = (val: number) =>
      Math.max(0, Math.min(100, ((val - minDomain) / span) * 100));

    return {
      floorPct: pct(floor),
      ceilPct: pct(ceil),
      proposedPct: pct(proposed),
    };
  }, [interactiveEconomics, simProposedGross]);

  const currentDay = 180 - remainingDays;
  // Evita Date.now() no render inicial (AUD7-08)
  const nowChainTs = marketQuery.data?.blockTimestamp ?? 0n;

  if (!isDeployed) {
    return (
      <EmptyDeploymentNotice
        chainId={chainId}
        moduleName="Mercado Secundário"
      />
    );
  }

  const friendlyActorName = (addr: Address) => {
    const display = resolveWalletDisplay(addr, demoWallets, {
      deployer: deployment.deployer,
      feeCollector: deployment.feeCollector,
      secondaryMarket: contracts.secondaryMarket,
    });
    if (display.tag) {
      const meta = DEMO_PERSONA_CATALOG.find((p) => p.id === display.tag);
      return {
        primary: meta ? meta.shortName : display.tag,
        short: display.short,
      };
    }
    return {
      primary: advancedData ? display.short : "Carteira externa",
      short: display.short,
    };
  };

  return (
    <div className="space-y-6">
      {feedback && (
        <ActionFeedbackCard
          feedback={feedback}
          chainId={chainId}
          onDismiss={() => setFeedback(null)}
        />
      )}

      {/* ===================================================================== */}
      {/* 1. PAINEL ECONÔMICO INTERATIVO (CORREDOR GANHA-GANHA)                 */}
      {/* ===================================================================== */}
      <section className="vault-card rounded-2xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-serif text-xl sm:text-2xl font-semibold tracking-tight text-ink">
              Simulador do Corredor Ganha-Ganha &amp; Alerta de Proteção ao Vendedor
            </h2>
            <p className="text-sm text-ink-secondary mt-1 leading-relaxed">
              {advancedData ? (
                <>
                  Cálculo determinístico com 6 casas decimais (espelho 1:1 do{" "}
                  <code className="font-mono text-ink">
                    SecondaryMarket.evaluateProposalEconomics
                  </code>
                  ).
                </>
              ) : (
                "Simulação econômica com 6 casas decimais para comparar a proposta com o resgate direto e o mercado primário."
              )}{" "}
              Taxas ativas: vendedor{" "}
              <strong className="text-ink">{formatBpsPercentPtBr(feeConfig.sellerFeeBps)}</strong> · comprador{" "}
              <strong className="text-ink">{formatBpsPercentPtBr(feeConfig.buyerFeeBps)}</strong> · primário{" "}
              <strong className="text-ink">{formatBpsPercentPtBr(feeConfig.primaryFeeBps)}</strong>.
            </p>
          </div>
          {interactiveEconomics && (
            <span
              className={`rounded-full px-3.5 py-1 text-xs font-bold tracking-wide ${
                interactiveEconomics.priceBand === PriceBand.CORREDOR_GANHA_GANHA
                  ? "vault-btn-success"
                  : interactiveEconomics.priceBand === PriceBand.ABAIXO_DO_PISO
                    ? "vault-btn-danger"
                    : "vault-btn-warning"
              }`}
            >
              {interactiveEconomics.priceBand}
            </span>
          )}
        </div>

        {/* Inputs + Slider de Dias Restantes */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 text-sm">
          <div>
            <label className="block text-xs font-semibold uppercase tracking-[0.08em] text-ink-secondary mb-1.5">
              Lote (EURt)
            </label>
            <input
              type="text"
              value={simBaseAmount}
              onChange={(e) => setSimBaseAmount(e.target.value)}
              className="vault-input w-full min-h-[44px] rounded-xl px-3.5 py-2.5 font-mono text-sm sm:text-base font-semibold"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold uppercase tracking-[0.08em] text-ink-secondary mb-1.5">
              Cotação de Tela (USDt/EURt)
            </label>
            <input
              type="text"
              value={simRefPrice}
              onChange={(e) => setSimRefPrice(e.target.value)}
              className="vault-input w-full min-h-[44px] rounded-xl px-3.5 py-2.5 font-mono text-sm sm:text-base font-semibold"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold uppercase tracking-[0.08em] text-ink-secondary mb-1.5">
              Proposta Bruta (USDt)
            </label>
            <input
              type="text"
              value={simProposedGross}
              onChange={(e) => setSimProposedGross(e.target.value)}
              className="vault-input w-full min-h-[44px] rounded-xl px-3.5 py-2.5 font-mono text-sm sm:text-base font-semibold"
            />
          </div>
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-semibold uppercase tracking-[0.08em] text-ink-secondary">
                Dias até Vencimento
              </label>
              <span className="font-mono text-xs sm:text-sm font-bold text-gold">
                {remainingDays}d (Dia {currentDay})
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={150}
              step={1}
              value={remainingDays}
              onChange={(e) => setRemainingDays(Number(e.target.value))}
              className="vault-range w-full cursor-pointer mt-2"
            />
            <div className="flex justify-between text-xs text-ink-muted font-mono mt-1.5">
              <span>0d · 0%</span>
              <button
                type="button"
                onClick={() => setRemainingDays(15)}
                className="underline text-warning-text hover:opacity-80 cursor-pointer"
              >
                Dia 165 (fecha)
              </button>
              <span>150d · 5%</span>
            </div>
          </div>
        </div>

        {interactiveEconomics && corridorBarMetrics && (
          <div className="space-y-4">
            {/* Alerta Dinâmico das 3 Faixas */}
            <div
              className={`rounded-xl border p-4 sm:p-5 text-sm ${
                interactiveEconomics.alertSeverity === "success"
                  ? "border-success-border bg-success-soft text-success-text"
                  : interactiveEconomics.alertSeverity === "danger"
                    ? "border-danger-border bg-danger-soft text-danger-text"
                    : "border-warning-border bg-warning-soft text-warning-text"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <strong className="text-sm sm:text-base font-bold text-ink">
                  {interactiveEconomics.alertTitlePtBr}
                </strong>
                <span className="font-mono text-xs sm:text-sm">
                  Penalidade de saída antecipada:{" "}
                  <strong className="text-ink">
                    {formatBpsPercentPtBr(interactiveEconomics.earlyExitPenaltyBps)}
                  </strong>{" "}
                  · Corredor:{" "}
                  <strong className="text-ink">
                    {interactiveEconomics.corridorOpen ? "ABERTO" : "FECHADO (Dia ≥ 165)"}
                  </strong>
                </span>
              </div>
              <p className="mt-1.5 leading-relaxed text-ink-secondary">
                {interactiveEconomics.alertMessagePtBr}
              </p>
            </div>

            {/* Barra Visual do Corredor */}
            <div className="vault-card-elevated rounded-xl p-4 sm:p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm text-ink-secondary font-mono">
                <span>
                  Piso Vendedor (P_min):{" "}
                  <strong className="text-ink">
                    {formatTokenAmount(interactiveEconomics.sellerFloorPrice)} USDt
                  </strong>
                </span>
                <span>
                  Proposta:{" "}
                  <strong className="text-gold">
                    {formatTokenAmount(parseTokenAmount(simProposedGross))} USDt
                  </strong>
                </span>
                <span>
                  Teto Comprador (P_max):{" "}
                  <strong className="text-ink">
                    {formatTokenAmount(interactiveEconomics.buyerCeilingPrice)} USDt
                  </strong>
                </span>
              </div>

              <div className="relative h-4 rounded-full bg-elevated border border-subtle overflow-hidden">
                {interactiveEconomics.corridorOpen && (
                  <div
                    className="absolute top-0 bottom-0 bg-success/45"
                    style={{
                      left: `${corridorBarMetrics.floorPct}%`,
                      width: `${Math.max(
                        1,
                        corridorBarMetrics.ceilPct - corridorBarMetrics.floorPct,
                      )}%`,
                    }}
                    title="Zona Ganha-Ganha"
                  />
                )}
                {/* Marcador P_min */}
                <div
                  className="absolute top-0 bottom-0 w-0.5 bg-danger"
                  style={{ left: `${corridorBarMetrics.floorPct}%` }}
                  title="Piso do Vendedor (P_min)"
                />
                {/* Marcador P_max */}
                <div
                  className="absolute top-0 bottom-0 w-0.5 bg-warning"
                  style={{ left: `${corridorBarMetrics.ceilPct}%` }}
                  title="Teto do Comprador (P_max)"
                />
                {/* Marcador Proposta */}
                <div
                  className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 h-4 w-4 rounded-full bg-gold ring-2 ring-surface-solid shadow-xs"
                  style={{ left: `${corridorBarMetrics.proposedPct}%` }}
                  title="Posição da Proposta"
                />
              </div>
            </div>

            {/* Tabela de Conta Aberta (6 casas decimais) */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
              <div className="vault-card-elevated rounded-xl p-4">
                <div className="text-xs text-ink-secondary">Valor de Referência (V_ref)</div>
                <div className="mt-1 font-mono text-base font-semibold text-ink">
                  {formatTokenAmount(interactiveEconomics.referenceValue)} USDt
                </div>
              </div>
              <div className="vault-card-elevated rounded-xl p-4">
                <div className="text-xs text-ink-secondary">Resgate Direto Líquido</div>
                <div className="mt-1 font-mono text-base font-semibold text-ink">
                  {formatTokenAmount(interactiveEconomics.directRedemptionNet)} USDt
                </div>
              </div>
              <div className="vault-card-elevated rounded-xl p-4">
                <div className="text-xs text-ink-secondary">Custo Mercado Primário</div>
                <div className="mt-1 font-mono text-base font-semibold text-ink">
                  {formatTokenAmount(interactiveEconomics.primaryTotalCost)} USDt
                </div>
              </div>
              <div className="vault-card-elevated rounded-xl p-4">
                <div className="text-xs text-ink-secondary">Receita Plataforma (1,00%)</div>
                <div className="mt-1 font-mono text-base font-semibold text-ink">
                  {formatTokenAmount(interactiveEconomics.platformTotalFee)} USDt
                </div>
              </div>
              <div className="rounded-xl border border-success-border bg-success-soft p-4">
                <div className="text-xs text-success-text">Líquido Vendedor (pós 0,50%)</div>
                <div className="mt-1 font-mono text-base font-semibold text-ink">
                  {formatTokenAmount(interactiveEconomics.sellerNetProceeds)} USDt
                </div>
              </div>
              <div className="rounded-xl border border-success-border bg-success-soft p-4">
                <div className="text-xs text-success-text">Ganho Vendedor vs. Resgate</div>
                <div
                  className={`mt-1 font-mono text-base font-semibold ${
                    interactiveEconomics.sellerGainVsDirect >= 0n
                      ? "text-success-text"
                      : "text-danger-text"
                  }`}
                >
                  {formatSignedTokenAmount(interactiveEconomics.sellerGainVsDirect)} USDt
                </div>
              </div>
              <div className="rounded-xl border border-gold-border bg-gold-soft p-4">
                <div className="text-xs text-gold">Total Comprador (custódia)</div>
                <div className="mt-1 font-mono text-base font-semibold text-ink">
                  {formatTokenAmount(interactiveEconomics.buyerTotalOutlay)} USDt
                </div>
              </div>
              <div className="rounded-xl border border-gold-border bg-gold-soft p-4">
                <div className="text-xs text-gold">Economia Comprador vs. Primário</div>
                <div
                  className={`mt-1 font-mono text-base font-semibold ${
                    interactiveEconomics.buyerGainVsPrimary >= 0n
                      ? "text-success-text"
                      : "text-warning-text"
                  }`}
                >
                  {formatSignedTokenAmount(interactiveEconomics.buyerGainVsPrimary)} USDt
                </div>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* ===================================================================== */}
      {/* 2. FORMULÁRIOS: CRIAR OFERTA & ENVIAR PROPOSTA                        */}
      {/* ===================================================================== */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Criar Oferta */}
        <section className="vault-card rounded-2xl p-5 sm:p-6 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="font-serif text-xl font-semibold tracking-tight text-ink">
                Criar Oferta de Venda (EURt → USDt)
              </h2>
              <p className="text-sm text-ink-secondary mt-0.5">
                {advancedData ? (
                  <>
                    Executa <code className="font-mono text-ink">approve</code> +{" "}
                    <code className="font-mono text-ink">createOffer</code> bloqueando EURt em escrow.
                  </>
                ) : (
                  "Bloqueia os ativos EURt em custódia segura até a liquidação ou cancelamento."
                )}
              </p>
            </div>
            {executionMode === "sandbox" && (
              <span className="rounded-full bg-gold-soft border border-gold-border px-3 py-1 text-xs font-semibold text-gold">
                Perfil: {sandboxPersona}
              </span>
            )}
          </div>

          <div className="grid grid-cols-3 gap-3 text-sm">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-[0.08em] text-ink-secondary mb-1.5">
                Qtd. (EURt)
              </label>
              <input
                type="text"
                value={offerAmountInput}
                onChange={(e) => setOfferAmountInput(e.target.value)}
                className="vault-input w-full min-h-[44px] rounded-xl px-3.5 py-2.5 font-mono text-sm sm:text-base font-semibold"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase tracking-[0.08em] text-ink-secondary mb-1.5">
                Mínimo (USDt)
              </label>
              <input
                type="text"
                value={offerMinPriceInput}
                onChange={(e) => setOfferMinPriceInput(e.target.value)}
                className="vault-input w-full min-h-[44px] rounded-xl px-3.5 py-2.5 font-mono text-sm sm:text-base font-semibold"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase tracking-[0.08em] text-ink-secondary mb-1.5">
                Validade (h)
              </label>
              <input
                type="number"
                min={1}
                max={720}
                value={offerDurationHours}
                onChange={(e) => setOfferDurationHours(e.target.value)}
                className="vault-input w-full min-h-[44px] rounded-xl px-3.5 py-2.5 font-mono text-sm sm:text-base font-semibold"
              />
            </div>
          </div>

          <button
            type="button"
            disabled={!canWrite || busyKey !== null}
            onClick={handleCreateOffer}
            className="vault-btn-primary w-full min-h-[46px] rounded-xl px-5 py-3 text-sm sm:text-base font-semibold disabled:opacity-45 cursor-pointer"
          >
            {busyKey === "createOffer"
              ? "Aprovando e criando oferta…"
              : "Criar Oferta com Custódia de EURt"}
          </button>
        </section>

        {/* Enviar Proposta */}
        <section className="vault-card rounded-2xl p-5 sm:p-6 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="font-serif text-xl font-semibold tracking-tight text-ink">
                Enviar Proposta de Compra
              </h2>
              <p className="text-sm text-ink-secondary mt-0.5">
                {advancedData ? (
                  <>
                    Bloqueia <code className="font-mono text-ink">grossPrice + 0,50%</code> em USDt no escrow.
                  </>
                ) : (
                  "Bloqueia o valor da proposta mais taxa de 0,50% em USDt na custódia."
                )}
              </p>
            </div>
            {formBidEconomics && (
              <span
                className={`rounded-full px-3 py-0.5 text-xs font-bold border ${
                  formBidEconomics.priceBand === PriceBand.CORREDOR_GANHA_GANHA
                    ? "bg-success-soft text-success-text border-success-border"
                    : formBidEconomics.priceBand === PriceBand.ABAIXO_DO_PISO
                      ? "bg-danger-soft text-danger-text border-danger-border"
                      : "bg-warning-soft text-warning-text border-warning-border"
                }`}
              >
                {formBidEconomics.priceBand}
              </span>
            )}
          </div>

          <div className="grid grid-cols-3 gap-3 text-sm">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-[0.08em] text-ink-secondary mb-1.5">
                Oferta Aberta
              </label>
              <select
                value={selectedBidOffer?.offerId.toString() ?? ""}
                onChange={(e) => setBidOfferIdInput(e.target.value)}
                className="vault-select w-full min-h-[44px] rounded-xl px-3 py-2.5 font-mono text-sm font-semibold"
              >
                {openOffers.length === 0 ? (
                  <option value="">Nenhuma aberta</option>
                ) : (
                  openOffers.map((o) => (
                    <option key={o.offerId.toString()} value={o.offerId.toString()}>
                      #{o.offerId.toString()} ({formatTokenAmount(o.baseAmount)} {tokenSymbolOf(o.baseToken)})
                    </option>
                  ))
                )}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase tracking-[0.08em] text-ink-secondary mb-1.5">
                Valor (USDt)
              </label>
              <input
                type="text"
                value={bidGrossInput}
                onChange={(e) => setBidGrossInput(e.target.value)}
                className="vault-input w-full min-h-[44px] rounded-xl px-3.5 py-2.5 font-mono text-sm sm:text-base font-semibold"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase tracking-[0.08em] text-ink-secondary mb-1.5">
                Validade (h)
              </label>
              <input
                type="number"
                min={1}
                max={720}
                value={bidDurationHours}
                onChange={(e) => setBidDurationHours(e.target.value)}
                className="vault-input w-full min-h-[44px] rounded-xl px-3.5 py-2.5 font-mono text-sm sm:text-base font-semibold"
              />
            </div>
          </div>

          {formBidEconomics && (
            <div className="vault-card-elevated rounded-xl px-4 py-3 text-xs sm:text-sm text-ink-secondary flex flex-wrap justify-between gap-2">
              <span>
                Total em custódia:{" "}
                <strong className="font-mono text-ink">
                  {formatTokenAmount(formBidEconomics.buyerTotalOutlay)}{" "}
                  {selectedBidOffer ? tokenSymbolOf(selectedBidOffer.quoteToken) : "USDt"}
                </strong>{" "}
                (taxa {formatTokenAmount(formBidEconomics.buyerFee)})
              </span>
              <span>
                Líquido p/ vendedor:{" "}
                <strong className="font-mono text-ink">
                  {formatTokenAmount(formBidEconomics.sellerNetProceeds)}{" "}
                  {selectedBidOffer ? tokenSymbolOf(selectedBidOffer.quoteToken) : "USDt"}
                </strong>
              </span>
            </div>
          )}

          {formBidEconomics?.priceBand === PriceBand.ABAIXO_DO_PISO && (
            <label className="flex items-start gap-2.5 rounded-xl border border-danger-border bg-danger-soft p-3.5 text-xs sm:text-sm text-danger-text cursor-pointer">
              <input
                type="checkbox"
                checked={confirmBelowFloorBid}
                onChange={(e) => setConfirmBelowFloorBid(e.target.checked)}
                className="mt-1 accent-danger h-4 w-4"
              />
              <span>
                <strong className="text-ink">Alerta de Proteção ao Vendedor:</strong> esta proposta está abaixo do piso{" "}
                <span className="font-mono font-semibold text-ink">
                  {formatTokenAmount(formBidEconomics.sellerFloorPrice)}{" "}
                  {selectedBidOffer ? tokenSymbolOf(selectedBidOffer.quoteToken) : "USDt"}
                </span>
                . Confirmo que desejo enviá-la mesmo assim.
              </span>
            </label>
          )}

          <button
            type="button"
            disabled={!canWrite || !selectedBidOffer || busyKey !== null}
            onClick={handleSubmitBid}
            className="vault-btn-gold w-full min-h-[46px] rounded-xl px-5 py-3 text-sm sm:text-base font-semibold disabled:opacity-45 cursor-pointer"
          >
            {busyKey === "submitBid"
              ? "Aprovando USDt e enviando proposta…"
              : "Enviar Proposta (Bloquear USDt em Custódia)"}
          </button>
        </section>
      </div>

      {/* ===================================================================== */}
      {/* 3. LIVRO DE OFERTAS ABERTAS + PROPOSTAS + PRÉ-VOO BILATERAL           */}
      {/* ===================================================================== */}
      <section className="vault-card rounded-2xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-serif text-xl sm:text-2xl font-semibold tracking-tight text-ink">
              Livro de Ofertas Abertas ({openOffers.length})
            </h2>
            <p className="text-sm text-ink-secondary mt-0.5">
              {advancedData ? (
                <>
                  Leitura direta de estado on-chain via{" "}
                  <code className="font-mono text-ink">multicall</code> (sem depender de{" "}
                  <code className="font-mono text-ink">eth_getLogs</code>), com revalidação bilateral automática e Alerta de Proteção ao Vendedor antes do aceite DvP.
                </>
              ) : (
                "Ofertas ativas com revalidação automática de compliance bilateral e proteção ao vendedor antes da liquidação DvP."
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={() => marketQuery.refetch()}
            className="vault-btn-secondary min-h-[42px] rounded-xl px-4 py-2 text-sm font-semibold cursor-pointer shrink-0"
          >
            {marketQuery.isFetching ? "Atualizando…" : "Atualizar Livro"}
          </button>
        </div>

        {(marketQuery.data?.offersTruncated || marketQuery.data?.bidsTruncated) && (
          <div className="rounded-xl border border-warning-border bg-warning-soft px-4 py-3 text-sm text-warning-text">
            Exibindo os primeiros 200 registros de ofertas/propostas.
          </div>
        )}

        {openOffers.length === 0 ? (
          <div className="rounded-xl border border-dashed border-strong bg-elevated-soft p-6 text-center text-sm text-ink-secondary">
            Nenhuma oferta aberta no momento. Crie uma oferta acima para demonstrar o fluxo DvP.
          </div>
        ) : (
          <div className="space-y-4">
            {openOffers.map((offer) => {
              const linkedBids = (marketQuery.data?.bids ?? []).filter(
                (b) => b.offerId === offer.offerId,
              );
              const sellerActor = friendlyActorName(offer.seller);
              const sellerPersona = personaForAddress(offer.seller);
              const isOfferExpiredByTime =
                nowChainTs > 0n && nowChainTs >= offer.expiresAt;
              const isSellerActor =
                activeActorAddress?.toLowerCase() === offer.seller.toLowerCase();

              return (
                <div
                  key={offer.offerId.toString()}
                  className="vault-card-elevated rounded-2xl p-4.5 sm:p-5 space-y-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <span className="font-mono text-base font-bold text-ink">
                          Oferta #{offer.offerId.toString()}
                        </span>
                        <span className="rounded-full bg-success-soft border border-success-border px-3 py-0.5 text-xs font-bold text-success-text">
                          {isOfferExpiredByTime ? "PRAZO VENCIDO" : "ABERTA"}
                        </span>
                        <span className="font-mono text-sm font-bold text-gold">
                          {formatTokenAmount(offer.baseAmount)}{" "}
                          {tokenSymbolOf(offer.baseToken)}
                        </span>
                        <span className="font-mono text-sm text-ink-secondary">
                          (mín. {formatTokenAmount(offer.minPrice)}{" "}
                          {tokenSymbolOf(offer.quoteToken)})
                        </span>
                      </div>
                      <div className="text-xs sm:text-sm text-ink-secondary flex flex-wrap items-center gap-2">
                        <span>
                          Vendedor:{" "}
                          <strong className="text-ink">
                            {sellerActor.primary}
                          </strong>
                          {advancedData && (
                            <>
                              {" "}
                              <span className="font-mono text-ink-muted">
                                ({sellerActor.short})
                              </span>
                            </>
                          )}
                        </span>
                        <span>·</span>
                        <span>Expira em: {formatTimestampPtBr(offer.expiresAt)}</span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {executionMode === "sandbox" &&
                        sellerPersona &&
                        sellerPersona !== sandboxPersona && (
                          <button
                            type="button"
                            onClick={() => onSelectSandboxPersona(sellerPersona)}
                            className="min-h-[38px] rounded-xl border border-gold-border bg-gold-soft px-3.5 py-2 text-xs sm:text-sm font-semibold text-gold hover:border-active cursor-pointer"
                          >
                            Usar {sellerPersona}
                          </button>
                        )}
                      <button
                        type="button"
                        disabled={
                          !canWrite ||
                          busyKey !== null ||
                          (executionMode === "wallet" && !isSellerActor)
                        }
                        title={
                          executionMode === "wallet" && !isSellerActor
                            ? "Somente a carteira vendedora titular da oferta pode cancelá-la."
                            : undefined
                        }
                        onClick={() =>
                          handleLifecycleAction(
                            "cancelOffer",
                            offer.offerId,
                            sellerPersona,
                          )
                        }
                        className="vault-btn-secondary min-h-[38px] rounded-xl px-3.5 py-2 text-xs sm:text-sm font-semibold disabled:opacity-45 cursor-pointer"
                      >
                        Cancelar Oferta
                      </button>
                      {isOfferExpiredByTime && (
                        <button
                          type="button"
                          disabled={!canWrite || busyKey !== null}
                          onClick={() =>
                            handleLifecycleAction(
                              "expireOffer",
                              offer.offerId,
                              sellerPersona,
                            )
                          }
                          className="vault-btn-warning min-h-[38px] rounded-xl px-3.5 py-2 text-xs sm:text-sm font-semibold disabled:opacity-45 cursor-pointer"
                        >
                          Expirar Oferta
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Propostas Vinculadas */}
                  <div className="space-y-3 pt-3 border-t border-subtle">
                    <div className="text-xs font-semibold uppercase tracking-[0.1em] text-ink-muted">
                      Propostas Vinculadas ({linkedBids.length})
                    </div>
                    {linkedBids.length === 0 ? (
                      <p className="text-sm text-ink-secondary">
                        Nenhuma proposta recebida ainda para esta oferta.
                      </p>
                    ) : (
                      linkedBids.map((bid) => {
                        const buyerActor = friendlyActorName(bid.buyer);
                        const buyerPersona = personaForAddress(bid.buyer);
                        const isBuyerActor =
                          activeActorAddress?.toLowerCase() ===
                          bid.buyer.toLowerCase();
                        const baseSymbol = tokenSymbolOf(offer.baseToken);
                        const quoteSymbol = tokenSymbolOf(offer.quoteToken);
                        const statusMeta =
                          BID_STATUS_LABELS[bid.status] ?? BID_STATUS_LABELS[0];
                        const preflight =
                          marketQuery.data?.preflightByBidId[bid.bidId.toString()];
                        const isBidOpen = bid.status === 0;
                        const isBidExpiredByTime =
                          nowChainTs > 0n && nowChainTs >= bid.expiresAt;
                        const bidKey = bid.bidId.toString();
                        const refUnitPrice =
                          parseTokenAmount(simRefPrice) ?? 1_100_000n;
                        const bidEconomics =
                          isBidOpen && refUnitPrice > 0n
                            ? evaluateProposalEconomics({
                                baseAmount: offer.baseAmount,
                                referencePricePerUnit: refUnitPrice,
                                proposedGrossTotal: bid.grossPrice,
                                remainingSecondsToMaturity:
                                  BigInt(remainingDays) * 86_400n,
                                quoteSymbol: tokenSymbolOf(offer.quoteToken),
                                sellerFeeBps: feeConfig.sellerFeeBps,
                                buyerFeeBps: feeConfig.buyerFeeBps,
                                primaryFeeBps: feeConfig.primaryFeeBps,
                              })
                            : null;
                        const isBelowSellerFloor =
                          bidEconomics?.priceBand === PriceBand.ABAIXO_DO_PISO;
                        const isBelowFloorConfirmed = Boolean(
                          confirmedBelowFloorBids[bidKey],
                        );

                        return (
                          <div
                            key={bidKey}
                            className="rounded-xl border border-subtle bg-surface-solid/90 p-4 sm:p-4.5 text-sm space-y-3.5"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2.5">
                                <span className="font-mono font-bold text-ink">
                                  Proposta #{bidKey}
                                </span>
                                <span
                                  className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${statusMeta.cls}`}
                                >
                                  {statusMeta.label}
                                </span>
                                {bidEconomics && (
                                  <span
                                    className={`rounded-full px-2.5 py-0.5 text-xs font-bold border ${
                                      bidEconomics.priceBand ===
                                      PriceBand.CORREDOR_GANHA_GANHA
                                        ? "bg-success-soft text-success-text border-success-border"
                                        : bidEconomics.priceBand ===
                                            PriceBand.ABAIXO_DO_PISO
                                          ? "bg-danger-soft text-danger-text border-danger-border"
                                          : "bg-warning-soft text-warning-text border-warning-border"
                                    }`}
                                  >
                                    {bidEconomics.priceBand} (
                                    {formatSignedTokenAmount(
                                      bidEconomics.sellerGainVsDirect,
                                    )}{" "}
                                    {tokenSymbolOf(offer.quoteToken)} vs. resgate)
                                  </span>
                                )}
                                <span className="font-mono font-semibold text-ink">
                                  {formatTokenAmount(bid.grossPrice)}{" "}
                                  {tokenSymbolOf(offer.quoteToken)}
                                </span>
                                <span className="font-mono text-xs sm:text-sm text-ink-muted">
                                  (custódia:{" "}
                                  {formatTokenAmount(bid.totalEscrowed)})
                                </span>
                              </div>
                              <div className="text-xs sm:text-sm text-ink-secondary">
                                Comprador:{" "}
                                <strong className="text-ink">
                                  {buyerActor.primary}
                                </strong>
                                {advancedData && (
                                  <>
                                    {" "}
                                    <span className="font-mono text-ink-muted">
                                      ({buyerActor.short})
                                    </span>
                                  </>
                                )}{" "}
                                · expira {formatTimestampPtBr(bid.expiresAt)}
                              </div>
                            </div>

                            {/* Alerta de Proteção ao Vendedor antes de aceitar */}
                            {isBidOpen && bidEconomics && isBelowSellerFloor && (
                              <div className="rounded-xl border border-danger-border bg-danger-soft p-4 text-xs sm:text-sm text-danger-text space-y-2">
                                <div className="font-bold text-ink">
                                  {bidEconomics.alertTitlePtBr}
                                </div>
                                <p className="leading-relaxed text-ink-secondary">
                                  {bidEconomics.alertMessagePtBr} Piso do vendedor (P_min):{" "}
                                  <strong className="font-mono text-ink">
                                    {formatTokenAmount(bidEconomics.sellerFloorPrice)}{" "}
                                    {tokenSymbolOf(offer.quoteToken)}
                                  </strong>{" "}
                                  · Diferença face ao resgate direto:{" "}
                                  <strong className="font-mono text-danger-text">
                                    {formatSignedTokenAmount(
                                      bidEconomics.sellerGainVsDirect,
                                    )}{" "}
                                    {tokenSymbolOf(offer.quoteToken)}
                                  </strong>
                                  .
                                </p>
                                <label className="flex items-start gap-2.5 font-medium text-ink cursor-pointer pt-1">
                                  <input
                                    type="checkbox"
                                    checked={isBelowFloorConfirmed}
                                    onChange={(e) =>
                                      setConfirmedBelowFloorBids((prev) => ({
                                        ...prev,
                                        [bidKey]: e.target.checked,
                                      }))
                                    }
                                    className="mt-1 accent-danger h-4 w-4"
                                  />
                                  <span>
                                    Estou ciente de que esta proposta está abaixo do piso do vendedor e desejo aceitar o DvP mesmo assim.
                                  </span>
                                </label>
                              </div>
                            )}

                            {/* Pré-voo Bilateral Obrigatório antes de aceitar */}
                            {isBidOpen && preflight && (
                              <div
                                className={`rounded-xl border p-3.5 space-y-2 ${
                                  preflight.allAllowed
                                    ? "border-success-border bg-success-soft text-success-text"
                                    : "border-danger-border bg-danger-soft text-danger-text"
                                }`}
                              >
                                <div className="flex flex-wrap items-center justify-between gap-1">
                                  <strong className="text-xs sm:text-sm text-ink">
                                    {preflight.allAllowed
                                      ? `Validação Bilateral DvP: APROVADA (${baseSymbol} V→C e ${quoteSymbol} C→V elegíveis)`
                                      : "Validação Bilateral DvP: BLOQUEADA (Compliance violado entre oferta e aceite!)"}
                                  </strong>
                                </div>

                                {!preflight.allAllowed && (
                                  <div className="space-y-1.5 text-xs sm:text-sm text-ink-secondary">
                                    {!preflight.baseLeg.allowed && (
                                      <p>
                                        <strong className="text-ink">Perna {baseSymbol} (V → C):</strong>{" "}
                                        {preflight.baseLeg.primary.messagePtBr}
                                        {advancedData && (
                                          <>
                                            {" "}
                                            <span className="font-mono text-danger-text">
                                              ({preflight.baseLeg.primary.id})
                                            </span>
                                          </>
                                        )}
                                      </p>
                                    )}
                                    {!preflight.quoteLeg.allowed && (
                                      <p>
                                        <strong className="text-ink">Perna {quoteSymbol} (C → V):</strong>{" "}
                                        {preflight.quoteLeg.primary.messagePtBr}
                                        {advancedData && (
                                          <>
                                            {" "}
                                            <span className="font-mono text-danger-text">
                                              ({preflight.quoteLeg.primary.id})
                                            </span>
                                          </>
                                        )}
                                      </p>
                                    )}
                                  </div>
                                )}
                              </div>
                            )}

                            {/* Botões Contextuais da Proposta */}
                            <div className="flex flex-wrap items-center gap-2.5">
                              {isBidOpen && preflight?.allAllowed && !isBidExpiredByTime && (
                                <button
                                  type="button"
                                  disabled={
                                    !canWrite ||
                                    busyKey !== null ||
                                    (executionMode === "wallet" && !isSellerActor) ||
                                    (isBelowSellerFloor && !isBelowFloorConfirmed)
                                  }
                                  onClick={() =>
                                    handleAcceptBid(offer, bid, false)
                                  }
                                  title={
                                    executionMode === "wallet" && !isSellerActor
                                      ? "Somente a carteira vendedora titular da oferta pode aceitar esta proposta."
                                      : isBelowSellerFloor && !isBelowFloorConfirmed
                                        ? "Marque a confirmação do Alerta de Proteção ao Vendedor acima para liberar o aceite."
                                        : undefined
                                  }
                                  className="vault-btn-success min-h-[42px] rounded-xl px-4 py-2 text-sm font-semibold disabled:opacity-45 cursor-pointer"
                                >
                                  {busyKey === `accept-${bidKey}-norm`
                                    ? "Liquidando DvP…"
                                    : "Aceitar Proposta (DvP)"}
                                </button>
                              )}

                              {isBidOpen && preflight && !preflight.allAllowed && (
                                <button
                                  type="button"
                                  disabled={
                                    !canWrite ||
                                    busyKey !== null ||
                                    (executionMode === "wallet" && !isSellerActor)
                                  }
                                  onClick={() =>
                                    handleAcceptBid(offer, bid, true)
                                  }
                                  className="vault-btn-danger min-h-[42px] rounded-xl px-4 py-2 text-sm font-semibold disabled:opacity-45 cursor-pointer"
                                  title={
                                    executionMode === "wallet" && !isSellerActor
                                      ? "Somente a carteira vendedora titular da oferta pode executar o aceite."
                                      : advancedData
                                        ? "Envia acceptBid() com gas 350.000 para provar o revert atômico on-chain!"
                                        : "Envia o aceite diretamente ao contrato para provar o bloqueio atômico na rede."
                                  }
                                >
                                  {busyKey === `accept-${bid.bidId.toString()}-force`
                                    ? "Testando bloqueio atômico…"
                                    : "Teste de Aceite Direto (Provar Bloqueio Atômico)"}
                                </button>
                              )}

                              {isBidOpen && (
                                <>
                                  <button
                                    type="button"
                                    disabled={
                                      !canWrite ||
                                      busyKey !== null ||
                                      (executionMode === "wallet" && !isSellerActor)
                                    }
                                    title={
                                      executionMode === "wallet" && !isSellerActor
                                        ? "Somente a carteira vendedora titular da oferta pode rejeitar esta proposta."
                                        : undefined
                                    }
                                    onClick={() =>
                                      handleLifecycleAction(
                                        "rejectBid",
                                        bid.bidId,
                                        sellerPersona,
                                      )
                                    }
                                    className="min-h-[40px] rounded-xl border border-danger-border bg-danger-soft px-3.5 py-2 text-xs sm:text-sm font-semibold text-danger-text hover:opacity-85 disabled:opacity-45 cursor-pointer"
                                  >
                                    Rejeitar Proposta
                                  </button>
                                  <button
                                    type="button"
                                    disabled={
                                      !canWrite ||
                                      busyKey !== null ||
                                      (executionMode === "wallet" && !isBuyerActor)
                                    }
                                    title={
                                      executionMode === "wallet" && !isBuyerActor
                                        ? "Somente a carteira compradora autora da proposta pode cancelá-la."
                                        : undefined
                                    }
                                    onClick={() =>
                                      handleLifecycleAction(
                                        "cancelBid",
                                        bid.bidId,
                                        buyerPersona,
                                      )
                                    }
                                    className="vault-btn-secondary min-h-[40px] rounded-xl px-3.5 py-2 text-xs sm:text-sm font-semibold disabled:opacity-45 cursor-pointer"
                                  >
                                    Cancelar Proposta
                                  </button>
                                </>
                              )}

                              {(isBidExpiredByTime || bid.status === 3 || bid.status === 4) && (
                                <button
                                  type="button"
                                  disabled={!canWrite || busyKey !== null}
                                  onClick={() =>
                                    handleLifecycleAction(
                                      "refundBid",
                                      bid.bidId,
                                      buyerPersona,
                                    )
                                  }
                                  className="min-h-[40px] rounded-xl border border-warning-border bg-warning-soft px-3.5 py-2 text-xs sm:text-sm font-semibold text-warning-text hover:opacity-85 disabled:opacity-45 cursor-pointer"
                                >
                                  {advancedData
                                    ? "Reembolsar Proposta (refundBid)"
                                    : "Reembolsar Proposta"}
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* ===================================================================== */}
      {/* 4. HISTÓRICO DE OFERTAS ENCERRADAS (SETTLED / CANCELLED / EXPIRED)    */}
      {/* ===================================================================== */}
      <section className="vault-card rounded-2xl p-5 sm:p-6 space-y-4">
        <h2 className="font-serif text-xl sm:text-2xl font-semibold tracking-tight text-ink">
          Histórico de Ofertas ({closedOffers.length})
        </h2>
        {closedOffers.length === 0 ? (
          <p className="text-sm text-ink-secondary">
            Nenhuma oferta encerrada registrada ainda nesta rede.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-subtle text-xs font-semibold uppercase tracking-[0.08em] text-ink-muted">
                  <th className="py-3 pr-3">Oferta</th>
                  <th className="py-3 pr-3">Status</th>
                  <th className="py-3 pr-3">Vendedor</th>
                  <th className="py-3 pr-3">Lote</th>
                  <th className="py-3 pr-3">Mínimo</th>
                  <th className="py-3">Propostas / Reembolso</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-subtle">
                {closedOffers.map((offer) => {
                  const statusMeta =
                    OFFER_STATUS_LABELS[offer.status] ?? OFFER_STATUS_LABELS[2];
                  const sellerActor = friendlyActorName(offer.seller);
                  const openOrRefundableBids = (
                    marketQuery.data?.bids ?? []
                  ).filter(
                    (b) => b.offerId === offer.offerId && b.status === 0,
                  );

                  return (
                    <tr key={offer.offerId.toString()} className="hover:bg-elevated-soft/50 transition-colors">
                      <td className="py-3.5 pr-3 font-mono font-semibold text-ink">
                        #{offer.offerId.toString()}
                      </td>
                      <td className="py-3.5 pr-3">
                        <span
                          className={`rounded-full px-3 py-0.5 text-xs font-bold ${statusMeta.cls}`}
                        >
                          {statusMeta.label}
                        </span>
                      </td>
                      <td className="py-3.5 pr-3 font-medium text-ink">
                        {sellerActor.primary}
                      </td>
                      <td className="py-3.5 pr-3 font-mono text-ink">
                        {formatTokenAmount(offer.baseAmount)}{" "}
                        {tokenSymbolOf(offer.baseToken)}
                      </td>
                      <td className="py-3.5 pr-3 font-mono text-ink-secondary">
                        {formatTokenAmount(offer.minPrice)}{" "}
                        {tokenSymbolOf(offer.quoteToken)}
                      </td>
                      <td className="py-3.5">
                        {openOrRefundableBids.length > 0 ? (
                          <div className="flex flex-wrap gap-2">
                            {openOrRefundableBids.map((b) => (
                              <button
                                key={b.bidId.toString()}
                                type="button"
                                disabled={!canWrite || busyKey !== null}
                                onClick={() =>
                                  handleLifecycleAction(
                                    "refundBid",
                                    b.bidId,
                                    personaForAddress(b.buyer),
                                  )
                                }
                                className="min-h-[34px] rounded-lg border border-warning-border bg-warning-soft px-3 py-1 text-xs font-semibold text-warning-text hover:opacity-85 cursor-pointer"
                              >
                                Reembolsar Proposta #{b.bidId.toString()}
                              </button>
                            ))}
                          </div>
                        ) : (
                          <span className="text-ink-muted">Encerrada</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
