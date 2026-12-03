// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {IAccessControlDefaultAdminRules} from "@openzeppelin/contracts/access/extensions/IAccessControlDefaultAdminRules.sol";

import {IdentityRegistry} from "../../src/IdentityRegistry.sol";
import {ComplianceEngine} from "../../src/ComplianceEngine.sol";
import {RegulatedToken} from "../../src/RegulatedToken.sol";
import {SecondaryMarket} from "../../src/SecondaryMarket.sol";
import {IComplianceEngine} from "../../src/interfaces/IComplianceEngine.sol";
import {ISecondaryMarket} from "../../src/interfaces/ISecondaryMarket.sol";
import {TestWallets} from "../../script/TestWallets.sol";

/// @title SecondaryMarketTest
/// @notice Suíte completa da Fase 4 para `SecondaryMarket`:
///         exemplo numérico oficial (30 EURt @ 1,10 USDt, Dia 30), tabela temporal e 3 faixas
///         do Alerta de Proteção ao Vendedor, revogação/expiração/carência/concentração entre
///         oferta e aceite (sem fundos presos), concorrência/liquidação dupla, upgrade dinâmico
///         do `ComplianceEngine`, snapshot de taxa e todas as validações de segurança.
contract SecondaryMarketTest is Test {
    uint64 internal constant T0 = 1_700_000_000;
    uint256 internal constant SCALE = TestWallets.TOKEN_SCALE;

    uint16 internal constant DEFAULT_SELLER_FEE_BPS = 50;
    uint16 internal constant DEFAULT_BUYER_FEE_BPS = 50;
    uint16 internal constant DEFAULT_PRIMARY_FEE_BPS = 50;

    address internal admin = makeAddr("admin");
    address internal compliance = makeAddr("compliance");
    address internal issuer = makeAddr("issuer");
    address internal governance = makeAddr("governance");
    address internal feeCollector = makeAddr("feeCollector");
    address internal liquidityHolder = makeAddr("liquidityHolder");
    address internal buyer2 = makeAddr("buyer2");
    address internal keeper = makeAddr("keeper");
    address internal unauthorized = makeAddr("unauthorized");

    IdentityRegistry internal registry;
    ComplianceEngine internal engine;
    RegulatedToken internal eurt;
    RegulatedToken internal usdt;
    SecondaryMarket internal market;

    function setUp() public {
        // Inicia em T0 - 10 dias para cadastrar W5 (-3d) e W9 (-5d) sem backdoors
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

        market = new SecondaryMarket(
            1 days,
            admin,
            governance,
            feeCollector,
            DEFAULT_SELLER_FEE_BPS,
            DEFAULT_BUYER_FEE_BPS,
            DEFAULT_PRIMARY_FEE_BPS
        );

        // Registra isenções de sistema e escrow no ComplianceEngine + par EURt/USDt
        vm.startPrank(governance);
        engine.setSystemExempt(address(market), true, "SECONDARY_MARKET_SYSTEM_EXEMPT");
        engine.setSystemExempt(feeCollector, true, "PROTOCOL_FEE_COLLECTOR");
        engine.setEscrowContract(address(market), true, "SECONDARY_MARKET_ESCROW");
        market.setPairAllowed(address(eurt), address(usdt), true);
        vm.stopPrank();

        // Provisiona carteiras sintéticas W1..W9 + buyer2 + liquidityHolder
        vm.startPrank(compliance);
        registry.setJurisdictionAllowed(TestWallets.JURISDICTION_RESTRICTED, true);

        registry.setIdentity(TestWallets.W1, TestWallets.JURISDICTION_BR, T0 - 1 days, T0 + 365 days);
        registry.setIdentity(TestWallets.W2, TestWallets.JURISDICTION_PT, 0, T0 + 365 days);
        // W3 permanece NONE
        registry.setIdentity(TestWallets.W4, TestWallets.JURISDICTION_BR, 0, T0 + 180 days);
        registry.setIdentity(TestWallets.W5, TestWallets.JURISDICTION_DE, 0, T0 - 3 days);
        registry.setIdentity(
            TestWallets.W6,
            TestWallets.JURISDICTION_BR,
            T0 + 12 days + 4 hours,
            T0 + 365 days
        );
        registry.setIdentity(TestWallets.W7, TestWallets.JURISDICTION_RESTRICTED, 0, T0 + 365 days);
        registry.setIdentity(TestWallets.W8, TestWallets.JURISDICTION_BR, 0, T0 + 365 days);
        registry.setIdentity(
            TestWallets.W9,
            TestWallets.JURISDICTION_RESTRICTED,
            T0 + 10 days,
            T0 - 5 days
        );
        registry.setIdentity(buyer2, TestWallets.JURISDICTION_DE, 0, T0 + 365 days);
        registry.setIdentity(liquidityHolder, TestWallets.JURISDICTION_BR, 0, T0 + 365 days);
        vm.stopPrank();

        // Emissão inicial: EURt totalSupply = 10.000 EURt; USDt totalSupply = 50.000 USDt
        vm.startPrank(issuer);
        eurt.mint(TestWallets.W1, TestWallets.W1_INIT_EURT); // 500
        eurt.mint(TestWallets.W2, TestWallets.W2_INIT_EURT); // 100
        eurt.mint(TestWallets.W4, TestWallets.W4_INIT_EURT); // 100
        eurt.mint(TestWallets.W5, TestWallets.W5_INIT_EURT); // 100
        eurt.mint(TestWallets.W6, TestWallets.W6_INIT_EURT); // 200
        eurt.mint(TestWallets.W7, TestWallets.W7_INIT_EURT); // 100
        eurt.mint(TestWallets.W8, TestWallets.W8_INIT_EURT); // 1.680
        eurt.mint(TestWallets.W9, TestWallets.W9_INIT_EURT); // 50
        eurt.mint(liquidityHolder, 7_170 * SCALE);           // total EURt = 10.000

        usdt.mint(TestWallets.W1, TestWallets.W1_INIT_USDT); // 1.000
        usdt.mint(TestWallets.W2, TestWallets.W2_INIT_USDT); // 2.000
        usdt.mint(TestWallets.W4, TestWallets.W4_INIT_USDT); // 500
        usdt.mint(TestWallets.W5, TestWallets.W5_INIT_USDT); // 500
        usdt.mint(TestWallets.W6, TestWallets.W6_INIT_USDT); // 500
        usdt.mint(TestWallets.W7, TestWallets.W7_INIT_USDT); // 500
        usdt.mint(buyer2, 2_000 * SCALE);                    // 2.000
        usdt.mint(liquidityHolder, 43_000 * SCALE);          // total USDt = 50.000
        vm.stopPrank();

        // Restaura bloqueio da jurisdição 999 e revoga W4
        vm.startPrank(compliance);
        registry.setJurisdictionAllowed(TestWallets.JURISDICTION_RESTRICTED, false);
        registry.revokeIdentity(TestWallets.W4, "KYC_POLICY_BREACH");
        vm.stopPrank();

        // Avança para o instante de referência T0 = 1_700_000_000
        vm.warp(T0);
    }

    // -------------------------------------------------------------------------
    // Helpers
    // -------------------------------------------------------------------------

    function _createW1Offer(
        uint256 baseAmount,
        uint256 minPrice,
        uint64 expiresAt
    ) internal returns (uint256 offerId) {
        vm.startPrank(TestWallets.W1);
        eurt.approve(address(market), baseAmount);
        offerId = market.createOffer(address(eurt), address(usdt), baseAmount, minPrice, expiresAt);
        vm.stopPrank();
    }

    function _submitBid(
        address buyer,
        uint256 offerId,
        uint256 grossPrice,
        uint64 expiresAt
    ) internal returns (uint256 bidId) {
        (, uint16 buyerFeeBps,,) = market.getFeeConfig();
        uint256 totalEscrowed = grossPrice + ((grossPrice * buyerFeeBps) / market.BPS_DENOMINATOR());

        vm.startPrank(buyer);
        usdt.approve(address(market), totalEscrowed);
        bidId = market.submitBid(offerId, grossPrice, expiresAt);
        vm.stopPrank();
    }

    // -------------------------------------------------------------------------
    // 1. Constructor, Constants & Governance
    // -------------------------------------------------------------------------

    function test_ConstructorInitialStateAndValidations() public {
        (uint16 sFee, uint16 bFee, uint16 pFee, address collector) = market.getFeeConfig();
        assertEq(sFee, 50);
        assertEq(bFee, 50);
        assertEq(pFee, 50);
        assertEq(collector, feeCollector);
        assertTrue(market.hasRole(market.DEFAULT_ADMIN_ROLE(), admin));
        assertTrue(market.hasRole(market.GOVERNANCE_ROLE(), governance));
        assertTrue(market.isPairAllowed(address(eurt), address(usdt)));
        assertFalse(market.isPairAllowed(address(usdt), address(eurt)));
        assertEq(market.BPS_DENOMINATOR(), 10_000);
        assertEq(market.MAX_FEE_BPS(), 1_000);
        assertEq(market.MAX_PENALTY_BPS(), 500);
        assertEq(market.EARLY_EXIT_WINDOW(), 150 days);
        assertEq(market.TOKEN_SCALE(), 1e6);

        // Valida evento emitido no construtor
        vm.expectEmit(true, true, false, true);
        emit ISecondaryMarket.FeeConfigUpdated(50, 50, 50, feeCollector, address(this), T0);
        new SecondaryMarket(1 days, admin, governance, feeCollector, 50, 50, 50);

        // Endereços nulos
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControlDefaultAdminRules.AccessControlInvalidDefaultAdmin.selector,
                address(0)
            )
        );
        new SecondaryMarket(1 days, address(0), governance, feeCollector, 50, 50, 50);

        vm.expectRevert(ISecondaryMarket.InvalidAddress.selector);
        new SecondaryMarket(1 days, admin, address(0), feeCollector, 50, 50, 50);

        vm.expectRevert(ISecondaryMarket.InvalidAddress.selector);
        new SecondaryMarket(1 days, admin, governance, address(0), 50, 50, 50);

        // Taxas acima de MAX_FEE_BPS (1_000)
        vm.expectRevert(
            abi.encodeWithSelector(ISecondaryMarket.InvalidFeeConfiguration.selector, 1_001, 50, 50)
        );
        new SecondaryMarket(1 days, admin, governance, feeCollector, 1_001, 50, 50);

        vm.expectRevert(
            abi.encodeWithSelector(ISecondaryMarket.InvalidFeeConfiguration.selector, 50, 1_001, 50)
        );
        new SecondaryMarket(1 days, admin, governance, feeCollector, 50, 1_001, 50);

        vm.expectRevert(
            abi.encodeWithSelector(ISecondaryMarket.InvalidFeeConfiguration.selector, 50, 50, 1_001)
        );
        new SecondaryMarket(1 days, admin, governance, feeCollector, 50, 50, 1_001);
    }

    function test_GovernanceControlsAndValidations() public {
        bytes32 govRole = market.GOVERNANCE_ROLE();

        // Acesso negado para não-GOVERNANCE_ROLE
        vm.prank(unauthorized);
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector,
                unauthorized,
                govRole
            )
        );
        market.setFeeConfig(50, 50, 50, feeCollector);

        vm.prank(unauthorized);
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector,
                unauthorized,
                govRole
            )
        );
        market.setPairAllowed(address(usdt), address(eurt), true);

        vm.startPrank(governance);

        // setFeeConfig erros
        vm.expectRevert(ISecondaryMarket.InvalidAddress.selector);
        market.setFeeConfig(50, 50, 50, address(0));

        vm.expectRevert(
            abi.encodeWithSelector(ISecondaryMarket.InvalidFeeConfiguration.selector, 1_001, 50, 50)
        );
        market.setFeeConfig(1_001, 50, 50, feeCollector);

        vm.expectRevert(
            abi.encodeWithSelector(ISecondaryMarket.InvalidFeeConfiguration.selector, 50, 1_001, 50)
        );
        market.setFeeConfig(50, 1_001, 50, feeCollector);

        vm.expectRevert(
            abi.encodeWithSelector(ISecondaryMarket.InvalidFeeConfiguration.selector, 50, 50, 1_001)
        );
        market.setFeeConfig(50, 50, 1_001, feeCollector);

        // setFeeConfig válido com evento
        address newCollector = makeAddr("newCollector");
        vm.expectEmit(true, true, false, true);
        emit ISecondaryMarket.FeeConfigUpdated(75, 25, 100, newCollector, governance, T0);
        market.setFeeConfig(75, 25, 100, newCollector);

        (uint16 sFee, uint16 bFee, uint16 pFee, address collector) = market.getFeeConfig();
        assertEq(sFee, 75);
        assertEq(bFee, 25);
        assertEq(pFee, 100);
        assertEq(collector, newCollector);

        // setPairAllowed erros
        vm.expectRevert(ISecondaryMarket.InvalidAddress.selector);
        market.setPairAllowed(address(0), address(usdt), true);

        vm.expectRevert(ISecondaryMarket.InvalidAddress.selector);
        market.setPairAllowed(address(eurt), address(0), true);

        vm.expectRevert(
            abi.encodeWithSelector(ISecondaryMarket.UnsupportedTokenPair.selector, address(eurt), address(eurt))
        );
        market.setPairAllowed(address(eurt), address(eurt), true);

        // setPairAllowed válido com evento
        vm.expectEmit(true, true, true, true);
        emit ISecondaryMarket.PairAllowedUpdated(address(usdt), address(eurt), true, governance);
        market.setPairAllowed(address(usdt), address(eurt), true);
        assertTrue(market.isPairAllowed(address(usdt), address(eurt)));

        vm.stopPrank();
    }

    // -------------------------------------------------------------------------
    // 2. Exemplo Numérico Oficial (30 EURt @ 1,10 USDt, Dia 30, P = 32,34 USDt)
    // -------------------------------------------------------------------------

    function test_OfficialNumericalExample_FullDvPAndExactConservation() public {
        uint256 w1EurtBefore = eurt.balanceOf(TestWallets.W1);
        uint256 w1UsdtBefore = usdt.balanceOf(TestWallets.W1);
        uint256 w2EurtBefore = eurt.balanceOf(TestWallets.W2);
        uint256 w2UsdtBefore = usdt.balanceOf(TestWallets.W2);
        uint256 feeUsdtBefore = usdt.balanceOf(feeCollector);

        // 1) W1 cria oferta (30,000000 EURt entram em escrow; P_min = 31,507538 USDt)
        uint256 offerId;
        {
            uint64 offerExpiresAt = T0 + 7 days;
            vm.startPrank(TestWallets.W1);
            eurt.approve(address(market), 30_000_000);
            vm.expectEmit(true, true, false, true);
            emit ISecondaryMarket.OfferCreated(
                1,
                TestWallets.W1,
                address(eurt),
                address(usdt),
                30_000_000,
                31_507_538,
                offerExpiresAt
            );
            offerId = market.createOffer(
                address(eurt),
                address(usdt),
                30_000_000,
                31_507_538,
                offerExpiresAt
            );
            vm.stopPrank();

            assertEq(offerId, 1);
            assertEq(eurt.balanceOf(address(market)), 30_000_000);
            assertEq(eurt.balanceOf(TestWallets.W1), w1EurtBefore - 30_000_000);

            ISecondaryMarket.Offer memory offer = market.getOffer(offerId);
            assertEq(offer.offerId, 1);
            assertEq(offer.seller, TestWallets.W1);
            assertEq(offer.baseAmount, 30_000_000);
            assertEq(offer.minPrice, 31_507_538);
            assertEq(offer.createdAt, T0);
            assertEq(offer.expiresAt, offerExpiresAt);
            assertEq(uint8(offer.status), uint8(ISecondaryMarket.OfferStatus.OPEN));
        }

        // 2) W2 envia proposta (32,340000 USDt bruto + 0,161700 taxa = 32,501700 USDt em escrow)
        uint256 bidId;
        {
            uint64 bidExpiresAt = T0 + 3 days;
            vm.startPrank(TestWallets.W2);
            usdt.approve(address(market), 32_501_700);
            vm.expectEmit(true, true, true, true);
            emit ISecondaryMarket.BidSubmitted(
                1,
                offerId,
                TestWallets.W2,
                32_340_000,
                161_700,
                bidExpiresAt
            );
            bidId = market.submitBid(offerId, 32_340_000, bidExpiresAt);
            vm.stopPrank();

            assertEq(bidId, 1);
            assertEq(usdt.balanceOf(address(market)), 32_501_700);
            assertEq(usdt.balanceOf(TestWallets.W2), w2UsdtBefore - 32_501_700);

            ISecondaryMarket.Bid memory bid = market.getBid(bidId);
            assertEq(bid.bidId, 1);
            assertEq(bid.offerId, offerId);
            assertEq(bid.buyer, TestWallets.W2);
            assertEq(bid.grossPrice, 32_340_000);
            assertEq(bid.buyerFee, 161_700);
            assertEq(bid.totalEscrowed, 32_501_700);
            assertEq(uint8(bid.status), uint8(ISecondaryMarket.BidStatus.OPEN));
        }

        // 3) W1 aceita proposta -> liquidação atômica DvP
        vm.prank(TestWallets.W1);
        vm.expectEmit(true, true, true, true);
        emit ISecondaryMarket.OfferSettled(
            offerId,
            bidId,
            TestWallets.W1,
            TestWallets.W2,
            30_000_000,
            32_340_000,
            161_700,
            161_700,
            T0
        );
        market.acceptBid(offerId, bidId);

        // 4) Verificação exata de saldos e conservação contábil (zero resíduo no contrato)
        assertEq(eurt.balanceOf(TestWallets.W2), w2EurtBefore + 30_000_000);
        assertEq(usdt.balanceOf(TestWallets.W2), w2UsdtBefore - 32_501_700);
        assertEq(eurt.balanceOf(TestWallets.W1), w1EurtBefore - 30_000_000);
        assertEq(usdt.balanceOf(TestWallets.W1), w1UsdtBefore + 32_178_300);
        assertEq(usdt.balanceOf(feeCollector), feeUsdtBefore + 323_400);
        assertEq(eurt.balanceOf(feeCollector), 0);

        // Contrato SecondaryMarket termina com saldo 0 em ambos os tokens e escrowedBalanceOf zerado
        assertEq(eurt.balanceOf(address(market)), 0);
        assertEq(usdt.balanceOf(address(market)), 0);
        assertEq(market.escrowedBalanceOf(address(eurt), TestWallets.W1), 0);
        assertEq(market.escrowedBalanceOf(address(usdt), TestWallets.W2), 0);

        // Estados terminais gravados
        assertEq(uint8(market.getOffer(offerId).status), uint8(ISecondaryMarket.OfferStatus.SETTLED));
        assertEq(uint8(market.getBid(bidId).status), uint8(ISecondaryMarket.BidStatus.ACCEPTED));
    }

    // -------------------------------------------------------------------------
    // 3. Tabela Temporal & 3 Faixas do Alerta de Proteção ao Vendedor
    // -------------------------------------------------------------------------

    function test_CalculateEarlyExitPenaltyBps_LinearDecayAndClamping() public view {
        // Acima da janela de 150 dias -> limitado a 500 bps
        assertEq(market.calculateEarlyExitPenaltyBps(180 days), 500);
        assertEq(market.calculateEarlyExitPenaltyBps(151 days), 500);

        // Marcos oficiais de docs/03-modelo-economico.md
        assertEq(market.calculateEarlyExitPenaltyBps(150 days), 500); // Dia 30
        assertEq(market.calculateEarlyExitPenaltyBps(75 days), 250);  // Dia 105
        assertEq(market.calculateEarlyExitPenaltyBps(30 days), 100);  // Dia 150
        assertEq(market.calculateEarlyExitPenaltyBps(15 days), 50);   // Dia 165
        assertEq(market.calculateEarlyExitPenaltyBps(0), 0);          // Dia 180
    }

    function test_EvaluateProposalEconomics_FiveTemporalMilestones() public view {
        uint256 q = 30_000_000;
        uint256 s = 1_100_000;
        uint256 probePrice = 32_340_000;

        // Dia 30 (150d restantes)
        ISecondaryMarket.ProposalEconomics memory d30 =
            market.evaluateProposalEconomics(q, s, probePrice, 150 days);
        assertEq(d30.referenceValue, 33_000_000);
        assertEq(d30.earlyExitPenaltyBps, 500);
        assertEq(d30.directRedemptionNet, 31_350_000);
        assertEq(d30.primaryTotalCost, 33_165_000);
        assertEq(d30.sellerFloorPrice, 31_507_538);
        assertEq(d30.buyerCeilingPrice, 33_000_000);
        assertTrue(d30.corridorOpen);

        // Dia 105 (75d restantes)
        ISecondaryMarket.ProposalEconomics memory d105 =
            market.evaluateProposalEconomics(q, s, probePrice, 75 days);
        assertEq(d105.earlyExitPenaltyBps, 250);
        assertEq(d105.directRedemptionNet, 32_175_000);
        assertEq(d105.sellerFloorPrice, 32_336_684);
        assertEq(d105.buyerCeilingPrice, 33_000_000);
        assertTrue(d105.corridorOpen);

        // Dia 150 (30d restantes)
        ISecondaryMarket.ProposalEconomics memory d150 =
            market.evaluateProposalEconomics(q, s, probePrice, 30 days);
        assertEq(d150.earlyExitPenaltyBps, 100);
        assertEq(d150.directRedemptionNet, 32_670_000);
        assertEq(d150.sellerFloorPrice, 32_834_171);
        assertEq(d150.buyerCeilingPrice, 33_000_000);
        assertTrue(d150.corridorOpen);

        // Dia 165 (15d restantes — convergência exata em 33_000_000)
        ISecondaryMarket.ProposalEconomics memory d165 =
            market.evaluateProposalEconomics(q, s, 33_000_000, 15 days);
        assertEq(d165.earlyExitPenaltyBps, 50);
        assertEq(d165.directRedemptionNet, 32_835_000);
        assertEq(d165.sellerFloorPrice, 33_000_000);
        assertEq(d165.buyerCeilingPrice, 33_000_000);
        assertTrue(d165.corridorOpen);
        assertEq(uint8(d165.priceBand), uint8(ISecondaryMarket.PriceBand.CORREDOR_GANHA_GANHA));
        assertEq(d165.sellerGainVsDirect, 0);
        assertEq(d165.buyerGainVsPrimary, 0);

        // Dia 180 (0d restantes — corredor fechado / invertido)
        ISecondaryMarket.ProposalEconomics memory d180 =
            market.evaluateProposalEconomics(q, s, probePrice, 0);
        assertEq(d180.earlyExitPenaltyBps, 0);
        assertEq(d180.directRedemptionNet, 33_000_000);
        assertEq(d180.sellerFloorPrice, 33_165_830);
        assertEq(d180.buyerCeilingPrice, 33_000_000);
        assertFalse(d180.corridorOpen);
    }

    function test_EvaluateProposalEconomics_ThreeBandsDay30() public view {
        uint256 q = 30_000_000;
        uint256 s = 1_100_000;

        // Faixa 0: ABAIXO_DO_PISO (31,400000 USDt)
        ISecondaryMarket.ProposalEconomics memory low =
            market.evaluateProposalEconomics(q, s, 31_400_000, 150 days);
        assertEq(uint8(low.priceBand), uint8(ISecondaryMarket.PriceBand.ABAIXO_DO_PISO));
        assertEq(low.sellerFee, 157_000);
        assertEq(low.sellerNetProceeds, 31_243_000);
        assertEq(low.sellerGainVsDirect, -107_000);

        // Faixa 1: CORREDOR_GANHA_GANHA (32,340000 USDt)
        ISecondaryMarket.ProposalEconomics memory mid =
            market.evaluateProposalEconomics(q, s, 32_340_000, 150 days);
        assertEq(uint8(mid.priceBand), uint8(ISecondaryMarket.PriceBand.CORREDOR_GANHA_GANHA));
        assertEq(mid.sellerFee, 161_700);
        assertEq(mid.buyerFee, 161_700);
        assertEq(mid.platformTotalFee, 323_400);
        assertEq(mid.sellerNetProceeds, 32_178_300);
        assertEq(mid.buyerTotalOutlay, 32_501_700);
        assertEq(mid.sellerGainVsDirect, 828_300);
        assertEq(mid.buyerGainVsPrimary, 663_300);

        // Faixa 2: ACIMA_DO_TETO (33,300000 USDt)
        ISecondaryMarket.ProposalEconomics memory high =
            market.evaluateProposalEconomics(q, s, 33_300_000, 150 days);
        assertEq(uint8(high.priceBand), uint8(ISecondaryMarket.PriceBand.ACIMA_DO_TETO));
        assertEq(high.buyerFee, 166_500);
        assertEq(high.buyerTotalOutlay, 33_466_500);
        assertEq(high.buyerGainVsPrimary, -301_500);
    }

    function test_EvaluateProposalEconomics_InvertedCorridorPrecedenceDay180() public view {
        uint256 q = 30_000_000;
        uint256 s = 1_100_000;

        // No Dia 180: sellerFloorPrice = 33_165_830 > buyerCeilingPrice = 33_000_000
        // 33_000_000 < sellerFloorPrice -> prioridade absoluta para ABAIXO_DO_PISO (proteção ao vendedor)
        ISecondaryMarket.ProposalEconomics memory atRef =
            market.evaluateProposalEconomics(q, s, 33_000_000, 0);
        assertFalse(atRef.corridorOpen);
        assertEq(uint8(atRef.priceBand), uint8(ISecondaryMarket.PriceBand.ABAIXO_DO_PISO));
        assertLt(atRef.sellerGainVsDirect, 0);

        // 33_200_000 >= sellerFloorPrice e > buyerCeilingPrice -> ACIMA_DO_TETO (aviso ao comprador)
        ISecondaryMarket.ProposalEconomics memory aboveFloor =
            market.evaluateProposalEconomics(q, s, 33_200_000, 0);
        assertFalse(aboveFloor.corridorOpen);
        assertEq(uint8(aboveFloor.priceBand), uint8(ISecondaryMarket.PriceBand.ACIMA_DO_TETO));
        assertGt(aboveFloor.sellerGainVsDirect, 0);
        assertLt(aboveFloor.buyerGainVsPrimary, 0);
    }

    function test_EvaluateProposalEconomics_AsymmetricFeesGeneralFormula() public {
        // primaryFeeBps (200 bps = 2,00%) != buyerFeeBps (100 bps = 1,00%)
        vm.prank(governance);
        market.setFeeConfig(50, 100, 200, feeCollector);

        uint256 q = 30_000_000;
        uint256 s = 1_100_000;
        // referenceValue = 33_000_000
        // primaryTotalCost = 33_000_000 + (33_000_000 * 200 / 10_000) = 33_660_000
        // buyerCeilingPrice = floor(33_660_000 * 10_000 / 10_100) = 33_326_732
        uint256 expectedPrimaryCost = 33_660_000;
        uint256 expectedBuyerCeiling = 33_326_732;

        ISecondaryMarket.ProposalEconomics memory atCeiling =
            market.evaluateProposalEconomics(q, s, expectedBuyerCeiling, 150 days);
        assertEq(atCeiling.primaryTotalCost, expectedPrimaryCost);
        assertEq(atCeiling.buyerCeilingPrice, expectedBuyerCeiling);
        assertEq(uint8(atCeiling.priceBand), uint8(ISecondaryMarket.PriceBand.CORREDOR_GANHA_GANHA));
        assertGe(atCeiling.buyerGainVsPrimary, 0);

        ISecondaryMarket.ProposalEconomics memory aboveCeiling =
            market.evaluateProposalEconomics(q, s, expectedBuyerCeiling + 1, 150 days);
        assertEq(uint8(aboveCeiling.priceBand), uint8(ISecondaryMarket.PriceBand.ACIMA_DO_TETO));
    }

    function test_EvaluateProposalEconomics_RevertsOnZeroInputs() public {
        vm.expectRevert(ISecondaryMarket.ZeroAmount.selector);
        market.evaluateProposalEconomics(0, 1_100_000, 32_340_000, 150 days);

        vm.expectRevert(ISecondaryMarket.ZeroAmount.selector);
        market.evaluateProposalEconomics(30_000_000, 0, 32_340_000, 150 days);

        vm.expectRevert(ISecondaryMarket.ZeroAmount.selector);
        market.evaluateProposalEconomics(30_000_000, 1_100_000, 0, 150 days);
    }

    // -------------------------------------------------------------------------
    // 4. Revogação, Expiração, Carência e Concentração Entre Oferta e Aceite
    // -------------------------------------------------------------------------

    function test_Revalidation_CaseA_BuyerRevokedBeforeAccept_AndSafeRefund() public {
        uint256 baseAmount = 20 * SCALE;
        uint256 grossPrice = 21_500_000; // 21,50 USDt
        uint256 w2UsdtBefore = usdt.balanceOf(TestWallets.W2);
        uint256 w1EurtBefore = eurt.balanceOf(TestWallets.W1);

        uint256 offerId = _createW1Offer(baseAmount, 20 * SCALE, T0 + 7 days);
        uint256 bidId = _submitBid(TestWallets.W2, offerId, grossPrice, T0 + 3 days);
        uint256 escrowed = market.getBid(bidId).totalEscrowed;

        // COMPLIANCE_ROLE revoga W2 entre submitBid e acceptBid
        vm.prank(compliance);
        registry.revokeIdentity(TestWallets.W2, "SANCTIONS_MATCH");

        // acceptBid DEVE reverter com RecipientRevoked(W2) e manter saldos intactos
        vm.prank(TestWallets.W1);
        vm.expectRevert(
            abi.encodeWithSelector(IComplianceEngine.RecipientRevoked.selector, TestWallets.W2)
        );
        market.acceptBid(offerId, bidId);

        assertEq(eurt.balanceOf(address(market)), baseAmount);
        assertEq(usdt.balanceOf(address(market)), escrowed);
        assertEq(uint8(market.getOffer(offerId).status), uint8(ISecondaryMarket.OfferStatus.OPEN));
        assertEq(uint8(market.getBid(bidId).status), uint8(ISecondaryMarket.BidStatus.OPEN));

        // Mesmo revogada, W2 recupera integralmente seus USDt via cancelBid (sem fundos presos!)
        vm.prank(TestWallets.W2);
        market.cancelBid(bidId);
        assertEq(usdt.balanceOf(TestWallets.W2), w2UsdtBefore);
        assertEq(usdt.balanceOf(address(market)), 0);

        // E W1 cancela a oferta recuperando seus 20 EURt
        vm.prank(TestWallets.W1);
        market.cancelOffer(offerId);
        assertEq(eurt.balanceOf(TestWallets.W1), w1EurtBefore);
        assertEq(eurt.balanceOf(address(market)), 0);
    }

    function test_Revalidation_CaseA_BuyerRevoked_RefundViaRejectAndThirdPartyRefundBid() public {
        uint256 offerId = _createW1Offer(20 * SCALE, 20 * SCALE, T0 + 7 days);
        uint256 w2UsdtBefore = usdt.balanceOf(TestWallets.W2);
        uint256 bidId = _submitBid(TestWallets.W2, offerId, 21_500_000, T0 + 3 days);

        vm.prank(compliance);
        registry.revokeIdentity(TestWallets.W2, "AML_HOLD");

        // Vendedor rejeita a proposta (não faz push) e um terceiro dispara refundBid -> devolve a W2 sem travar
        vm.prank(TestWallets.W1);
        market.rejectBid(bidId);

        vm.prank(keeper);
        market.refundBid(bidId);

        assertEq(usdt.balanceOf(TestWallets.W2), w2UsdtBefore);
        assertEq(usdt.balanceOf(address(market)), 0);
    }

    function test_Revalidation_CaseB_BuyerKycExpiredBeforeAccept_AndSafeRefund() public {
        // Ajusta KYC de W2 para vencer em T0 + 2 dias
        uint64 w2Expiry = T0 + 2 days;
        vm.prank(compliance);
        registry.renewKyc(TestWallets.W2, w2Expiry);

        uint256 w2UsdtBefore = usdt.balanceOf(TestWallets.W2);
        uint256 offerId = _createW1Offer(20 * SCALE, 20 * SCALE, T0 + 7 days);
        uint256 bidId = _submitBid(TestWallets.W2, offerId, 21_500_000, T0 + 5 days);

        // Avança o tempo além do vencimento do KYC de W2 (oferta e bid ainda abertos)
        vm.warp(w2Expiry + 1 hours);

        vm.prank(TestWallets.W1);
        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.RecipientKycExpired.selector,
                TestWallets.W2,
                w2Expiry,
                uint64(1 hours)
            )
        );
        market.acceptBid(offerId, bidId);

        // Mesmo com KYC expirado, W2 recupera seus USDt via cancelBid sem fundos presos
        vm.prank(TestWallets.W2);
        market.cancelBid(bidId);
        assertEq(usdt.balanceOf(TestWallets.W2), w2UsdtBefore);
        assertEq(usdt.balanceOf(address(market)), 0);
    }

    function test_Revalidation_CaseC_SellerRevokedBeforeAccept_AndSafeCancelOffer() public {
        uint256 w1EurtBefore = eurt.balanceOf(TestWallets.W1);
        uint256 w2UsdtBefore = usdt.balanceOf(TestWallets.W2);

        uint256 offerId = _createW1Offer(20 * SCALE, 20 * SCALE, T0 + 7 days);
        uint256 bidId = _submitBid(TestWallets.W2, offerId, 21_500_000, T0 + 3 days);

        // W1 é revogado antes do aceite
        vm.prank(compliance);
        registry.revokeIdentity(TestWallets.W1, "SELLER_REVOKED");

        vm.prank(TestWallets.W1);
        vm.expectRevert(
            abi.encodeWithSelector(IComplianceEngine.SenderRevoked.selector, TestWallets.W1)
        );
        market.acceptBid(offerId, bidId);

        // W1 consegue cancelar a oferta e recuperar os 20 EURt (isEscrowContract[market] == true)
        vm.prank(TestWallets.W1);
        market.cancelOffer(offerId);
        assertEq(eurt.balanceOf(TestWallets.W1), w1EurtBefore);
        assertEq(eurt.balanceOf(address(market)), 0);

        // W2 recupera os USDt via refundBid porque a oferta já foi CANCELLED
        vm.prank(TestWallets.W2);
        market.refundBid(bidId);
        assertEq(usdt.balanceOf(TestWallets.W2), w2UsdtBefore);
        assertEq(usdt.balanceOf(address(market)), 0);
        assertEq(uint8(market.getBid(bidId).status), uint8(ISecondaryMarket.BidStatus.REJECTED));
    }

    function test_Revalidation_CaseC_SellerLockupBeforeAccept_AndSafeCancelOffer() public {
        uint256 w1EurtBefore = eurt.balanceOf(TestWallets.W1);
        uint256 offerId = _createW1Offer(20 * SCALE, 20 * SCALE, T0 + 7 days);
        uint256 bidId = _submitBid(TestWallets.W2, offerId, 21_500_000, T0 + 3 days);

        // W1 recebe carência antes do aceite
        uint64 newLockup = T0 + 5 days;
        vm.prank(compliance);
        registry.setLockup(TestWallets.W1, newLockup);

        vm.prank(TestWallets.W1);
        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.SenderLockupActive.selector,
                TestWallets.W1,
                newLockup,
                uint64(5 days)
            )
        );
        market.acceptBid(offerId, bidId);

        // W1 ainda pode cancelar e reaver seus 20 EURt sem fundos presos
        vm.prank(TestWallets.W1);
        market.cancelOffer(offerId);
        assertEq(eurt.balanceOf(TestWallets.W1), w1EurtBefore);
    }

    function test_Revalidation_CaseD_BuyerConcentrationExceededBeforeAccept() public {
        uint256 offerId = _createW1Offer(20 * SCALE, 20 * SCALE, T0 + 7 days);
        uint256 bidId = _submitBid(TestWallets.W2, offerId, 21_500_000, T0 + 3 days);

        // W2 começa com 100 EURt (teto 20% de 10.000 = 2.000 EURt).
        // Adquire +1.890 EURt por fora -> saldo 1.990 EURt. Comprar +20 -> 2.010 > 2.000!
        vm.prank(liquidityHolder);
        assertTrue(eurt.transfer(TestWallets.W2, 1_890 * SCALE));
        assertEq(eurt.balanceOf(TestWallets.W2), 1_990 * SCALE);

        vm.prank(TestWallets.W1);
        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.ConcentrationLimitExceeded.selector,
                TestWallets.W2,
                2_010 * SCALE,
                2_000 * SCALE,
                10 * SCALE
            )
        );
        market.acceptBid(offerId, bidId);

        // Saldos e estados inalterados
        assertEq(eurt.balanceOf(TestWallets.W2), 1_990 * SCALE);
        assertEq(uint8(market.getOffer(offerId).status), uint8(ISecondaryMarket.OfferStatus.OPEN));
        assertEq(uint8(market.getBid(bidId).status), uint8(ISecondaryMarket.BidStatus.OPEN));
    }

    // -------------------------------------------------------------------------
    // 5. Concorrência, Liquidação Dupla, Propostas Concorrentes e Expiração
    // -------------------------------------------------------------------------

    function test_Concurrency_DoubleAcceptBidRevertsAndPreservesSupply() public {
        uint256 eurtSupplyBefore = eurt.totalSupply();
        uint256 usdtSupplyBefore = usdt.totalSupply();

        uint256 offerId = _createW1Offer(30 * SCALE, 31_000_000, T0 + 7 days);
        uint256 bidId = _submitBid(TestWallets.W2, offerId, 32_340_000, T0 + 3 days);

        vm.prank(TestWallets.W1);
        market.acceptBid(offerId, bidId);

        // 2ª chamada concorrente reverte com OfferNotOpen(offerId, SETTLED)
        vm.prank(TestWallets.W1);
        vm.expectRevert(
            abi.encodeWithSelector(
                ISecondaryMarket.OfferNotOpen.selector,
                offerId,
                ISecondaryMarket.OfferStatus.SETTLED
            )
        );
        market.acceptBid(offerId, bidId);

        assertEq(eurt.totalSupply(), eurtSupplyBefore);
        assertEq(usdt.totalSupply(), usdtSupplyBefore);
        assertEq(eurt.balanceOf(address(market)), 0);
        assertEq(usdt.balanceOf(address(market)), 0);
    }

    function test_Concurrency_CompetingBids_LoserRefundsExactlyOnce() public {
        uint256 buyer2UsdtBefore = usdt.balanceOf(buyer2);

        uint256 offerId = _createW1Offer(30 * SCALE, 31_000_000, T0 + 7 days);
        uint256 bid1 = _submitBid(TestWallets.W2, offerId, 32_340_000, T0 + 3 days);
        uint256 bid2 = _submitBid(buyer2, offerId, 32_500_000, T0 + 3 days);

        uint256 bid2Escrowed = market.getBid(bid2).totalEscrowed;

        // Enquanto oferta e bid2 estão abertos e vigentes, refundBid(bid2) reverte
        vm.prank(buyer2);
        vm.expectRevert(
            abi.encodeWithSelector(
                ISecondaryMarket.BidNotOpen.selector,
                bid2,
                ISecondaryMarket.BidStatus.OPEN
            )
        );
        market.refundBid(bid2);

        // Vendedor liquida bid1
        vm.prank(TestWallets.W1);
        market.acceptBid(offerId, bid1);

        // Tentar liquidar bid2 na mesma oferta reverte com OfferNotOpen
        vm.prank(TestWallets.W1);
        vm.expectRevert(
            abi.encodeWithSelector(
                ISecondaryMarket.OfferNotOpen.selector,
                offerId,
                ISecondaryMarket.OfferStatus.SETTLED
            )
        );
        market.acceptBid(offerId, bid2);

        // Dono de bid2 (ou keeper) recupera exatamente bid2.totalEscrowed
        vm.expectEmit(true, true, true, true);
        emit ISecondaryMarket.BidRefunded(bid2, offerId, buyer2, bid2Escrowed, T0);
        vm.prank(buyer2);
        market.refundBid(bid2);

        assertEq(usdt.balanceOf(buyer2), buyer2UsdtBefore);
        assertEq(usdt.balanceOf(address(market)), 0);
        assertEq(uint8(market.getBid(bid2).status), uint8(ISecondaryMarket.BidStatus.REJECTED));
        // totalEscrowed preservado para consulta histórica
        assertEq(market.getBid(bid2).totalEscrowed, bid2Escrowed);

        // 2ª tentativa de refundBid(bid2) reverte (sem saque duplo!)
        vm.prank(buyer2);
        vm.expectRevert(
            abi.encodeWithSelector(
                ISecondaryMarket.BidNotOpen.selector,
                bid2,
                ISecondaryMarket.BidStatus.REJECTED
            )
        );
        market.refundBid(bid2);

        // refundBid em bid1 já aceita também reverte
        vm.prank(TestWallets.W2);
        vm.expectRevert(
            abi.encodeWithSelector(
                ISecondaryMarket.BidNotOpen.selector,
                bid1,
                ISecondaryMarket.BidStatus.ACCEPTED
            )
        );
        market.refundBid(bid1);
    }

    function test_Lifecycle_RejectBidFollowedBySingleRefund() public {
        uint256 w2UsdtBefore = usdt.balanceOf(TestWallets.W2);
        uint256 offerId = _createW1Offer(20 * SCALE, 20 * SCALE, T0 + 7 days);
        uint256 bidId = _submitBid(TestWallets.W2, offerId, 21_500_000, T0 + 3 days);
        uint256 escrowed = market.getBid(bidId).totalEscrowed;

        // Vendedor rejeita sem push transfer
        vm.expectEmit(true, true, true, true);
        emit ISecondaryMarket.BidRejected(bidId, offerId, TestWallets.W2, T0);
        vm.prank(TestWallets.W1);
        market.rejectBid(bidId);

        assertEq(uint8(market.getBid(bidId).status), uint8(ISecondaryMarket.BidStatus.REJECTED));
        assertEq(usdt.balanceOf(address(market)), escrowed);

        // Comprador recupera via refundBid único
        vm.expectEmit(true, true, true, true);
        emit ISecondaryMarket.BidRefunded(bidId, offerId, TestWallets.W2, escrowed, T0);
        vm.prank(TestWallets.W2);
        market.refundBid(bidId);

        assertEq(usdt.balanceOf(TestWallets.W2), w2UsdtBefore);
        assertEq(usdt.balanceOf(address(market)), 0);

        // 2º refundBid reverte
        vm.prank(TestWallets.W2);
        vm.expectRevert(
            abi.encodeWithSelector(
                ISecondaryMarket.BidNotOpen.selector,
                bidId,
                ISecondaryMarket.BidStatus.REJECTED
            )
        );
        market.refundBid(bidId);
    }

    function test_Lifecycle_ExpireOfferAndBlockSubsequentAccept() public {
        uint64 offerExpiresAt = T0 + 5 days;
        uint256 w1EurtBefore = eurt.balanceOf(TestWallets.W1);
        uint256 w2UsdtBefore = usdt.balanceOf(TestWallets.W2);

        uint256 offerId = _createW1Offer(25 * SCALE, 25 * SCALE, offerExpiresAt);
        uint256 bidId = _submitBid(TestWallets.W2, offerId, 26_000_000, T0 + 6 days);

        // Antes do vencimento -> OfferNotYetExpired
        vm.warp(offerExpiresAt - 1);
        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(
                ISecondaryMarket.OfferNotYetExpired.selector,
                offerId,
                offerExpiresAt
            )
        );
        market.expireOffer(offerId);

        // No instante exato block.timestamp == offer.expiresAt -> expireOffer devolve EURt
        vm.warp(offerExpiresAt);
        vm.expectEmit(true, true, false, true);
        emit ISecondaryMarket.OfferExpiredEvent(offerId, TestWallets.W1, offerExpiresAt);
        vm.prank(keeper);
        market.expireOffer(offerId);

        assertEq(eurt.balanceOf(TestWallets.W1), w1EurtBefore);
        assertEq(eurt.balanceOf(address(market)), 0);
        assertEq(uint8(market.getOffer(offerId).status), uint8(ISecondaryMarket.OfferStatus.EXPIRED));

        // acceptBid após expireOffer reverte com OfferNotOpen
        vm.prank(TestWallets.W1);
        vm.expectRevert(
            abi.encodeWithSelector(
                ISecondaryMarket.OfferNotOpen.selector,
                offerId,
                ISecondaryMarket.OfferStatus.EXPIRED
            )
        );
        market.acceptBid(offerId, bidId);

        // Comprador recupera USDt da proposta vinculada à oferta expirada
        vm.prank(keeper);
        market.refundBid(bidId);
        assertEq(usdt.balanceOf(TestWallets.W2), w2UsdtBefore);
        assertEq(usdt.balanceOf(address(market)), 0);
    }

    function test_Lifecycle_AcceptAtExactOfferOrBidExpirationReverts() public {
        uint64 offerExpiresAt = T0 + 5 days;
        uint64 bidExpiresAt = T0 + 2 days;

        uint256 offerId = _createW1Offer(20 * SCALE, 20 * SCALE, offerExpiresAt);
        uint256 bidId = _submitBid(TestWallets.W2, offerId, 21_000_000, bidExpiresAt);

        // Caso 1: block.timestamp == bid.expiresAt (oferta ainda vigente) -> BidExpired
        vm.warp(bidExpiresAt);
        vm.prank(TestWallets.W1);
        vm.expectRevert(
            abi.encodeWithSelector(ISecondaryMarket.BidExpired.selector, bidId, bidExpiresAt)
        );
        market.acceptBid(offerId, bidId);

        // refundBid marca a proposta vencida como EXPIRED e devolve USDt
        uint256 w2UsdtBeforeRefund = usdt.balanceOf(TestWallets.W2);
        uint256 bidEscrowed = market.getBid(bidId).totalEscrowed;
        vm.prank(keeper);
        market.refundBid(bidId);
        assertEq(uint8(market.getBid(bidId).status), uint8(ISecondaryMarket.BidStatus.EXPIRED));
        assertEq(usdt.balanceOf(TestWallets.W2), w2UsdtBeforeRefund + bidEscrowed);

        // Caso 2: nova proposta com validade maior, mas block.timestamp == offer.expiresAt -> OfferExpired
        uint256 bid2 = _submitBid(buyer2, offerId, 21_500_000, offerExpiresAt + 1 days);
        vm.warp(offerExpiresAt);

        vm.prank(TestWallets.W1);
        vm.expectRevert(
            abi.encodeWithSelector(ISecondaryMarket.OfferExpired.selector, offerId, offerExpiresAt)
        );
        market.acceptBid(offerId, bid2);

        // submitBid em oferta já vencida também reverte com OfferExpired
        vm.prank(TestWallets.W2);
        vm.expectRevert(
            abi.encodeWithSelector(ISecondaryMarket.OfferExpired.selector, offerId, offerExpiresAt)
        );
        market.submitBid(offerId, 21_500_000, offerExpiresAt + 2 days);
    }

    // -------------------------------------------------------------------------
    // 6. Upgrade Dinâmico do Motor de Compliance + Snapshot de Taxa
    // -------------------------------------------------------------------------

    function test_DynamicComplianceEngineUpgradeBetweenBidAndAccept() public {
        uint256 offerId = _createW1Offer(20 * SCALE, 20 * SCALE, T0 + 7 days);
        uint256 bidId = _submitBid(TestWallets.W2, offerId, 21_500_000, T0 + 3 days);

        // Governança implanta ComplianceEngine v2 mais restritivo: teto de 1,00% (100 bps = 100 EURt)
        // Como W2 já possui 100 EURt, receber +20 EURt -> 120 > 100 deve bloquear na v2!
        ComplianceEngine engineV2 = new ComplianceEngine(1 days, admin, governance, address(registry), 100);
        vm.startPrank(governance);
        engineV2.setSystemExempt(address(market), true, "MARKET_V2");
        engineV2.setSystemExempt(feeCollector, true, "COLLECTOR_V2");
        engineV2.setEscrowContract(address(market), true, "MARKET_ESCROW_V2");
        eurt.setComplianceEngine(address(engineV2), "TIGHTEN_CAP_TO_1_PCT");
        vm.stopPrank();

        // SecondaryMarket consulta eurt.complianceEngine() dinamicamente e aplica a v2!
        vm.prank(TestWallets.W1);
        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.ConcentrationLimitExceeded.selector,
                TestWallets.W2,
                120 * SCALE,
                100 * SCALE,
                0
            )
        );
        market.acceptBid(offerId, bidId);
    }

    function test_BuyerFeeSnapshotBetweenBidAndAccept_ExactZeroResidual() public {
        uint256 baseAmount = 30_000_000;
        uint256 grossPrice = 32_340_000;

        uint256 w1UsdtBefore = usdt.balanceOf(TestWallets.W1);
        uint256 w2UsdtBefore = usdt.balanceOf(TestWallets.W2);
        uint256 feeUsdtBefore = usdt.balanceOf(feeCollector);

        uint256 offerId = _createW1Offer(baseAmount, 31_000_000, T0 + 7 days);
        // Com buyerFeeBps == 50 -> buyerFee snapshotted = 161_700, totalEscrowed = 32_501_700
        uint256 bidId = _submitBid(TestWallets.W2, offerId, grossPrice, T0 + 3 days);
        assertEq(market.getBid(bidId).buyerFee, 161_700);
        assertEq(market.getBid(bidId).totalEscrowed, 32_501_700);

        // Governança altera sellerFeeBps para 100 bps (1,00%) e buyerFeeBps para 300 bps (3,00%)
        vm.prank(governance);
        market.setFeeConfig(100, 300, 50, feeCollector);

        // Aceite usa buyerFee snapshotted (161_700) e sellerFee vigente (323_400)
        uint256 expectedSellerFee = 323_400; // 1,00% de 32_340_000
        uint256 expectedBuyerFee = 161_700;  // snapshot de 0,50%
        uint256 expectedSellerNet = grossPrice - expectedSellerFee; // 32_016_600
        uint256 expectedPlatformFee = expectedSellerFee + expectedBuyerFee; // 485_100
        assertEq(expectedSellerNet + expectedPlatformFee, 32_501_700);

        vm.prank(TestWallets.W1);
        market.acceptBid(offerId, bidId);

        assertEq(usdt.balanceOf(TestWallets.W1), w1UsdtBefore + expectedSellerNet);
        assertEq(usdt.balanceOf(TestWallets.W2), w2UsdtBefore - 32_501_700);
        assertEq(usdt.balanceOf(feeCollector), feeUsdtBefore + expectedPlatformFee);
        // Saldo residual estritamente 0 em ambos os tokens
        assertEq(eurt.balanceOf(address(market)), 0);
        assertEq(usdt.balanceOf(address(market)), 0);
    }

    function test_ZeroFeeConfig_SettlesCleanlyWithoutZeroTransferRevert() public {
        vm.prank(governance);
        market.setFeeConfig(0, 0, 0, feeCollector);

        uint256 w1UsdtBefore = usdt.balanceOf(TestWallets.W1);
        uint256 w2UsdtBefore = usdt.balanceOf(TestWallets.W2);

        uint256 offerId = _createW1Offer(10 * SCALE, 10 * SCALE, T0 + 7 days);
        uint256 bidId = _submitBid(TestWallets.W2, offerId, 11 * SCALE, T0 + 3 days);

        vm.prank(TestWallets.W1);
        market.acceptBid(offerId, bidId);

        assertEq(usdt.balanceOf(TestWallets.W1), w1UsdtBefore + 11 * SCALE);
        assertEq(usdt.balanceOf(TestWallets.W2), w2UsdtBefore - 11 * SCALE);
        assertEq(usdt.balanceOf(feeCollector), 0);
        assertEq(usdt.balanceOf(address(market)), 0);
        assertEq(eurt.balanceOf(address(market)), 0);
    }

    // -------------------------------------------------------------------------
    // 7. Validações de Segurança e Demais Custom Errors
    // -------------------------------------------------------------------------

    function test_SecurityValidations_AllRemainingErrors() public {
        // UnsupportedTokenPair (par reverso não autorizado e mesmo token)
        vm.startPrank(TestWallets.W1);
        vm.expectRevert(
            abi.encodeWithSelector(
                ISecondaryMarket.UnsupportedTokenPair.selector,
                address(usdt),
                address(eurt)
            )
        );
        market.createOffer(address(usdt), address(eurt), 10 * SCALE, 10 * SCALE, T0 + 1 days);

        vm.expectRevert(
            abi.encodeWithSelector(
                ISecondaryMarket.UnsupportedTokenPair.selector,
                address(eurt),
                address(eurt)
            )
        );
        market.createOffer(address(eurt), address(eurt), 10 * SCALE, 10 * SCALE, T0 + 1 days);

        // ZeroAmount em createOffer
        vm.expectRevert(ISecondaryMarket.ZeroAmount.selector);
        market.createOffer(address(eurt), address(usdt), 0, 10 * SCALE, T0 + 1 days);

        // InvalidExpiration em createOffer (<= block.timestamp)
        vm.expectRevert(abi.encodeWithSelector(ISecondaryMarket.InvalidExpiration.selector, T0));
        market.createOffer(address(eurt), address(usdt), 10 * SCALE, 10 * SCALE, T0);
        vm.stopPrank();

        // OfferNotFound / BidNotFound
        vm.expectRevert(abi.encodeWithSelector(ISecondaryMarket.OfferNotFound.selector, 999));
        market.cancelOffer(999);

        vm.expectRevert(abi.encodeWithSelector(ISecondaryMarket.OfferNotFound.selector, 999));
        market.expireOffer(999);

        vm.expectRevert(abi.encodeWithSelector(ISecondaryMarket.OfferNotFound.selector, 999));
        market.submitBid(999, 10 * SCALE, T0 + 1 days);

        vm.expectRevert(abi.encodeWithSelector(ISecondaryMarket.OfferNotFound.selector, 999));
        market.acceptBid(999, 1);

        vm.expectRevert(abi.encodeWithSelector(ISecondaryMarket.BidNotFound.selector, 999));
        market.cancelBid(999);

        vm.expectRevert(abi.encodeWithSelector(ISecondaryMarket.BidNotFound.selector, 999));
        market.rejectBid(999);

        vm.expectRevert(abi.encodeWithSelector(ISecondaryMarket.BidNotFound.selector, 999));
        market.refundBid(999);

        // Cria 2 ofertas válidas para testar SelfTrade, BidBelowMinPrice, BidMismatchOffer, Unauthorized
        uint256 offer1 = _createW1Offer(10 * SCALE, 10_500_000, T0 + 7 days);
        uint256 offer2 = _createW1Offer(10 * SCALE, 10_500_000, T0 + 7 days);

        // SelfTradeNotAllowed
        vm.prank(TestWallets.W1);
        vm.expectRevert(
            abi.encodeWithSelector(ISecondaryMarket.SelfTradeNotAllowed.selector, TestWallets.W1)
        );
        market.submitBid(offer1, 11 * SCALE, T0 + 2 days);

        // ZeroAmount em submitBid
        vm.prank(TestWallets.W2);
        vm.expectRevert(ISecondaryMarket.ZeroAmount.selector);
        market.submitBid(offer1, 0, T0 + 2 days);

        // BidBelowMinPrice
        vm.prank(TestWallets.W2);
        vm.expectRevert(
            abi.encodeWithSelector(ISecondaryMarket.BidBelowMinPrice.selector, 10_499_999, 10_500_000)
        );
        market.submitBid(offer1, 10_499_999, T0 + 2 days);

        // InvalidExpiration em submitBid
        vm.prank(TestWallets.W2);
        vm.expectRevert(abi.encodeWithSelector(ISecondaryMarket.InvalidExpiration.selector, T0));
        market.submitBid(offer1, 11 * SCALE, T0);

        // Cria bid vinculada à offer2
        uint256 bidOnOffer2 = _submitBid(TestWallets.W2, offer2, 11 * SCALE, T0 + 2 days);

        // BidNotFound em acceptBid
        vm.prank(TestWallets.W1);
        vm.expectRevert(abi.encodeWithSelector(ISecondaryMarket.BidNotFound.selector, 999));
        market.acceptBid(offer1, 999);

        // BidMismatchOffer
        vm.prank(TestWallets.W1);
        vm.expectRevert(
            abi.encodeWithSelector(ISecondaryMarket.BidMismatchOffer.selector, bidOnOffer2, offer1, offer2)
        );
        market.acceptBid(offer1, bidOnOffer2);

        // UnauthorizedMarketAction em cancelOffer, rejectBid, acceptBid e cancelBid
        vm.prank(unauthorized);
        vm.expectRevert(
            abi.encodeWithSelector(
                ISecondaryMarket.UnauthorizedMarketAction.selector,
                unauthorized,
                TestWallets.W1
            )
        );
        market.cancelOffer(offer1);

        vm.prank(unauthorized);
        vm.expectRevert(
            abi.encodeWithSelector(
                ISecondaryMarket.UnauthorizedMarketAction.selector,
                unauthorized,
                TestWallets.W1
            )
        );
        market.rejectBid(bidOnOffer2);

        vm.prank(unauthorized);
        vm.expectRevert(
            abi.encodeWithSelector(
                ISecondaryMarket.UnauthorizedMarketAction.selector,
                unauthorized,
                TestWallets.W1
            )
        );
        market.acceptBid(offer2, bidOnOffer2);

        vm.prank(unauthorized);
        vm.expectRevert(
            abi.encodeWithSelector(
                ISecondaryMarket.UnauthorizedMarketAction.selector,
                unauthorized,
                TestWallets.W2
            )
        );
        market.cancelBid(bidOnOffer2);
    }

    function test_ComplianceEnforcedOnEntry_CreateOfferAndSubmitBid() public {
        // W6 (em carência) não consegue criar oferta de EURt
        vm.startPrank(TestWallets.W6);
        eurt.approve(address(market), 10 * SCALE);
        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.SenderLockupActive.selector,
                TestWallets.W6,
                T0 + 12 days + 4 hours,
                uint64(12 days + 4 hours)
            )
        );
        market.createOffer(address(eurt), address(usdt), 10 * SCALE, 10 * SCALE, T0 + 7 days);
        vm.stopPrank();

        // W4 (revogada) e W7 (jurisdição 999) não conseguem enviar proposta em oferta aberta de W1
        uint256 offerId = _createW1Offer(10 * SCALE, 10 * SCALE, T0 + 7 days);

        vm.startPrank(TestWallets.W4);
        usdt.approve(address(market), 20 * SCALE);
        vm.expectRevert(
            abi.encodeWithSelector(IComplianceEngine.SenderRevoked.selector, TestWallets.W4)
        );
        market.submitBid(offerId, 11 * SCALE, T0 + 3 days);
        vm.stopPrank();

        vm.startPrank(TestWallets.W7);
        usdt.approve(address(market), 20 * SCALE);
        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.SenderJurisdictionBlocked.selector,
                TestWallets.W7,
                TestWallets.JURISDICTION_RESTRICTED
            )
        );
        market.submitBid(offerId, 11 * SCALE, T0 + 3 days);
        vm.stopPrank();
    }

    // -------------------------------------------------------------------------
    // 8. Testes de Regressão da Auditoria (AUD-01 e AUD-06)
    // -------------------------------------------------------------------------

    function test_Regression_AUD01_EscrowParkingCannotBypassBaseTokenConcentration() public {
        // Leva W8 exatamente ao teto de concentração de EURt (20% de 10.000 = 2.000 EURt)
        vm.prank(TestWallets.W1);
        assertTrue(eurt.transfer(TestWallets.W8, 320 * SCALE));
        assertEq(eurt.balanceOf(TestWallets.W8), 2_000 * SCALE);

        // W8 estaciona todo o saldo (2.000 EURt) em oferta com minPrice inatingível
        vm.startPrank(TestWallets.W8);
        eurt.approve(address(market), 2_000 * SCALE);
        uint256 offerId =
            market.createOffer(address(eurt), address(usdt), 2_000 * SCALE, type(uint256).max, T0 + 7 days);
        vm.stopPrank();

        assertEq(eurt.balanceOf(TestWallets.W8), 0);
        assertEq(market.escrowedBalanceOf(address(eurt), TestWallets.W8), 2_000 * SCALE);

        // Tentativa de burla: W1 tenta transferir +1 unidade atômica ou +100 EURt para W8 -> BLOQUEADO!
        vm.startPrank(TestWallets.W1);
        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.ConcentrationLimitExceeded.selector,
                TestWallets.W8,
                2_000 * SCALE + 1,
                2_000 * SCALE,
                0
            )
        );
        eurt.transfer(TestWallets.W8, 1);

        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.ConcentrationLimitExceeded.selector,
                TestWallets.W8,
                2_100 * SCALE,
                2_000 * SCALE,
                0
            )
        );
        eurt.transfer(TestWallets.W8, 100 * SCALE);
        vm.stopPrank();

        // Cancelar a oferta devolve integralmente o principal e zera escrowedBalanceOf
        vm.prank(TestWallets.W8);
        market.cancelOffer(offerId);
        assertEq(eurt.balanceOf(TestWallets.W8), 2_000 * SCALE);
        assertEq(market.escrowedBalanceOf(address(eurt), TestWallets.W8), 0);
    }

    function test_Regression_AUD01_EscrowParkingCannotBypassQuoteTokenConcentration() public {
        // USDt totalSupply = 50.000 -> teto 20% = 10.000 USDt. Leva W2 (2.000) até exatamente 10.000 USDt.
        vm.prank(liquidityHolder);
        assertTrue(usdt.transfer(TestWallets.W2, 8_000 * SCALE));
        assertEq(usdt.balanceOf(TestWallets.W2), 10_000 * SCALE);

        // W1 abre oferta dummy de 1 unidade atômica de EURt
        uint256 offerId = _createW1Offer(1, 1, T0 + 7 days);

        // W2 estaciona 9.950 USDt + 49,75 USDt de taxa = 9.999,75 USDt em escrow via submitBid
        uint256 grossPrice = 9_950 * SCALE;
        uint256 expectedEscrowed = grossPrice + ((grossPrice * DEFAULT_BUYER_FEE_BPS) / 10_000); // 9_999_750_000
        uint256 bidId = _submitBid(TestWallets.W2, offerId, grossPrice, T0 + 3 days);

        assertEq(usdt.balanceOf(TestWallets.W2), 10_000 * SCALE - expectedEscrowed);
        assertEq(market.escrowedBalanceOf(address(usdt), TestWallets.W2), expectedEscrowed);

        // Tentativa de burla: liquidityHolder tenta enviar +1 unidade atômica de USDt para W2 -> BLOQUEADO!
        vm.prank(liquidityHolder);
        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.ConcentrationLimitExceeded.selector,
                TestWallets.W2,
                10_000 * SCALE + 1,
                10_000 * SCALE,
                0
            )
        );
        usdt.transfer(TestWallets.W2, 1);

        // W2 cancela a proposta, recupera 100% e zera escrowedBalanceOf
        vm.prank(TestWallets.W2);
        market.cancelBid(bidId);
        assertEq(usdt.balanceOf(TestWallets.W2), 10_000 * SCALE);
        assertEq(market.escrowedBalanceOf(address(usdt), TestWallets.W2), 0);

        vm.prank(TestWallets.W1);
        market.cancelOffer(offerId);
        assertEq(market.escrowedBalanceOf(address(eurt), TestWallets.W1), 0);
    }

    function test_Regression_AUD01_RevokedAndExpiredRefundsZeroEscrowedBalance() public {
        uint256 w1EurtBefore = eurt.balanceOf(TestWallets.W1);
        uint256 w2UsdtBefore = usdt.balanceOf(TestWallets.W2);
        uint256 buyer2UsdtBefore = usdt.balanceOf(buyer2);

        // Oferta 1 (será expirada com vendedor revogado) + Bid 1 (será reembolsada com comprador revogado)
        uint256 offer1 = _createW1Offer(20 * SCALE, 20 * SCALE, T0 + 2 days);
        uint256 bid1 = _submitBid(TestWallets.W2, offer1, 21 * SCALE, T0 + 1 days);
        uint256 bid2 = _submitBid(buyer2, offer1, 22 * SCALE, T0 + 3 days);

        assertEq(market.escrowedBalanceOf(address(eurt), TestWallets.W1), 20 * SCALE);
        assertEq(market.escrowedBalanceOf(address(usdt), TestWallets.W2), market.getBid(bid1).totalEscrowed);
        assertEq(market.escrowedBalanceOf(address(usdt), buyer2), market.getBid(bid2).totalEscrowed);

        // Revoga W1 e W2 e expira KYC de buyer2
        uint64 buyer2Expiry = T0 + 1 days;
        vm.startPrank(compliance);
        registry.revokeIdentity(TestWallets.W1, "REVOKED_SELLER");
        registry.revokeIdentity(TestWallets.W2, "REVOKED_BUYER");
        registry.renewKyc(buyer2, buyer2Expiry);
        vm.stopPrank();

        // Avança após expiração de offer1, bid1 e KYC de buyer2
        vm.warp(T0 + 2 days);

        // expireOffer devolve EURt ao vendedor revogado e zera escrowedBalanceOf
        vm.prank(keeper);
        market.expireOffer(offer1);
        assertEq(eurt.balanceOf(TestWallets.W1), w1EurtBefore);
        assertEq(market.escrowedBalanceOf(address(eurt), TestWallets.W1), 0);

        // cancelBid devolve USDt ao comprador revogado e zera escrowedBalanceOf
        vm.prank(TestWallets.W2);
        market.cancelBid(bid1);
        assertEq(usdt.balanceOf(TestWallets.W2), w2UsdtBefore);
        assertEq(market.escrowedBalanceOf(address(usdt), TestWallets.W2), 0);

        // refundBid devolve USDt ao comprador com KYC expirado e zera escrowedBalanceOf
        vm.prank(keeper);
        market.refundBid(bid2);
        assertEq(usdt.balanceOf(buyer2), buyer2UsdtBefore);
        assertEq(market.escrowedBalanceOf(address(usdt), buyer2), 0);
    }

    function test_Regression_AUD06_DisabledPairBlocksSubmitAndAcceptButAllowsSafeExit() public {
        uint256 w1EurtBefore = eurt.balanceOf(TestWallets.W1);
        uint256 w2UsdtBefore = usdt.balanceOf(TestWallets.W2);

        uint256 offerId = _createW1Offer(25 * SCALE, 25 * SCALE, T0 + 7 days);
        uint256 bidId = _submitBid(TestWallets.W2, offerId, 26 * SCALE, T0 + 3 days);

        // Governança desabilita o par EURt/USDt enquanto oferta e proposta estão abertas
        vm.prank(governance);
        market.setPairAllowed(address(eurt), address(usdt), false);

        // Novo submitBid na oferta aberta reverte com UnsupportedTokenPair
        vm.startPrank(buyer2);
        usdt.approve(address(market), 30 * SCALE);
        vm.expectRevert(
            abi.encodeWithSelector(
                ISecondaryMarket.UnsupportedTokenPair.selector,
                address(eurt),
                address(usdt)
            )
        );
        market.submitBid(offerId, 27 * SCALE, T0 + 3 days);
        vm.stopPrank();

        // acceptBid na proposta já existente também reverte com UnsupportedTokenPair
        vm.prank(TestWallets.W1);
        vm.expectRevert(
            abi.encodeWithSelector(
                ISecondaryMarket.UnsupportedTokenPair.selector,
                address(eurt),
                address(usdt)
            )
        );
        market.acceptBid(offerId, bidId);

        // Saídas de principal (cancelOffer e refundBid) permanecem 100% livres (zero fundos presos)
        vm.prank(TestWallets.W1);
        market.cancelOffer(offerId);
        assertEq(eurt.balanceOf(TestWallets.W1), w1EurtBefore);
        assertEq(market.escrowedBalanceOf(address(eurt), TestWallets.W1), 0);

        vm.prank(keeper);
        market.refundBid(bidId);
        assertEq(usdt.balanceOf(TestWallets.W2), w2UsdtBefore);
        assertEq(market.escrowedBalanceOf(address(usdt), TestWallets.W2), 0);
        assertEq(eurt.balanceOf(address(market)), 0);
        assertEq(usdt.balanceOf(address(market)), 0);
    }
}
