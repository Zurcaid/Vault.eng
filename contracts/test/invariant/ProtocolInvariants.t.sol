// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {console2} from "forge-std/console2.sol";

import {IdentityRegistry} from "../../src/IdentityRegistry.sol";
import {ComplianceEngine} from "../../src/ComplianceEngine.sol";
import {RegulatedToken} from "../../src/RegulatedToken.sol";
import {SecondaryMarket} from "../../src/SecondaryMarket.sol";
import {IComplianceEngine} from "../../src/interfaces/IComplianceEngine.sol";
import {ISecondaryMarket} from "../../src/interfaces/ISecondaryMarket.sol";
import {TestWallets} from "../../script/TestWallets.sol";
import {ProtocolHandler} from "./ProtocolHandler.sol";

/// @title ProtocolInvariantsTest
/// @notice Suíte stateful de invariantes do protocolo completo (Fase 5 — 128 runs × 50 depth = 6.400 chamadas/invariante):
///         - INV-01: Conservação absoluta de oferta circulante (`EURt` e `USDt`);
///         - INV-02: Solvência exata de escrow no `SecondaryMarket` (baseToken e quoteToken);
///         - INV-03: Inviolabilidade do limite de concentração incluindo saldo em escrow (mitigação AUD-01);
///         - INV-04: Bloqueio absoluto de aquisição por inelegíveis, respeito estrito à carência e à pausa global;
///         - INV-05: Unicidade terminal de ofertas e propostas, irrevogabilidade de estados terminais e conservação DvP;
///         - INV-06: Paridade perpétua entre `simulateTransfer`, `canTransfer` e `validateTransfer`;
///         - INV-07: Zero fundos presos sob condições adversas combinadas (`test_ZeroTrappedFundsUnderAdverseConditions`).
contract ProtocolInvariantsTest is Test {
    uint64 internal constant T0 = 1_700_000_000;
    uint256 internal constant SCALE = TestWallets.TOKEN_SCALE;

    address internal admin = makeAddr("admin");
    address internal compliance = makeAddr("compliance");
    address internal issuer = makeAddr("issuer");
    address internal governance = makeAddr("governance");
    address internal feeCollector = makeAddr("feeCollector");

    IdentityRegistry internal registry;
    ComplianceEngine internal engine;
    RegulatedToken internal eurt;
    RegulatedToken internal usdt;
    SecondaryMarket internal market;
    ProtocolHandler internal handler;

    address[8] internal actors;

    function setUp() public {
        // Inicia 10 dias antes de T0 para provisionar carteira expirada sem backdoor
        vm.warp(T0 - 10 days);

        uint16[] memory initialJurisdictions = new uint16[](5);
        initialJurisdictions[0] = TestWallets.JURISDICTION_BR;
        initialJurisdictions[1] = TestWallets.JURISDICTION_PT;
        initialJurisdictions[2] = TestWallets.JURISDICTION_DE;
        initialJurisdictions[3] = TestWallets.JURISDICTION_US;
        initialJurisdictions[4] = TestWallets.JURISDICTION_GB;

        registry = new IdentityRegistry(1 days, admin, compliance, initialJurisdictions);
        engine = new ComplianceEngine(1 days, admin, governance, address(registry), 2000); // 20,00%

        eurt = new RegulatedToken(
            "Euro Tokenizado Ficticio",
            "EURt",
            1 days,
            admin,
            issuer,
            governance,
            governance,
            address(engine)
        );
        usdt = new RegulatedToken(
            "Dolar Tokenizado Ficticio",
            "USDt",
            1 days,
            admin,
            issuer,
            governance,
            governance,
            address(engine)
        );

        market = new SecondaryMarket(1 days, admin, governance, feeCollector, 50, 50, 50);

        vm.startPrank(governance);
        engine.setSystemExempt(address(market), true, "SECONDARY_MARKET_SYSTEM_EXEMPT");
        engine.setSystemExempt(feeCollector, true, "PROTOCOL_FEE_COLLECTOR");
        engine.setEscrowContract(address(market), true, "SECONDARY_MARKET_ESCROW");
        market.setPairAllowed(address(eurt), address(usdt), true);
        vm.stopPrank();

        // Pool fixo de 8 atores cobrindo todos os perfis de risco:
        // [0..2]: Aprovados ativos (BR, PT, DE)
        // [3]: Não cadastrado (NONE)
        // [4]: Revogado (REVOKED)
        // [5]: KYC expirado (T0 - 3 dias)
        // [6]: Em carência ativa (T0 + 10 dias)
        // [7]: Jurisdição restrita (999)
        actors[0] = TestWallets.W1;
        actors[1] = TestWallets.W2;
        actors[2] = TestWallets.W8;
        actors[3] = TestWallets.W3;
        actors[4] = TestWallets.W4;
        actors[5] = TestWallets.W5;
        actors[6] = TestWallets.W6;
        actors[7] = TestWallets.W7;

        vm.startPrank(compliance);
        registry.setJurisdictionAllowed(TestWallets.JURISDICTION_RESTRICTED, true);

        registry.setIdentity(actors[0], TestWallets.JURISDICTION_BR, 0, T0 + 365 days);
        registry.setIdentity(actors[1], TestWallets.JURISDICTION_PT, 0, T0 + 365 days);
        registry.setIdentity(actors[2], TestWallets.JURISDICTION_DE, 0, T0 + 365 days);
        // actors[3] permanece NONE
        registry.setIdentity(actors[4], TestWallets.JURISDICTION_BR, 0, T0 + 180 days);
        registry.setIdentity(actors[5], TestWallets.JURISDICTION_DE, 0, T0 - 3 days);
        registry.setIdentity(actors[6], TestWallets.JURISDICTION_BR, T0 + 10 days, T0 + 365 days);
        registry.setIdentity(actors[7], TestWallets.JURISDICTION_RESTRICTED, 0, T0 + 365 days);
        vm.stopPrank();

        // Emissão inicial equilibrada entre 7 atores (~14,28% por ator < teto de 20%):
        // totalSupply EURt = 7.000 EURt (teto 20% = 1.400 EURt -> folga inicial de 400 EURt/ator)
        // totalSupply USDt = 14.000 USDt (teto 20% = 2.800 USDt -> folga inicial de 800 USDt/ator)
        uint256 initialEurtMinted = 0;
        uint256 initialUsdtMinted = 0;
        vm.startPrank(issuer);
        for (uint256 i = 0; i < 8; ++i) {
            if (i == 3) continue; // actors[3] permanece NONE com saldo zero
            eurt.mint(actors[i], 1_000 * SCALE);
            usdt.mint(actors[i], 2_000 * SCALE);
            initialEurtMinted += 1_000 * SCALE;
            initialUsdtMinted += 2_000 * SCALE;
        }
        vm.stopPrank();

        // Ativa condições adversas iniciais para [4], [5] e [7] em T0
        vm.startPrank(compliance);
        registry.revokeIdentity(actors[4], "INITIAL_SYNTHETIC_REVOCATION");
        registry.setJurisdictionAllowed(TestWallets.JURISDICTION_RESTRICTED, false);
        vm.stopPrank();

        vm.warp(T0);

        handler = new ProtocolHandler(
            registry,
            engine,
            eurt,
            usdt,
            market,
            compliance,
            issuer,
            governance,
            feeCollector,
            actors,
            initialEurtMinted,
            initialUsdtMinted
        );

        // Direciona o fuzzer exclusivamente para as 18 ações do ProtocolHandler
        bytes4[] memory selectors = new bytes4[](18);
        selectors[0] = ProtocolHandler.actTransfer.selector;
        selectors[1] = ProtocolHandler.actTransferFrom.selector;
        selectors[2] = ProtocolHandler.actMint.selector;
        selectors[3] = ProtocolHandler.actBurn.selector;
        selectors[4] = ProtocolHandler.actCreateOffer.selector;
        selectors[5] = ProtocolHandler.actCancelOffer.selector;
        selectors[6] = ProtocolHandler.actExpireOffer.selector;
        selectors[7] = ProtocolHandler.actSubmitBid.selector;
        selectors[8] = ProtocolHandler.actCancelBid.selector;
        selectors[9] = ProtocolHandler.actRejectBid.selector;
        selectors[10] = ProtocolHandler.actRefundBid.selector;
        selectors[11] = ProtocolHandler.actAcceptBid.selector;
        selectors[12] = ProtocolHandler.actRevokeActor.selector;
        selectors[13] = ProtocolHandler.actApproveOrRenewActor.selector;
        selectors[14] = ProtocolHandler.actWarpTime.selector;
        selectors[15] = ProtocolHandler.actTogglePause.selector;
        selectors[16] = ProtocolHandler.actUpdateFees.selector;
        selectors[17] = ProtocolHandler.actTogglePairAllowed.selector;

        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
        targetContract(address(handler));
    }

    // -------------------------------------------------------------------------
    // INV-01: Conservação absoluta de oferta circulante (EURt e USDt)
    // -------------------------------------------------------------------------

    function invariant_INV01_SupplyConservation() public view {
        uint256 sumEurtActors = 0;
        uint256 sumUsdtActors = 0;
        for (uint256 i = 0; i < 8; ++i) {
            address actor = handler.getActor(i);
            sumEurtActors += eurt.balanceOf(actor);
            sumUsdtActors += usdt.balanceOf(actor);
        }

        uint256 expectedEurtSupply = handler.ghostEurtMinted() - handler.ghostEurtBurned();
        uint256 expectedUsdtSupply = handler.ghostUsdtMinted() - handler.ghostUsdtBurned();

        assertEq(eurt.totalSupply(), expectedEurtSupply, "EURt totalSupply != minted - burned");
        assertEq(
            eurt.totalSupply(),
            sumEurtActors + eurt.balanceOf(address(market)) + eurt.balanceOf(feeCollector),
            "EURt balance conservation broken"
        );

        assertEq(usdt.totalSupply(), expectedUsdtSupply, "USDt totalSupply != minted - burned");
        assertEq(
            usdt.totalSupply(),
            sumUsdtActors + usdt.balanceOf(address(market)) + usdt.balanceOf(feeCollector),
            "USDt balance conservation broken"
        );
    }

    // -------------------------------------------------------------------------
    // INV-02: Solvência exata de escrow no SecondaryMarket
    // -------------------------------------------------------------------------

    function invariant_INV02_ExactEscrowSolvency() public view {
        uint256 sumOpenOffersBase = 0;
        uint256 offerCount = handler.ghostOfferCount();
        for (uint256 i = 0; i < offerCount; ++i) {
            uint256 offerId = handler.ghostOfferIds(i);
            ISecondaryMarket.Offer memory offer = market.getOffer(offerId);
            if (offer.status == ISecondaryMarket.OfferStatus.OPEN) {
                sumOpenOffersBase += offer.baseAmount;
            }
        }

        uint256 sumActorEurtEscrow = 0;
        uint256 sumActorUsdtEscrow = 0;
        for (uint256 i = 0; i < 8; ++i) {
            address actor = handler.getActor(i);
            sumActorEurtEscrow += market.escrowedBalanceOf(address(eurt), actor);
            sumActorUsdtEscrow += market.escrowedBalanceOf(address(usdt), actor);
        }

        assertEq(eurt.balanceOf(address(market)), sumOpenOffersBase, "EURt market balance != sum(OPEN offers)");
        assertEq(
            eurt.balanceOf(address(market)),
            sumActorEurtEscrow,
            "EURt market balance != sum(escrowedBalanceOf)"
        );

        uint256 sumPendingBidsEscrow = 0;
        uint256 bidCount = handler.ghostBidCount();
        for (uint256 i = 0; i < bidCount; ++i) {
            uint256 bidId = handler.ghostBidIds(i);
            uint256 expectedEscrow = handler.ghostBidExpectedEscrow(bidId);
            ISecondaryMarket.Bid memory bid = market.getBid(bidId);

            if (bid.status == ISecondaryMarket.BidStatus.OPEN) {
                assertEq(expectedEscrow, bid.totalEscrowed, "OPEN bid must match totalEscrowed");
            } else if (
                bid.status == ISecondaryMarket.BidStatus.ACCEPTED ||
                bid.status == ISecondaryMarket.BidStatus.CANCELLED
            ) {
                assertEq(expectedEscrow, 0, "ACCEPTED/CANCELLED bid must have zero expected escrow");
            }
            sumPendingBidsEscrow += expectedEscrow;
        }

        assertEq(
            usdt.balanceOf(address(market)),
            sumPendingBidsEscrow,
            "USDt market balance != sum(pending bids escrow)"
        );
        assertEq(
            usdt.balanceOf(address(market)),
            sumActorUsdtEscrow,
            "USDt market balance != sum(escrowedBalanceOf)"
        );
    }

    // -------------------------------------------------------------------------
    // INV-03: Limite de concentração inviolável (incluindo escrow / AUD-01)
    // -------------------------------------------------------------------------

    function invariant_INV03_ConcentrationLimitInviolableIncludingEscrow() public view {
        assertFalse(
            handler.ghostViolationConcentrationAcquired(),
            "Concentration limit violated on transfer/transferFrom/acceptBid (including escrow)"
        );
    }

    // -------------------------------------------------------------------------
    // INV-04: Bloqueio de inelegíveis, carência e pausa global
    // -------------------------------------------------------------------------

    function invariant_INV04_NoIneligibleAcquisitionAndLockupAndPauseRespected() public view {
        assertFalse(handler.ghostViolationWhilePaused(), "Balance movement occurred while token was paused");
        assertFalse(
            handler.ghostViolationIneligibleAcquisition(),
            "Ineligible wallet increased effective balance"
        );
        assertFalse(
            handler.ghostViolationIneligibleSender(),
            "Ineligible sender moved/burned/deposited tokens"
        );
        assertFalse(
            handler.ghostViolationDuringLockup(),
            "Wallet under active lockup sent/burned/deposited/settled tokens"
        );
    }

    // -------------------------------------------------------------------------
    // INV-05: Unicidade terminal de ofertas/propostas e conservação DvP
    // -------------------------------------------------------------------------

    function invariant_INV05_OfferAndBidTerminalUniquenessAndDvPConservation() public view {
        uint256 offerCount = handler.ghostOfferCount();
        for (uint256 i = 0; i < offerCount; ++i) {
            uint256 offerId = handler.ghostOfferIds(i);
            assertLe(
                handler.ghostOfferSettledCount(offerId),
                1,
                "Offer settled more than once"
            );
        }

        uint256 bidCount = handler.ghostBidCount();
        for (uint256 i = 0; i < bidCount; ++i) {
            uint256 bidId = handler.ghostBidIds(i);
            assertLe(
                handler.ghostBidOutflowCount(bidId),
                1,
                "Bid paid out or refunded more than once"
            );
        }

        assertFalse(handler.ghostViolationStateReopened(), "Terminal offer or bid state reopened or mutated");
        assertFalse(handler.ghostViolationDvPConservation(), "DvP settlement violated exact balance conservation");
    }

    // -------------------------------------------------------------------------
    // INV-06: Paridade perpétua simulateTransfer <-> canTransfer <-> validateTransfer
    // -------------------------------------------------------------------------

    function invariant_INV06_ComplianceEngineParityAlwaysHolds() public view {
        uint256[4] memory amounts = [uint256(0), uint256(1), 100 * SCALE, type(uint256).max];

        for (uint256 i = 0; i < 8; ++i) {
            address a = handler.getActor(i);
            address b = handler.getActor((i + 1) % 8);
            address c = handler.getActor((i + 3) % 8);
            uint256 amt = amounts[i % 4];

            _assertParity(address(eurt), a, b, amt);
            _assertParity(address(usdt), b, c, amt);
        }

        // Amostra também mint (from == 0), burn (to == 0), self-transfer e escrow/systemExempt
        _assertParity(address(eurt), address(0), handler.getActor(0), 100 * SCALE);
        _assertParity(address(eurt), address(0), handler.getActor(3), type(uint256).max);
        _assertParity(address(usdt), handler.getActor(6), address(0), 50 * SCALE);
        _assertParity(address(eurt), handler.getActor(0), handler.getActor(0), 10 * SCALE);
        _assertParity(address(eurt), address(market), handler.getActor(4), 10 * SCALE);
        _assertParity(address(usdt), handler.getActor(1), address(market), 10 * SCALE);
    }

    // -------------------------------------------------------------------------
    // Telemetria da Execução Stateful (garante visibilidade de chamadas efetivas)
    // -------------------------------------------------------------------------

    function invariant_CallSummary() public view {
        console2.log("--- Invariant Run Call Summary ---");
        console2.log("transfer:           ", handler.ghostCallsTransfer());
        console2.log("transferFrom:       ", handler.ghostCallsTransferFrom());
        console2.log("mint:               ", handler.ghostCallsMint());
        console2.log("burn:               ", handler.ghostCallsBurn());
        console2.log("createOffer:        ", handler.ghostCallsCreateOffer());
        console2.log("submitBid:          ", handler.ghostCallsSubmitBid());
        console2.log("acceptBid:          ", handler.ghostCallsAcceptBid());
        console2.log("cancelOrExpireOffer:", handler.ghostCallsCancelOrExpireOffer());
        console2.log("rejectBid:          ", handler.ghostCallsRejectBid());
        console2.log("cancelOrRefundBid:  ", handler.ghostCallsCancelOrRefundBid());
        console2.log("complianceChange:   ", handler.ghostCallsComplianceChange());
        console2.log("warp:               ", handler.ghostCallsWarp());
        console2.log("togglePause:        ", handler.ghostCallsTogglePause());
        console2.log("updateFees:         ", handler.ghostCallsUpdateFees());
        console2.log("togglePair:         ", handler.ghostCallsTogglePair());
    }

    // -------------------------------------------------------------------------
    // INV-07 (Teste Dedicado): Zero fundos presos sob condições adversas extremas
    // -------------------------------------------------------------------------

    function test_ZeroTrappedFundsUnderAdverseConditions() public {
        // 1. Cria ofertas e propostas ativas antes das condições adversas
        // Offer 1 (actors[0]): terá bid 1 (actors[1], rejeitado) e bid 2 (actors[2], ativo)
        handler.actCreateOffer(0, 100 * SCALE, 80 * SCALE, uint64(5 days));
        // Offer 2 (actors[1]): ficará expirada após warp, com bid 3 (actors[0])
        handler.actCreateOffer(1, 50 * SCALE, 40 * SCALE, uint64(2 days));
        // Offer 3 (actors[2]): permanecerá aberta sem expirar, com bid 4 (actors[1], que expirará)
        handler.actCreateOffer(2, 60 * SCALE, 50 * SCALE, uint64(10 days));

        assertEq(handler.ghostOfferCount(), 3, "expected 3 offers created");

        // Submete 4 propostas cobrindo diferentes combinações de atores e prazos
        vm.startPrank(actors[1]);
        usdt.approve(address(market), 500 * SCALE);
        uint256 bid1 = market.submitBid(1, 100 * SCALE, uint64(block.timestamp + 6 days));
        uint256 bid4 = market.submitBid(3, 60 * SCALE, uint64(block.timestamp + 1 days));
        vm.stopPrank();

        vm.startPrank(actors[2]);
        usdt.approve(address(market), 500 * SCALE);
        uint256 bid2 = market.submitBid(1, 105 * SCALE, uint64(block.timestamp + 6 days));
        vm.stopPrank();

        vm.startPrank(actors[0]);
        usdt.approve(address(market), 500 * SCALE);
        uint256 bid3 = market.submitBid(2, 55 * SCALE, uint64(block.timestamp + 6 days));
        vm.stopPrank();

        // Rejeita explicitamente bid1 (fica REJECTED aguardando refundBid)
        vm.prank(actors[0]);
        market.rejectBid(bid1);

        assertGt(eurt.balanceOf(address(market)), 0, "market must hold EURt in escrow");
        assertGt(usdt.balanceOf(address(market)), 0, "market must hold USDt in escrow");

        // 2. Aplica TODAS as condições adversas simultaneamente:
        //    - Revoga vendedor actors[0] e comprador actors[2]
        //    - Define carência ativa e jurisdição bloqueada em actors[1]
        //    - Desabilita o par EURt/USDt no SecondaryMarket
        //    - Avança 3 dias (expira Offer 2 e bid4, e também expira KYC de actors[1] se ajustado)
        vm.startPrank(compliance);
        registry.setIdentity(
            actors[1],
            TestWallets.JURISDICTION_PT,
            uint64(block.timestamp + 30 days),
            uint64(block.timestamp + 2 days)
        );
        registry.revokeIdentity(actors[0], "ADVERSE_SELLER_REVOKED");
        registry.revokeIdentity(actors[2], "ADVERSE_BUYER_REVOKED");
        registry.setJurisdictionAllowed(TestWallets.JURISDICTION_PT, false);
        vm.stopPrank();

        vm.prank(governance);
        market.setPairAllowed(address(eurt), address(usdt), false);

        vm.warp(block.timestamp + 3 days);

        // Confirma que liquidação está bloqueada sob condições adversas
        vm.prank(actors[0]);
        vm.expectRevert(
            abi.encodeWithSelector(
                ISecondaryMarket.UnsupportedTokenPair.selector,
                address(eurt),
                address(usdt)
            )
        );
        market.acceptBid(1, bid2);

        // 3. Drena todas as ofertas (cancelOffer / expireOffer) e todas as propostas (refundBid)
        //    mesmo com vendedores/compradores revogados, KYC expirado, carência ativa, jurisdição bloqueada e par desabilitado
        handler.drainAllEscrowForExitCheck();

        // Drena também os 4 bids criados diretamente via market neste teste
        market.refundBid(bid1);
        market.refundBid(bid2);
        market.refundBid(bid3);
        market.refundBid(bid4);

        // 4. Comprova ZERO fundos presos e conservação exata de saldos
        assertEq(eurt.balanceOf(address(market)), 0, "EURt trapped in SecondaryMarket");
        assertEq(usdt.balanceOf(address(market)), 0, "USDt trapped in SecondaryMarket");

        for (uint256 i = 0; i < 8; ++i) {
            assertEq(market.escrowedBalanceOf(address(eurt), actors[i]), 0, "residual EURt escrow");
            assertEq(market.escrowedBalanceOf(address(usdt), actors[i]), 0, "residual USDt escrow");
        }

        invariant_INV01_SupplyConservation();
    }

    // -------------------------------------------------------------------------
    // Teste de Diagnóstico / Telemetria do Handler (comprova cobertura real)
    // -------------------------------------------------------------------------

    function test_HandlerCampaignTelemetryExercisesAllCriticalFlows() public {
        // Executa uma campanha determinística multi-passo passando pelas 18 ações do handler
        // para comprovar no output `-vvv` que todos os fluxos críticos executam com sucesso.
        for (uint256 step = 0; step < 60; ++step) {
            handler.actTransfer(uint8(step), uint8(step % 3), uint8((step + 1) % 3), (step + 1) * 5 * SCALE);
            handler.actTransferFrom(
                uint8(step + 1),
                uint8(step % 3),
                uint8((step + 2) % 3),
                uint8((step + 1) % 3),
                (step + 1) * 3 * SCALE
            );
            handler.actCreateOffer(uint8(step % 3), 25 * SCALE, 20 * SCALE, uint64(3 days));
            handler.actSubmitBid(step, uint8((step + 1) % 3), 25 * SCALE, uint64(2 days));
            if (step % 3 == 0) {
                handler.actAcceptBid(step, step);
            } else if (step % 3 == 1) {
                handler.actRejectBid(step);
                handler.actRefundBid(step);
            } else {
                handler.actCancelBid(step);
                handler.actCancelOffer(step);
            }
            if (step % 5 == 0) {
                handler.actMint(uint8(step), uint8(step % 3), 50 * SCALE);
                handler.actBurn(uint8(step), uint8(step % 3), 20 * SCALE);
                handler.actWarpTime(uint64(1 days));
                handler.actUpdateFees(uint16((step * 10) % 500), 50, 50);
            }
            if (step % 10 == 0) {
                handler.actRevokeActor(4);
                handler.actApproveOrRenewActor(5, 2, 0, uint64(30 days));
                handler.actTogglePause(uint8(step));
                handler.actTogglePause(uint8(step));
                handler.actTogglePairAllowed();
                handler.actTogglePairAllowed();
            }
        }

        console2.log("--- Handler Campaign Telemetry ---");
        console2.log("transfer ok:           ", handler.ghostCallsTransfer());
        console2.log("transferFrom ok:       ", handler.ghostCallsTransferFrom());
        console2.log("mint ok:               ", handler.ghostCallsMint());
        console2.log("burn ok:               ", handler.ghostCallsBurn());
        console2.log("createOffer ok:        ", handler.ghostCallsCreateOffer());
        console2.log("submitBid ok:          ", handler.ghostCallsSubmitBid());
        console2.log("acceptBid ok:          ", handler.ghostCallsAcceptBid());
        console2.log("cancelOrExpireOffer ok:", handler.ghostCallsCancelOrExpireOffer());
        console2.log("rejectBid ok:          ", handler.ghostCallsRejectBid());
        console2.log("cancelOrRefundBid ok:  ", handler.ghostCallsCancelOrRefundBid());
        console2.log("complianceChange ok:   ", handler.ghostCallsComplianceChange());
        console2.log("warp ok:               ", handler.ghostCallsWarp());

        assertGt(handler.ghostCallsTransfer(), 0, "expected successful transfers");
        assertGt(handler.ghostCallsTransferFrom(), 0, "expected successful transferFroms");
        assertGt(handler.ghostCallsMint(), 0, "expected successful mints");
        assertGt(handler.ghostCallsBurn(), 0, "expected successful burns");
        assertGt(handler.ghostCallsCreateOffer(), 0, "expected successful createOffers");
        assertGt(handler.ghostCallsSubmitBid(), 0, "expected successful submitBids");
        assertGt(handler.ghostCallsAcceptBid(), 0, "expected successful acceptBids");
        assertGt(handler.ghostCallsCancelOrExpireOffer(), 0, "expected successful cancel/expire offers");
        assertGt(handler.ghostCallsRejectBid(), 0, "expected successful rejectBids");
        assertGt(handler.ghostCallsCancelOrRefundBid(), 0, "expected successful cancel/refund bids");
        assertGt(handler.ghostCallsComplianceChange(), 0, "expected successful compliance changes");
        assertGt(handler.ghostCallsWarp(), 0, "expected successful time warps");
        assertGt(handler.ghostCallsTogglePause(), 0, "expected successful pause toggles");
        assertGt(handler.ghostCallsUpdateFees(), 0, "expected successful fee updates");
        assertGt(handler.ghostCallsTogglePair(), 0, "expected successful pair toggles");

        // Revalida todas as invariantes após a campanha
        invariant_INV01_SupplyConservation();
        invariant_INV02_ExactEscrowSolvency();
        invariant_INV03_ConcentrationLimitInviolableIncludingEscrow();
        invariant_INV04_NoIneligibleAcquisitionAndLockupAndPauseRespected();
        invariant_INV05_OfferAndBidTerminalUniquenessAndDvPConservation();
        invariant_INV06_ComplianceEngineParityAlwaysHolds();
    }

    // -------------------------------------------------------------------------
    // Internal Parity Helpers
    // -------------------------------------------------------------------------

    function _assertParity(address token, address from, address to, uint256 amount) internal view {
        IComplianceEngine.ComplianceDiagnosis memory d = engine.simulateTransfer(token, from, to, amount);
        (bool canAllowed, uint8 canPrimaryCode, uint16 canFailureMask) = engine.canTransfer(token, from, to, amount);

        assertEq(canAllowed, d.allowed, "canTransfer.allowed mismatch");
        assertEq(canPrimaryCode, d.primaryCode, "canTransfer.primaryCode mismatch");
        assertEq(canFailureMask, d.failureMask, "canTransfer.failureMask mismatch");
        assertEq(d.allowed, d.failureMask == 0, "allowed != (failureMask == 0)");
        assertEq(d.allowed, d.primaryCode == 0, "allowed != (primaryCode == 0)");

        (bool ok, bytes memory ret) = address(engine).staticcall(
            abi.encodeCall(IComplianceEngine.validateTransfer, (token, from, to, amount))
        );

        if (d.allowed) {
            assertTrue(ok, "validateTransfer reverted when allowed");
        } else {
            assertEq(d.primaryCode, _lsbPlusOne(d.failureMask), "primaryCode != lsb(failureMask) + 1");
            assertFalse(ok, "validateTransfer succeeded when blocked");
            assertGe(ret.length, 4, "missing selector in validateTransfer revert");
            bytes4 actualSelector;
            assembly {
                actualSelector := mload(add(ret, 32))
            }
            assertEq(actualSelector, _expectedSelector(d.primaryCode), "wrong Custom Error selector");
        }
    }

    function _lsbPlusOne(uint16 mask) internal pure returns (uint8) {
        for (uint8 bit = 0; bit < 16; ++bit) {
            if ((mask & uint16(1 << bit)) != 0) {
                return bit + 1;
            }
        }
        return 0;
    }

    function _expectedSelector(uint8 code) internal pure returns (bytes4) {
        if (code == 1) return IComplianceEngine.TokenPaused.selector;
        if (code == 2) return IComplianceEngine.ZeroTransferAmount.selector;
        if (code == 3) return IComplianceEngine.SenderNotRegistered.selector;
        if (code == 4) return IComplianceEngine.SenderRevoked.selector;
        if (code == 5) return IComplianceEngine.SenderKycExpired.selector;
        if (code == 6) return IComplianceEngine.RecipientNotRegistered.selector;
        if (code == 7) return IComplianceEngine.RecipientRevoked.selector;
        if (code == 8) return IComplianceEngine.RecipientKycExpired.selector;
        if (code == 9) return IComplianceEngine.SenderJurisdictionBlocked.selector;
        if (code == 10) return IComplianceEngine.RecipientJurisdictionBlocked.selector;
        if (code == 11) return IComplianceEngine.SenderLockupActive.selector;
        if (code == 12) return IComplianceEngine.ConcentrationLimitExceeded.selector;
        if (code == 13) return IComplianceEngine.ReserveAttestationInvalid.selector;
        revert("unexpected primaryCode");
    }
}
