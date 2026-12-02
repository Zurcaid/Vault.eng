// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {IdentityRegistry} from "../../src/IdentityRegistry.sol";
import {ComplianceEngine} from "../../src/ComplianceEngine.sol";
import {RegulatedToken} from "../../src/RegulatedToken.sol";
import {SecondaryMarket} from "../../src/SecondaryMarket.sol";
import {IIdentityRegistry} from "../../src/interfaces/IIdentityRegistry.sol";
import {ISecondaryMarket} from "../../src/interfaces/ISecondaryMarket.sol";
import {TestWallets} from "../../script/TestWallets.sol";

/// @title ProtocolHandler
/// @notice Handler stateful para testes de invariantes (Foundry) cobrindo o protocolo completo:
///         `IdentityRegistry`, `ComplianceEngine`, `EURt`, `USDt` e `SecondaryMarket`.
/// @dev Mantém variáveis ghost rigorosas, flags de violação que jamais podem virar `true`
///      e contadores de chamadas efetivas por fluxo. Não utiliza nenhum cheat que corrompa
///      a contabilidade on-chain (apenas `vm.prank` legítimo de atores/papéis e `vm.warp`).
contract ProtocolHandler is Test {
    uint256 internal constant SCALE = TestWallets.TOKEN_SCALE;
    uint16 internal constant BPS_DENOMINATOR = 10_000;

    IdentityRegistry public immutable registry;
    ComplianceEngine public immutable engine;
    RegulatedToken public immutable eurt;
    RegulatedToken public immutable usdt;
    SecondaryMarket public immutable market;

    address public immutable compliance;
    address public immutable issuer;
    address public immutable governance;
    address public immutable feeCollector;

    address[8] public actors;

    // -------------------------------------------------------------------------
    // Ghost Variables (Contabilidade e Máquina de Estados)
    // -------------------------------------------------------------------------

    uint256 public ghostEurtMinted;
    uint256 public ghostEurtBurned;
    uint256 public ghostUsdtMinted;
    uint256 public ghostUsdtBurned;

    uint256[] public ghostOfferIds;
    mapping(uint256 => uint256) public ghostOfferSettledCount;
    mapping(uint256 => bool) public ghostOfferTerminalSeen;
    mapping(uint256 => ISecondaryMarket.OfferStatus) public ghostOfferLastStatus;

    uint256[] public ghostBidIds;
    mapping(uint256 => uint256) public ghostBidOutflowCount;
    mapping(uint256 => uint256) public ghostBidExpectedEscrow;
    mapping(uint256 => bool) public ghostBidTerminalSeen;
    mapping(uint256 => ISecondaryMarket.BidStatus) public ghostBidLastStatus;

    // -------------------------------------------------------------------------
    // Violation Flags (JAMAIS podem virar `true`)
    // -------------------------------------------------------------------------

    bool public ghostViolationWhilePaused;
    bool public ghostViolationIneligibleAcquisition;
    bool public ghostViolationIneligibleSender;
    bool public ghostViolationDuringLockup;
    bool public ghostViolationConcentrationAcquired;
    bool public ghostViolationDvPConservation;
    bool public ghostViolationStateReopened;

    // -------------------------------------------------------------------------
    // Call Counters (Comprovação de cobertura efetiva dos fluxos)
    // -------------------------------------------------------------------------

    uint256 public ghostCallsTransfer;
    uint256 public ghostCallsTransferFrom;
    uint256 public ghostCallsMint;
    uint256 public ghostCallsBurn;
    uint256 public ghostCallsCreateOffer;
    uint256 public ghostCallsSubmitBid;
    uint256 public ghostCallsAcceptBid;
    uint256 public ghostCallsCancelOrExpireOffer;
    uint256 public ghostCallsCancelOrRefundBid;
    uint256 public ghostCallsRejectBid;
    uint256 public ghostCallsComplianceChange;
    uint256 public ghostCallsWarp;
    uint256 public ghostCallsTogglePause;
    uint256 public ghostCallsUpdateFees;
    uint256 public ghostCallsTogglePair;

    uint256 private _pairToggleAttempts;
    uint256 private _pauseToggleAttempts;

    struct AcceptSnapshot {
        address seller;
        address buyer;
        uint256 baseAmount;
        uint256 grossPrice;
        uint256 buyerFee;
        uint256 totalEscrowed;
        uint16 sellerFeeBps;
        address currentFeeCollector;
        bool pausedBefore;
        bool sellerEligibleBefore;
        bool buyerEligibleBefore;
        bool sellerLockupBefore;
        bool buyerLockupBefore;
        uint256 buyerEurtEffBefore;
        uint256 sellerUsdtEffBefore;
        uint256 sellerEurtBalBefore;
        uint256 buyerEurtBalBefore;
        uint256 marketEurtBalBefore;
        uint256 sellerUsdtBalBefore;
        uint256 buyerUsdtBalBefore;
        uint256 marketUsdtBalBefore;
        uint256 feeCollectorUsdtBalBefore;
    }

    constructor(
        IdentityRegistry registry_,
        ComplianceEngine engine_,
        RegulatedToken eurt_,
        RegulatedToken usdt_,
        SecondaryMarket market_,
        address compliance_,
        address issuer_,
        address governance_,
        address feeCollector_,
        address[8] memory actors_,
        uint256 initialEurtMinted_,
        uint256 initialUsdtMinted_
    ) {
        registry = registry_;
        engine = engine_;
        eurt = eurt_;
        usdt = usdt_;
        market = market_;
        compliance = compliance_;
        issuer = issuer_;
        governance = governance_;
        feeCollector = feeCollector_;
        actors = actors_;
        ghostEurtMinted = initialEurtMinted_;
        ghostUsdtMinted = initialUsdtMinted_;
    }

    // -------------------------------------------------------------------------
    // Handler Actions (18 ações combinadas pelo fuzzer stateful)
    // -------------------------------------------------------------------------

    /// @notice Ação 1: Transferência direta (`transfer`) entre atores.
    function actTransfer(uint8 tokenSeed, uint8 fromSeed, uint8 toSeed, uint256 rawAmount) external {
        RegulatedToken token = _pickToken(tokenSeed);
        address from = (fromSeed % 5 < 3)
            ? _pickEligibleSender(token, fromSeed)
            : actors[fromSeed % actors.length];
        address to = (toSeed % 5 < 3)
            ? _pickEligibleRecipient(toSeed, from)
            : actors[toSeed % actors.length];

        uint256 amount = _chooseTransferAmount(token.balanceOf(from), rawAmount);

        bool pausedBefore = token.paused();
        bool fromEligibleBefore = _isWalletEligibleToReceive(from);
        bool toEligibleBefore = _isWalletEligibleToReceive(to);
        bool fromLockupBefore = _isInLockup(from);
        uint256 toEffBefore = _effectiveBalance(token, to);

        vm.prank(from);
        try token.transfer(to, amount) returns (bool ok) {
            if (ok) {
                ghostCallsTransfer++;
                if (pausedBefore) {
                    ghostViolationWhilePaused = true;
                }
                if (!fromEligibleBefore && !engine.isEscrowContract(from)) {
                    ghostViolationIneligibleSender = true;
                }
                if (fromLockupBefore) {
                    ghostViolationDuringLockup = true;
                }
                if (!toEligibleBefore && !engine.isSystemExempt(to) && _effectiveBalance(token, to) > toEffBefore) {
                    ghostViolationIneligibleAcquisition = true;
                }
                if (from != to && !engine.isSystemExempt(to)) {
                    _checkConcentrationNotExceeded(token, to);
                }
            }
        } catch {}
    }

    /// @notice Ação 2: Transferência delegada (`approve` + `transferFrom`).
    function actTransferFrom(
        uint8 tokenSeed,
        uint8 ownerSeed,
        uint8 spenderSeed,
        uint8 toSeed,
        uint256 rawAmount
    ) external {
        RegulatedToken token = _pickToken(tokenSeed);
        address owner = (ownerSeed % 5 < 3)
            ? _pickEligibleSender(token, ownerSeed)
            : actors[ownerSeed % actors.length];
        address spender = actors[spenderSeed % actors.length];
        address to = (toSeed % 5 < 3)
            ? _pickEligibleRecipient(toSeed, owner)
            : actors[toSeed % actors.length];

        uint256 amount = _chooseTransferAmount(token.balanceOf(owner), rawAmount);

        vm.prank(owner);
        token.approve(spender, amount);

        bool pausedBefore = token.paused();
        bool ownerEligibleBefore = _isWalletEligibleToReceive(owner);
        bool toEligibleBefore = _isWalletEligibleToReceive(to);
        bool ownerLockupBefore = _isInLockup(owner);
        uint256 toEffBefore = _effectiveBalance(token, to);

        vm.prank(spender);
        try token.transferFrom(owner, to, amount) returns (bool ok) {
            if (ok) {
                ghostCallsTransferFrom++;
                if (pausedBefore) {
                    ghostViolationWhilePaused = true;
                }
                if (!ownerEligibleBefore && !engine.isEscrowContract(owner)) {
                    ghostViolationIneligibleSender = true;
                }
                if (ownerLockupBefore) {
                    ghostViolationDuringLockup = true;
                }
                if (!toEligibleBefore && !engine.isSystemExempt(to) && _effectiveBalance(token, to) > toEffBefore) {
                    ghostViolationIneligibleAcquisition = true;
                }
                if (owner != to && !engine.isSystemExempt(to)) {
                    _checkConcentrationNotExceeded(token, to);
                }
            }
        } catch {}
    }

    /// @notice Ação 3: Emissão primária (`mint`) pelo `ISSUER_ROLE`.
    function actMint(uint8 tokenSeed, uint8 toSeed, uint256 rawAmount) external {
        RegulatedToken token = _pickToken(tokenSeed);
        address to = actors[toSeed % actors.length];
        uint256 amount = (rawAmount % 17 == 0) ? 0 : bound(rawAmount, 1 * SCALE, 400 * SCALE);

        bool pausedBefore = token.paused();
        bool toEligibleBefore = _isWalletEligibleToReceive(to);
        uint256 toEffBefore = _effectiveBalance(token, to);

        vm.prank(issuer);
        try token.mint(to, amount) {
            ghostCallsMint++;
            if (token == eurt) {
                ghostEurtMinted += amount;
            } else {
                ghostUsdtMinted += amount;
            }
            if (pausedBefore) {
                ghostViolationWhilePaused = true;
            }
            if (!toEligibleBefore && !engine.isSystemExempt(to) && _effectiveBalance(token, to) > toEffBefore) {
                ghostViolationIneligibleAcquisition = true;
            }
            if (engine.enforceConcentrationOnMint() && !engine.isSystemExempt(to)) {
                _checkConcentrationNotExceeded(token, to);
            }
        } catch {}
    }

    /// @notice Ação 4: Resgate/queima (`burn`) pelo `ISSUER_ROLE`.
    function actBurn(uint8 tokenSeed, uint8 fromSeed, uint256 rawAmount) external {
        RegulatedToken token = _pickToken(tokenSeed);
        address from = actors[fromSeed % actors.length];
        uint256 bal = token.balanceOf(from);
        if (bal == 0) {
            return;
        }
        uint256 maxBurn = _min(bal, 250 * SCALE);
        uint256 amount = bound(rawAmount, 1, maxBurn);

        bool pausedBefore = token.paused();
        bool fromEligibleBefore = _isWalletEligibleToReceive(from);
        bool fromLockupBefore = _isInLockup(from);

        vm.prank(issuer);
        try token.burn(from, amount) {
            ghostCallsBurn++;
            if (token == eurt) {
                ghostEurtBurned += amount;
            } else {
                ghostUsdtBurned += amount;
            }
            if (pausedBefore) {
                ghostViolationWhilePaused = true;
            }
            if (!fromEligibleBefore) {
                ghostViolationIneligibleSender = true;
            }
            if (fromLockupBefore) {
                ghostViolationDuringLockup = true;
            }
        } catch {}
    }

    /// @notice Ação 5: Criação de oferta de venda (`EURt/USDt`) no `SecondaryMarket`.
    function actCreateOffer(
        uint8 sellerSeed,
        uint256 rawAmount,
        uint256 rawMinPrice,
        uint64 rawDuration
    ) external {
        address seller = (sellerSeed % 4 != 0)
            ? _pickEligibleSender(eurt, sellerSeed)
            : actors[sellerSeed % actors.length];
        uint256 bal = eurt.balanceOf(seller);
        if (bal == 0) {
            return;
        }

        uint256 maxOffer = _min(bal, 120 * SCALE);
        uint256 baseAmount = (rawAmount % 13 == 0) ? 1 : bound(rawAmount, 1, maxOffer);

        // Permite ocasionalmente minPrice == 1 para habilitar micro-lotes com grossPrice == 1
        uint256 minPrice;
        if (rawMinPrice % 5 == 0) {
            minPrice = 1;
        } else {
            uint256 maxMinPrice = (baseAmount * 11) / 10;
            if (maxMinPrice < 1) maxMinPrice = 1;
            minPrice = bound(rawMinPrice, 1, maxMinPrice);
        }

        uint64 duration = uint64(bound(rawDuration, 3 days, 30 days));
        uint64 expiresAt = uint64(block.timestamp) + duration;

        vm.prank(seller);
        eurt.approve(address(market), baseAmount);

        bool pausedBefore = eurt.paused();
        bool sellerEligibleBefore = _isWalletEligibleToReceive(seller);
        bool sellerLockupBefore = _isInLockup(seller);

        vm.prank(seller);
        try market.createOffer(address(eurt), address(usdt), baseAmount, minPrice, expiresAt) returns (
            uint256 offerId
        ) {
            ghostCallsCreateOffer++;
            ghostOfferIds.push(offerId);
            _recordOfferStatus(offerId);

            if (pausedBefore) {
                ghostViolationWhilePaused = true;
            }
            if (!sellerEligibleBefore) {
                ghostViolationIneligibleSender = true;
            }
            if (sellerLockupBefore) {
                ghostViolationDuringLockup = true;
            }
        } catch {}
    }

    /// @notice Ação 6: Cancelamento de oferta pelo vendedor.
    function actCancelOffer(uint256 offerSeed) external {
        if (ghostOfferIds.length == 0) return;

        uint256 offerId = _pickOfferId(offerSeed, true);
        ISecondaryMarket.Offer memory offer = market.getOffer(offerId);
        bool pausedBefore = eurt.paused();

        vm.prank(offer.seller);
        try market.cancelOffer(offerId) {
            ghostCallsCancelOrExpireOffer++;
            if (pausedBefore) {
                ghostViolationWhilePaused = true;
            }
        } catch {}

        _recordOfferStatus(offerId);
    }

    /// @notice Ação 7: Expiração permissionless de oferta vencida.
    function actExpireOffer(uint256 offerSeed) external {
        if (ghostOfferIds.length == 0) return;

        uint256 offerId = _pickExpiredOpenOfferOrFallback(offerSeed);
        address keeper = actors[offerSeed % actors.length];
        bool pausedBefore = eurt.paused();

        vm.prank(keeper);
        try market.expireOffer(offerId) {
            ghostCallsCancelOrExpireOffer++;
            if (pausedBefore) {
                ghostViolationWhilePaused = true;
            }
        } catch {}

        _recordOfferStatus(offerId);
    }

    /// @notice Ação 8: Envio de proposta de compra (`submitBid`), incluindo micro-lotes (`grossPrice == 1`).
    function actSubmitBid(
        uint256 offerSeed,
        uint8 buyerSeed,
        uint256 rawPrice,
        uint64 rawDuration
    ) external {
        if (ghostOfferIds.length == 0) return;

        uint256 offerId = _pickOfferId(offerSeed, (offerSeed % 5) != 0);
        ISecondaryMarket.Offer memory offer = market.getOffer(offerId);

        address buyer = (buyerSeed % 4 != 0)
            ? _pickEligibleBuyer(buyerSeed, offer.seller)
            : actors[buyerSeed % actors.length];

        (, uint16 buyerFeeBps, , ) = market.getFeeConfig();
        uint256 buyerBal = usdt.balanceOf(buyer);

        uint256 grossPrice;
        if (rawPrice % 9 == 0) {
            // Exercita explicitamente micro-lotes com grossPrice == 1 (taxa 0 por arredondamento floor)
            grossPrice = 1;
        } else {
            uint256 maxGrossAffordable = Math.mulDiv(
                buyerBal,
                BPS_DENOMINATOR,
                uint256(BPS_DENOMINATOR) + uint256(buyerFeeBps)
            );
            uint256 cappedMax = _min(maxGrossAffordable, 180 * SCALE);
            uint256 floorPrice = offer.minPrice == 0 ? 1 : offer.minPrice;

            if (cappedMax >= floorPrice) {
                grossPrice = bound(rawPrice, floorPrice, cappedMax);
            } else {
                grossPrice = floorPrice;
            }
        }

        uint256 buyerFee = (grossPrice * buyerFeeBps) / BPS_DENOMINATOR;
        uint256 totalNeeded = grossPrice + buyerFee;

        uint64 duration = uint64(bound(rawDuration, 3 days, 30 days));
        uint64 expiresAt = uint64(block.timestamp) + duration;

        vm.prank(buyer);
        usdt.approve(address(market), totalNeeded);

        bool pausedBefore = usdt.paused();
        bool buyerEligibleBefore = _isWalletEligibleToReceive(buyer);
        bool buyerLockupBefore = _isInLockup(buyer);

        vm.prank(buyer);
        try market.submitBid(offerId, grossPrice, expiresAt) returns (uint256 bidId) {
            ISecondaryMarket.Bid memory created = market.getBid(bidId);
            ghostCallsSubmitBid++;
            ghostBidIds.push(bidId);
            ghostBidExpectedEscrow[bidId] = created.totalEscrowed;
            _recordBidStatus(bidId);

            if (pausedBefore) {
                ghostViolationWhilePaused = true;
            }
            if (!buyerEligibleBefore) {
                ghostViolationIneligibleSender = true;
            }
            if (buyerLockupBefore) {
                ghostViolationDuringLockup = true;
            }
        } catch {}
    }

    /// @notice Ação 9: Cancelamento de proposta pelo comprador.
    function actCancelBid(uint256 bidSeed) external {
        if (ghostBidIds.length == 0) return;

        uint256 bidId = _pickBidId(bidSeed, (bidSeed % 4) != 0);
        ISecondaryMarket.Bid memory bid = market.getBid(bidId);
        bool pausedBefore = usdt.paused();

        vm.prank(bid.buyer);
        try market.cancelBid(bidId) {
            ghostCallsCancelOrRefundBid++;
            ghostBidOutflowCount[bidId]++;
            ghostBidExpectedEscrow[bidId] = 0;
            if (pausedBefore) {
                ghostViolationWhilePaused = true;
            }
        } catch {}

        _recordBidStatus(bidId);
    }

    /// @notice Ação 10: Rejeição explícita de proposta pelo vendedor.
    function actRejectBid(uint256 bidSeed) external {
        if (ghostBidIds.length == 0) return;

        uint256 bidId = _pickBidId(bidSeed, (bidSeed % 4) != 0);
        ISecondaryMarket.Bid memory bid = market.getBid(bidId);
        ISecondaryMarket.Offer memory offer = market.getOffer(bid.offerId);

        vm.prank(offer.seller);
        try market.rejectBid(bidId) {
            ghostCallsRejectBid++;
        } catch {}

        _recordBidStatus(bidId);
    }

    /// @notice Ação 11: Reembolso permissionless (`refundBid`) de proposta rejeitada, vencida ou órfã.
    function actRefundBid(uint256 bidSeed) external {
        if (ghostBidIds.length == 0) return;

        uint256 bidId = _pickRefundableBidOrFallback(bidSeed);
        address keeper = actors[bidSeed % actors.length];
        bool pausedBefore = usdt.paused();

        vm.prank(keeper);
        try market.refundBid(bidId) {
            ghostCallsCancelOrRefundBid++;
            ghostBidOutflowCount[bidId]++;
            ghostBidExpectedEscrow[bidId] = 0;
            if (pausedBefore) {
                ghostViolationWhilePaused = true;
            }
        } catch {}

        _recordBidStatus(bidId);
    }

    /// @notice Ação 12: Aceite e liquidação atômica DvP (`acceptBid`), incluindo tentativas concorrentes/duplicadas.
    function actAcceptBid(uint256 offerSeed, uint256 bidSeed) external {
        if (ghostOfferIds.length == 0 || ghostBidIds.length == 0) return;

        uint256 bidId;
        uint256 offerId;

        if ((offerSeed ^ bidSeed) % 5 != 0) {
            // 80%: escolhe um bid (priorizando par OPEN/OPEN, mas também reutilizando bids encerrados)
            bidId = _pickAcceptCandidateBid(bidSeed);
            offerId = market.getBid(bidId).offerId;
        } else {
            // 20%: testa pares possivelmente descasados ou ofertas já encerradas
            offerId = ghostOfferIds[offerSeed % ghostOfferIds.length];
            bidId = ghostBidIds[bidSeed % ghostBidIds.length];
        }

        AcceptSnapshot memory snap = _captureAcceptSnapshot(offerId, bidId);

        vm.prank(snap.seller);
        try market.acceptBid(offerId, bidId) {
            ghostCallsAcceptBid++;
            ghostOfferSettledCount[offerId]++;
            ghostBidOutflowCount[bidId]++;
            ghostBidExpectedEscrow[bidId] = 0;

            _verifyPostAcceptInvariants(snap);
        } catch {}

        _recordOfferStatus(offerId);
        _recordBidStatus(bidId);
    }

    /// @notice Ação 13: Revogação de identidade pelo `COMPLIANCE_ROLE`.
    function actRevokeActor(uint8 actorSeed) external {
        address actor = actors[actorSeed % actors.length];

        vm.prank(compliance);
        try registry.revokeIdentity(actor, "HANDLER_REVOCATION") {
            ghostCallsComplianceChange++;
        } catch {}
    }

    /// @notice Ação 14: Aprovação, renovação de KYC, alteração de jurisdição ou carência.
    function actApproveOrRenewActor(
        uint8 actorSeed,
        uint8 jurisdictionSeed,
        uint64 lockupOffset,
        uint64 kycDuration
    ) external {
        uint256 idx = actorSeed % actors.length;
        // Preserva actors[3] como NONE na maioria das execuções para manter sempre um perfil não cadastrado no pool
        if (idx == 3 && (jurisdictionSeed % 5) != 0) {
            return;
        }

        address actor = actors[idx];
        uint16 jurisdiction = _pickJurisdiction(jurisdictionSeed);

        uint64 lockupUntil = (lockupOffset % 3 == 0)
            ? uint64(block.timestamp) + uint64(bound(lockupOffset, 1 hours, 10 days))
            : 0;
        uint64 kycExpiresAt = uint64(block.timestamp) + uint64(bound(kycDuration, 2 days, 120 days));

        vm.prank(compliance);
        try registry.setIdentity(actor, jurisdiction, lockupUntil, kycExpiresAt) {
            ghostCallsComplianceChange++;
        } catch {}
    }

    /// @notice Ação 15: Avanço do relógio (`vm.warp`) entre 1 segundo e 15 dias.
    function actWarpTime(uint64 deltaSeconds) external {
        // 70% avanços curtos (1s..4d) para permitir liquidação de ofertas; 30% saltos longos (4d..15d) para expirações
        uint64 delta = (deltaSeconds % 10 < 7)
            ? uint64(bound(deltaSeconds, 1, 4 days))
            : uint64(bound(deltaSeconds, 4 days, 15 days));
        vm.warp(block.timestamp + delta);
        ghostCallsWarp++;
    }

    /// @notice Ação 16: Pausa/despausa emergencial de `EURt` ou `USDt`.
    function actTogglePause(uint8 tokenSeed) external {
        RegulatedToken token = _pickToken(tokenSeed);
        bool currentlyPaused = token.paused();
        _pauseToggleAttempts++;
        if (currentlyPaused) {
            vm.prank(governance);
            token.unpause();
            ghostCallsTogglePause++;
        } else if (_pauseToggleAttempts % 4 == 1) {
            // Pausa em 25% das tentativas para exercitar bloqueios sob pausa sem sufocar liquidações
            vm.prank(governance);
            token.pause();
            ghostCallsTogglePause++;
        }
    }

    /// @notice Ação 17: Atualização de taxas de spread (`0..500 bps`) pelo `GOVERNANCE_ROLE`.
    function actUpdateFees(uint16 sellerBps, uint16 buyerBps, uint16 primaryBps) external {
        uint16 sBps = uint16(bound(sellerBps, 0, 500));
        uint16 bBps = uint16(bound(buyerBps, 0, 500));
        uint16 pBps = uint16(bound(primaryBps, 0, 500));

        vm.prank(governance);
        market.setFeeConfig(sBps, bBps, pBps, feeCollector);
        ghostCallsUpdateFees++;
    }

    /// @notice Ação 18: Habilitação/desabilitação do par `EURt/USDt` no `SecondaryMarket`.
    function actTogglePairAllowed() external {
        bool currentlyAllowed = market.isPairAllowed(address(eurt), address(usdt));
        _pairToggleAttempts++;

        if (!currentlyAllowed) {
            vm.prank(governance);
            market.setPairAllowed(address(eurt), address(usdt), true);
            ghostCallsTogglePair++;
        } else if (_pairToggleAttempts % 4 == 1) {
            vm.prank(governance);
            market.setPairAllowed(address(eurt), address(usdt), false);
            ghostCallsTogglePair++;
        }
    }

    // -------------------------------------------------------------------------
    // Helper de Drenagem Completa (usado no teste dedicado de zero fundos presos)
    // -------------------------------------------------------------------------

    /// @notice Cancela/expira todas as ofertas abertas e reembolsa todas as propostas pendentes,
    ///         mesmo com atores revogados, KYC expirado, carência ativa ou par desabilitado.
    function drainAllEscrowForExitCheck() external {
        // Garante tokens despausados (pausa emergencial bloqueia qualquer movimentação por definição)
        vm.startPrank(governance);
        if (eurt.paused()) eurt.unpause();
        if (usdt.paused()) usdt.unpause();
        vm.stopPrank();

        // 1. Drena todas as ofertas OPEN (via expireOffer se vencida ou cancelOffer pelo vendedor)
        uint256 offerLen = ghostOfferIds.length;
        for (uint256 i = 0; i < offerLen; ++i) {
            uint256 offerId = ghostOfferIds[i];
            ISecondaryMarket.Offer memory offer = market.getOffer(offerId);
            if (offer.status == ISecondaryMarket.OfferStatus.OPEN) {
                if (block.timestamp >= offer.expiresAt) {
                    market.expireOffer(offerId);
                } else {
                    vm.prank(offer.seller);
                    market.cancelOffer(offerId);
                }
                _recordOfferStatus(offerId);
            }
        }

        // 2. Drena todos os bids ainda com saldo em escrow (permissionless via refundBid)
        uint256 bidLen = ghostBidIds.length;
        for (uint256 i = 0; i < bidLen; ++i) {
            uint256 bidId = ghostBidIds[i];
            if (ghostBidExpectedEscrow[bidId] > 0) {
                market.refundBid(bidId);
                ghostBidOutflowCount[bidId]++;
                ghostBidExpectedEscrow[bidId] = 0;
                _recordBidStatus(bidId);
            }
        }
    }

    // -------------------------------------------------------------------------
    // View Helpers para Invariantes
    // -------------------------------------------------------------------------

    function actorCount() external pure returns (uint256) {
        return 8;
    }

    function ghostOfferCount() external view returns (uint256) {
        return ghostOfferIds.length;
    }

    function ghostBidCount() external view returns (uint256) {
        return ghostBidIds.length;
    }

    function getActor(uint256 index) external view returns (address) {
        return actors[index];
    }

    // -------------------------------------------------------------------------
    // Internal Verification & Selection Helpers
    // -------------------------------------------------------------------------

    function _captureAcceptSnapshot(
        uint256 offerId,
        uint256 bidId
    ) internal view returns (AcceptSnapshot memory s) {
        ISecondaryMarket.Offer memory offer = market.getOffer(offerId);
        ISecondaryMarket.Bid memory bid = market.getBid(bidId);
        (uint16 sellerFeeBps, , , address currentFeeCollector) = market.getFeeConfig();

        s.seller = offer.seller;
        s.buyer = bid.buyer;
        s.baseAmount = offer.baseAmount;
        s.grossPrice = bid.grossPrice;
        s.buyerFee = bid.buyerFee;
        s.totalEscrowed = bid.totalEscrowed;
        s.sellerFeeBps = sellerFeeBps;
        s.currentFeeCollector = currentFeeCollector;
        s.pausedBefore = eurt.paused() || usdt.paused();
        s.sellerEligibleBefore = _isWalletEligibleToReceive(offer.seller);
        s.buyerEligibleBefore = _isWalletEligibleToReceive(bid.buyer);
        s.sellerLockupBefore = _isInLockup(offer.seller);
        s.buyerLockupBefore = _isInLockup(bid.buyer);
        s.buyerEurtEffBefore = _effectiveBalance(eurt, bid.buyer);
        s.sellerUsdtEffBefore = _effectiveBalance(usdt, offer.seller);
        s.sellerEurtBalBefore = eurt.balanceOf(offer.seller);
        s.buyerEurtBalBefore = eurt.balanceOf(bid.buyer);
        s.marketEurtBalBefore = eurt.balanceOf(address(market));
        s.sellerUsdtBalBefore = usdt.balanceOf(offer.seller);
        s.buyerUsdtBalBefore = usdt.balanceOf(bid.buyer);
        s.marketUsdtBalBefore = usdt.balanceOf(address(market));
        s.feeCollectorUsdtBalBefore = usdt.balanceOf(currentFeeCollector);
    }

    function _verifyPostAcceptInvariants(AcceptSnapshot memory s) internal {
        if (s.pausedBefore) {
            ghostViolationWhilePaused = true;
        }
        if (s.sellerLockupBefore || s.buyerLockupBefore) {
            ghostViolationDuringLockup = true;
        }
        if (
            (!s.buyerEligibleBefore && _effectiveBalance(eurt, s.buyer) > s.buyerEurtEffBefore) ||
            (!s.sellerEligibleBefore && _effectiveBalance(usdt, s.seller) > s.sellerUsdtEffBefore)
        ) {
            ghostViolationIneligibleAcquisition = true;
        }

        if (!engine.isSystemExempt(s.buyer)) {
            _checkConcentrationNotExceeded(eurt, s.buyer);
        }
        if (!engine.isSystemExempt(s.seller)) {
            _checkConcentrationNotExceeded(usdt, s.seller);
        }

        uint256 sellerFee = (s.grossPrice * s.sellerFeeBps) / BPS_DENOMINATOR;
        uint256 sellerNet = s.grossPrice - sellerFee;
        uint256 platformFee = sellerFee + s.buyerFee;

        bool dvpOk = (sellerNet + sellerFee + s.buyerFee == s.totalEscrowed) &&
            (eurt.balanceOf(s.seller) == s.sellerEurtBalBefore) &&
            (eurt.balanceOf(s.buyer) == s.buyerEurtBalBefore + s.baseAmount) &&
            (eurt.balanceOf(address(market)) == s.marketEurtBalBefore - s.baseAmount) &&
            (usdt.balanceOf(s.seller) == s.sellerUsdtBalBefore + sellerNet) &&
            (usdt.balanceOf(s.buyer) == s.buyerUsdtBalBefore) &&
            (usdt.balanceOf(address(market)) == s.marketUsdtBalBefore - s.totalEscrowed) &&
            (usdt.balanceOf(s.currentFeeCollector) == s.feeCollectorUsdtBalBefore + platformFee);

        if (!dvpOk) {
            ghostViolationDvPConservation = true;
        }
    }

    function _checkConcentrationNotExceeded(RegulatedToken token, address recipient) internal {
        uint256 maxAllowedBal = Math.mulDiv(token.totalSupply(), engine.maxConcentrationBps(), BPS_DENOMINATOR);
        if (_effectiveBalance(token, recipient) > maxAllowedBal) {
            ghostViolationConcentrationAcquired = true;
        }
    }

    function _recordOfferStatus(uint256 offerId) internal {
        ISecondaryMarket.OfferStatus st = market.getOffer(offerId).status;
        if (ghostOfferTerminalSeen[offerId] && st != ghostOfferLastStatus[offerId]) {
            ghostViolationStateReopened = true;
        }
        if (st != ISecondaryMarket.OfferStatus.OPEN) {
            ghostOfferTerminalSeen[offerId] = true;
            ghostOfferLastStatus[offerId] = st;
        }
    }

    function _recordBidStatus(uint256 bidId) internal {
        ISecondaryMarket.BidStatus st = market.getBid(bidId).status;
        if (ghostBidTerminalSeen[bidId] && st != ghostBidLastStatus[bidId]) {
            ghostViolationStateReopened = true;
        }
        if (st != ISecondaryMarket.BidStatus.OPEN) {
            ghostBidTerminalSeen[bidId] = true;
            ghostBidLastStatus[bidId] = st;
        }
    }

    function _effectiveBalance(RegulatedToken token, address account) internal view returns (uint256) {
        return token.balanceOf(account) + market.escrowedBalanceOf(address(token), account);
    }

    function _isWalletEligibleToReceive(address wallet) internal view returns (bool) {
        IIdentityRegistry.IdentityRecord memory rec = registry.getIdentity(wallet);
        if (rec.status != IIdentityRegistry.IdentityStatus.APPROVED) return false;
        if (block.timestamp >= rec.kycExpiresAt) return false;
        if (!registry.isJurisdictionAllowed(rec.jurisdiction)) return false;
        return true;
    }

    function _isInLockup(address wallet) internal view returns (bool) {
        IIdentityRegistry.IdentityRecord memory rec = registry.getIdentity(wallet);
        return rec.status != IIdentityRegistry.IdentityStatus.NONE && block.timestamp < rec.lockupUntil;
    }

    function _pickToken(uint8 seed) internal view returns (RegulatedToken) {
        return (seed % 2 == 0) ? eurt : usdt;
    }

    function _pickJurisdiction(uint8 seed) internal pure returns (uint16) {
        uint8 m = seed % 6;
        if (m == 0) return TestWallets.JURISDICTION_BR;
        if (m == 1) return TestWallets.JURISDICTION_PT;
        if (m == 2) return TestWallets.JURISDICTION_DE;
        if (m == 3) return TestWallets.JURISDICTION_US;
        if (m == 4) return TestWallets.JURISDICTION_GB;
        return TestWallets.JURISDICTION_RESTRICTED;
    }

    function _chooseTransferAmount(uint256 fromBal, uint256 rawAmount) internal pure returns (uint256) {
        if (fromBal == 0) {
            return (rawAmount % 3 == 0) ? 0 : bound(rawAmount, 1, 10 * SCALE);
        }
        if (rawAmount % 19 == 0) {
            return 0;
        }
        if (rawAmount % 7 == 0) {
            // Testa valores grandes para provocar e validar o teto de concentração
            return fromBal;
        }
        return bound(rawAmount, 1, _min(fromBal, 200 * SCALE));
    }

    function _pickOfferId(uint256 seed, bool preferOpen) internal view returns (uint256) {
        uint256 len = ghostOfferIds.length;
        uint256 start = seed % len;
        if (!preferOpen) {
            return ghostOfferIds[start];
        }
        // Prioriza oferta OPEN ainda dentro da validade (biddable)
        for (uint256 i = 0; i < len; ++i) {
            uint256 candidate = ghostOfferIds[(start + i) % len];
            ISecondaryMarket.Offer memory o = market.getOffer(candidate);
            if (o.status == ISecondaryMarket.OfferStatus.OPEN && block.timestamp < o.expiresAt) {
                return candidate;
            }
        }
        // Fallback para qualquer oferta OPEN (inclusive vencida)
        for (uint256 i = 0; i < len; ++i) {
            uint256 candidate = ghostOfferIds[(start + i) % len];
            if (market.getOffer(candidate).status == ISecondaryMarket.OfferStatus.OPEN) {
                return candidate;
            }
        }
        return ghostOfferIds[start];
    }

    function _pickEligibleSender(RegulatedToken token, uint8 seed) internal view returns (address) {
        uint256 start = seed % actors.length;
        for (uint256 i = 0; i < actors.length; ++i) {
            address candidate = actors[(start + i) % actors.length];
            if (
                _isWalletEligibleToReceive(candidate) &&
                !_isInLockup(candidate) &&
                token.balanceOf(candidate) > 0
            ) {
                return candidate;
            }
        }
        return actors[start];
    }

    function _pickEligibleRecipient(uint8 seed, address avoid) internal view returns (address) {
        uint256 start = seed % actors.length;
        for (uint256 i = 0; i < actors.length; ++i) {
            address candidate = actors[(start + i) % actors.length];
            if (candidate != avoid && _isWalletEligibleToReceive(candidate)) {
                return candidate;
            }
        }
        return actors[start];
    }

    function _pickEligibleBuyer(uint8 seed, address seller) internal view returns (address) {
        uint256 start = seed % actors.length;
        for (uint256 i = 0; i < actors.length; ++i) {
            address candidate = actors[(start + i) % actors.length];
            if (
                candidate != seller &&
                _isWalletEligibleToReceive(candidate) &&
                !_isInLockup(candidate) &&
                usdt.balanceOf(candidate) > 0
            ) {
                return candidate;
            }
        }
        return actors[start];
    }

    function _pickExpiredOpenOfferOrFallback(uint256 seed) internal view returns (uint256) {
        uint256 len = ghostOfferIds.length;
        uint256 start = seed % len;
        for (uint256 i = 0; i < len; ++i) {
            uint256 candidate = ghostOfferIds[(start + i) % len];
            ISecondaryMarket.Offer memory o = market.getOffer(candidate);
            if (o.status == ISecondaryMarket.OfferStatus.OPEN && block.timestamp >= o.expiresAt) {
                return candidate;
            }
        }
        return ghostOfferIds[start];
    }

    function _pickBidId(uint256 seed, bool preferOpen) internal view returns (uint256) {
        uint256 len = ghostBidIds.length;
        uint256 start = seed % len;
        if (!preferOpen) {
            return ghostBidIds[start];
        }
        for (uint256 i = 0; i < len; ++i) {
            uint256 candidate = ghostBidIds[(start + i) % len];
            if (market.getBid(candidate).status == ISecondaryMarket.BidStatus.OPEN) {
                return candidate;
            }
        }
        return ghostBidIds[start];
    }

    function _pickRefundableBidOrFallback(uint256 seed) internal view returns (uint256) {
        uint256 len = ghostBidIds.length;
        uint256 start = seed % len;
        for (uint256 i = 0; i < len; ++i) {
            uint256 candidate = ghostBidIds[(start + i) % len];
            if (ghostBidExpectedEscrow[candidate] == 0) continue;
            ISecondaryMarket.Bid memory b = market.getBid(candidate);
            ISecondaryMarket.Offer memory o = market.getOffer(b.offerId);
            if (
                b.status == ISecondaryMarket.BidStatus.REJECTED ||
                b.status == ISecondaryMarket.BidStatus.EXPIRED ||
                (b.status == ISecondaryMarket.BidStatus.OPEN &&
                    (block.timestamp >= b.expiresAt ||
                        o.status != ISecondaryMarket.OfferStatus.OPEN ||
                        block.timestamp >= o.expiresAt))
            ) {
                return candidate;
            }
        }
        return ghostBidIds[start];
    }

    function _pickAcceptCandidateBid(uint256 seed) internal view returns (uint256) {
        uint256 len = ghostBidIds.length;
        uint256 start = seed % len;
        // Em 25% das vezes escolhe diretamente um bid aleatório (incluindo encerrados) para provar unicidade terminal
        if (seed % 4 == 0) {
            return ghostBidIds[start];
        }
        // Prioriza par OPEN/OPEN com ambas as partes elegíveis e sem carência para maximizar liquidações DvP reais
        for (uint256 i = 0; i < len; ++i) {
            uint256 candidate = ghostBidIds[(start + i) % len];
            ISecondaryMarket.Bid memory b = market.getBid(candidate);
            if (b.status != ISecondaryMarket.BidStatus.OPEN || block.timestamp >= b.expiresAt) continue;
            ISecondaryMarket.Offer memory o = market.getOffer(b.offerId);
            if (
                o.status == ISecondaryMarket.OfferStatus.OPEN &&
                block.timestamp < o.expiresAt &&
                _isWalletEligibleToReceive(o.seller) &&
                !_isInLockup(o.seller) &&
                _isWalletEligibleToReceive(b.buyer) &&
                !_isInLockup(b.buyer)
            ) {
                return candidate;
            }
        }
        // Fallback: qualquer par OPEN/OPEN (testa revalidação dinâmica quando uma das partes foi revogada/expirada)
        for (uint256 i = 0; i < len; ++i) {
            uint256 candidate = ghostBidIds[(start + i) % len];
            ISecondaryMarket.Bid memory b = market.getBid(candidate);
            if (b.status != ISecondaryMarket.BidStatus.OPEN || block.timestamp >= b.expiresAt) continue;
            ISecondaryMarket.Offer memory o = market.getOffer(b.offerId);
            if (o.status == ISecondaryMarket.OfferStatus.OPEN && block.timestamp < o.expiresAt) {
                return candidate;
            }
        }
        return ghostBidIds[start];
    }

    function _min(uint256 a, uint256 b) internal pure returns (uint256) {
        return a < b ? a : b;
    }
}
