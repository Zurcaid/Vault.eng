// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {IAccessControlDefaultAdminRules} from "@openzeppelin/contracts/access/extensions/IAccessControlDefaultAdminRules.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {ERC165Checker} from "@openzeppelin/contracts/utils/introspection/ERC165Checker.sol";

import {IdentityRegistry} from "../../src/IdentityRegistry.sol";
import {ComplianceEngine} from "../../src/ComplianceEngine.sol";
import {RegulatedToken} from "../../src/RegulatedToken.sol";
import {SecondaryMarket} from "../../src/SecondaryMarket.sol";
import {ReserveAttestation} from "../../src/ReserveAttestation.sol";
import {IComplianceEngine} from "../../src/interfaces/IComplianceEngine.sol";
import {IReserveAttestation} from "../../src/interfaces/IReserveAttestation.sol";
import {TestWallets} from "../../script/TestWallets.sol";

/// @title ReserveAttestationTest
/// @notice Suíte unitária completa da Fase 8 para `ReserveAttestation`:
///         ERC-165, RBAC, validações de entrada, Regra 5 no `mint` (Código 13 / `0x1000`),
///         pausa automática imediata em déficit, watchdog permissionless em expiração/ausência,
///         recuperação institucional manual-only e desativação de política de auto-pausa.
contract ReserveAttestationTest is Test {
    uint64 internal constant T0 = 1_700_000_000;
    uint256 internal constant SCALE = TestWallets.TOKEN_SCALE;
    uint256 internal constant TEN_THOUSAND = 10_000 * SCALE;

    address internal admin = makeAddr("admin");
    address internal compliance = makeAddr("compliance");
    address internal issuer = makeAddr("issuer");
    address internal governance = makeAddr("governance");
    address internal attester = makeAddr("attester");
    address internal feeCollector = makeAddr("feeCollector");
    address internal liquidityHolder = makeAddr("liquidityHolder");
    address internal unauthorized = makeAddr("unauthorized");

    IdentityRegistry internal registry;
    ComplianceEngine internal engine;
    RegulatedToken internal eurt;
    RegulatedToken internal usdt;
    SecondaryMarket internal market;
    ReserveAttestation internal attestation;

    function setUp() public {
        vm.warp(T0);

        uint16[] memory initialJurisdictions = new uint16[](5);
        initialJurisdictions[0] = TestWallets.JURISDICTION_BR;
        initialJurisdictions[1] = TestWallets.JURISDICTION_PT;
        initialJurisdictions[2] = TestWallets.JURISDICTION_DE;
        initialJurisdictions[3] = TestWallets.JURISDICTION_US;
        initialJurisdictions[4] = TestWallets.JURISDICTION_GB;

        registry = new IdentityRegistry(1 days, admin, compliance, initialJurisdictions);
        engine = new ComplianceEngine(1 days, admin, governance, address(registry), 2000); // 20,00%

        eurt = new RegulatedToken(
            "Euro Tokenizado",
            "EURt",
            1 days,
            admin,
            issuer,
            governance,
            governance,
            address(engine)
        );
        usdt = new RegulatedToken(
            "Dolar Tokenizado",
            "USDt",
            1 days,
            admin,
            issuer,
            governance,
            governance,
            address(engine)
        );
        market = new SecondaryMarket(1 days, admin, governance, feeCollector, 50, 50, 50);
        attestation = new ReserveAttestation(1 days, admin, attester, governance);

        // Governança do protocolo e acoplamento do módulo ReserveAttestation via ERC-165
        vm.startPrank(governance);
        engine.setSystemExempt(address(market), true, "SecondaryMarket escrow");
        engine.setSystemExempt(feeCollector, true, "FeeCollector");
        engine.setEscrowContract(address(market), true, "SecondaryMarket DvP");
        market.setPairAllowed(address(eurt), address(usdt), true);

        eurt.setReserveAttestation(address(attestation), "Attach Phase 8 ReserveAttestation");
        usdt.setReserveAttestation(address(attestation), "Attach Phase 8 ReserveAttestation");
        attestation.setAutoPauseEnabled(address(eurt), true, "Enable auto-pause for EURt");
        attestation.setAutoPauseEnabled(address(usdt), true, "Enable auto-pause for USDt");
        vm.stopPrank();

        // Concede PAUSER_ROLE ao módulo ReserveAttestation (Least Privilege: só chama pause())
        vm.startPrank(admin);
        eurt.grantRole(eurt.PAUSER_ROLE(), address(attestation));
        usdt.grantRole(usdt.PAUSER_ROLE(), address(attestation));
        vm.stopPrank();

        // Identidades válidas para W1, W2 e tesouraria
        vm.startPrank(compliance);
        registry.setIdentity(TestWallets.W1, TestWallets.JURISDICTION_BR, 0, T0 + 365 days);
        registry.setIdentity(TestWallets.W2, TestWallets.JURISDICTION_PT, 0, T0 + 365 days);
        registry.setIdentity(liquidityHolder, TestWallets.JURISDICTION_BR, 0, T0 + 365 days);
        vm.stopPrank();
    }

    // -------------------------------------------------------------------------
    // 1. ERC-165 & Attachment
    // -------------------------------------------------------------------------

    function test_SupportsInterfaceErc165AndTokenAttachment() public view {
        assertTrue(attestation.supportsInterface(type(IReserveAttestation).interfaceId));
        assertTrue(attestation.supportsInterface(type(IAccessControl).interfaceId));
        assertTrue(attestation.supportsInterface(type(IERC165).interfaceId));
        assertFalse(attestation.supportsInterface(bytes4(0xffffffff)));
        assertFalse(attestation.supportsInterface(type(IComplianceEngine).interfaceId));

        assertTrue(
            ERC165Checker.supportsInterface(
                address(attestation),
                type(IReserveAttestation).interfaceId
            )
        );
        assertEq(address(eurt.reserveAttestation()), address(attestation));
        assertTrue(attestation.autoPauseEnabled(address(eurt)));
    }

    // -------------------------------------------------------------------------
    // 2. Constructor, AccessControl & Input Validations
    // -------------------------------------------------------------------------

    function test_ConstructorValidatesNonZeroAddresses() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControlDefaultAdminRules.AccessControlInvalidDefaultAdmin.selector,
                address(0)
            )
        );
        new ReserveAttestation(1 days, address(0), attester, governance);

        vm.expectRevert(ReserveAttestation.InvalidAddress.selector);
        new ReserveAttestation(1 days, admin, address(0), governance);

        vm.expectRevert(ReserveAttestation.InvalidAddress.selector);
        new ReserveAttestation(1 days, admin, attester, address(0));
    }

    function test_AccessControlAndInputValidations() public {
        bytes32 hash1 = keccak256("REPORT_V1");
        uint64 validUntil = T0 + 30 days;

        // Não autorizado em publishAttestation / attestReserve
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector,
                unauthorized,
                attestation.ATTESTER_ROLE()
            )
        );
        vm.prank(unauthorized);
        attestation.publishAttestation(address(eurt), TEN_THOUSAND, validUntil, hash1);

        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector,
                unauthorized,
                attestation.ATTESTER_ROLE()
            )
        );
        vm.prank(unauthorized);
        attestation.attestReserve(address(eurt), TEN_THOUSAND, validUntil, hash1);

        // Não autorizado em setAutoPauseEnabled
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector,
                unauthorized,
                attestation.GOVERNANCE_ROLE()
            )
        );
        vm.prank(unauthorized);
        attestation.setAutoPauseEnabled(address(eurt), false, "Try disable");

        // Validações de parâmetros em publishAttestation
        vm.startPrank(attester);
        vm.expectRevert(IReserveAttestation.InvalidTokenAddress.selector);
        attestation.publishAttestation(address(0), TEN_THOUSAND, validUntil, hash1);

        vm.expectRevert(IReserveAttestation.InvalidReportHash.selector);
        attestation.publishAttestation(address(eurt), TEN_THOUSAND, validUntil, bytes32(0));

        // validUntil == block.timestamp (sem backdoor)
        vm.expectRevert(
            abi.encodeWithSelector(IReserveAttestation.InvalidValidityWindow.selector, T0, T0)
        );
        attestation.publishAttestation(address(eurt), TEN_THOUSAND, T0, hash1);

        // validUntil < block.timestamp
        vm.expectRevert(
            abi.encodeWithSelector(IReserveAttestation.InvalidValidityWindow.selector, T0 - 1, T0)
        );
        attestation.publishAttestation(address(eurt), TEN_THOUSAND, T0 - 1, hash1);
        vm.stopPrank();

        // Validações de setAutoPauseEnabled / watchdog / health
        vm.startPrank(governance);
        vm.expectRevert(IReserveAttestation.InvalidTokenAddress.selector);
        attestation.setAutoPauseEnabled(address(0), true, "Reason");

        vm.expectRevert(ReserveAttestation.EmptyReason.selector);
        attestation.setAutoPauseEnabled(address(eurt), true, "");
        vm.stopPrank();

        vm.expectRevert(IReserveAttestation.InvalidTokenAddress.selector);
        attestation.checkAndEnforceReserve(address(0));

        vm.expectRevert(IReserveAttestation.InvalidTokenAddress.selector);
        attestation.getReserveHealth(address(0));
    }

    // -------------------------------------------------------------------------
    // 3. Regra 5 no `mint` (Código 13 / failureMask 0x1000)
    // -------------------------------------------------------------------------

    function test_Rule5MintEnforcement_SupplyCapExpiryAndReattestation() public {
        bytes32 hashV1 = keccak256("EURT_ATTEST_10K");
        uint64 validUntilV1 = T0 + 7 days;

        vm.expectEmit(true, true, false, true, address(attestation));
        emit IReserveAttestation.ReserveAttested(
            address(eurt),
            TEN_THOUSAND,
            validUntilV1,
            attester,
            hashV1,
            T0
        );
        vm.prank(attester);
        attestation.publishAttestation(address(eurt), TEN_THOUSAND, validUntilV1, hashV1);

        assertEq(attestation.reportCount(address(eurt)), 1);
        assertTrue(attestation.isAttestationFresh(address(eurt)));
        assertTrue(attestation.isReserveValid(address(eurt), TEN_THOUSAND));
        assertFalse(attestation.isReserveValid(address(eurt), TEN_THOUSAND + 1));

        // Mint até exatamente 10.000 EURt passa
        vm.startPrank(issuer);
        eurt.mint(TestWallets.W1, 500 * SCALE);
        eurt.mint(TestWallets.W2, 100 * SCALE);
        eurt.mint(liquidityHolder, 9_400 * SCALE);
        vm.stopPrank();
        assertEq(eurt.totalSupply(), TEN_THOUSAND);

        // Tentar emitir +1 unidade atômica (10.000,000001 EURt) falha com Código 13 / 0x1000
        IComplianceEngine.ComplianceDiagnosis memory diag = engine.simulateTransfer(
            address(eurt),
            address(0),
            TestWallets.W1,
            1
        );
        assertFalse(diag.allowed);
        assertEq(diag.primaryCode, 13);
        assertEq(diag.failureMask, uint16(0x1000));

        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.ReserveAttestationInvalid.selector,
                address(eurt),
                TEN_THOUSAND + 1,
                TEN_THOUSAND,
                validUntilV1
            )
        );
        vm.prank(issuer);
        eurt.mint(TestWallets.W1, 1);

        // Publica reserva excedente (15.000 EURt), mas expira exatamente em validUntilV2
        uint64 validUntilV2 = T0 + 14 days;
        vm.prank(attester);
        attestation.attestReserve(address(eurt), 15_000 * SCALE, validUntilV2, keccak256("EURT_15K"));
        assertEq(attestation.reportCount(address(eurt)), 2);

        // 1 segundo antes da expiração ainda é fresco
        vm.warp(validUntilV2 - 1);
        assertTrue(attestation.isAttestationFresh(address(eurt)));
        assertTrue(attestation.isReserveValid(address(eurt), 15_000 * SCALE));

        // Exatamente em validUntilV2 expira (`block.timestamp < validUntil` -> false)
        vm.warp(validUntilV2);
        assertFalse(attestation.isAttestationFresh(address(eurt)));
        assertFalse(attestation.isReserveValid(address(eurt), TEN_THOUSAND + 1));

        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.ReserveAttestationInvalid.selector,
                address(eurt),
                TEN_THOUSAND + 1,
                15_000 * SCALE,
                validUntilV2
            )
        );
        vm.prank(issuer);
        eurt.mint(TestWallets.W1, 1);

        // Nova atestação válida com 12.000 EURt restaura mint normalmente
        uint64 validUntilV3 = validUntilV2 + 30 days;
        vm.prank(attester);
        attestation.publishAttestation(
            address(eurt),
            12_000 * SCALE,
            validUntilV3,
            keccak256("EURT_12K")
        );
        assertEq(attestation.reportCount(address(eurt)), 3);

        vm.prank(issuer);
        eurt.mint(liquidityHolder, 2_000 * SCALE);
        assertEq(eurt.totalSupply(), 12_000 * SCALE);
    }

    // -------------------------------------------------------------------------
    // 4. Pausa Automática Imediata em Déficit (`publishAttestation`)
    // -------------------------------------------------------------------------

    function test_AutoPauseImmediateOnDeficit_BlocksTransferTransferFromAndAcceptBid() public {
        _seedInitialBalancedReservesAndSupply();

        // Abre oferta (W1) + proposta (W2) no SecondaryMarket enquanto saudável
        uint256 baseAmt = 30 * SCALE;
        uint256 minPrice = 30 * SCALE;
        uint256 grossPrice = 32_340_000;
        uint256 buyerTotal = 32_501_700;

        vm.startPrank(TestWallets.W1);
        eurt.approve(address(market), baseAmt);
        uint256 offerId = market.createOffer(
            address(eurt),
            address(usdt),
            baseAmt,
            minPrice,
            T0 + 7 days
        );
        vm.stopPrank();

        vm.startPrank(TestWallets.W2);
        usdt.approve(address(market), buyerTotal);
        uint256 bidId = market.submitBid(offerId, grossPrice, T0 + 3 days);
        vm.stopPrank();

        // Aprova W2 para gastar EURt de W1 (para testar transferFrom)
        vm.prank(TestWallets.W1);
        eurt.approve(TestWallets.W2, 50 * SCALE);

        // ATTESTER_ROLE publica atestação com déficit: 9.500 EURt < 10.000 EURt
        uint256 deficitReserve = 9_500 * SCALE;
        uint64 newValidUntil = T0 + 30 days;
        bytes32 deficitHash = keccak256("EURT_DEFICIT_9500");

        vm.expectEmit(true, true, true, true, address(attestation));
        emit ReserveAttestation.AutoPauseTriggered(
            address(eurt),
            ReserveAttestation.AutoPauseReason.RESERVE_DEFICIT,
            TEN_THOUSAND,
            deficitReserve,
            newValidUntil,
            attester,
            T0
        );
        vm.prank(attester);
        attestation.publishAttestation(address(eurt), deficitReserve, newValidUntil, deficitHash);

        // Token pausado automaticamente na mesma transação
        assertTrue(eurt.paused());

        (
            bool healthy,
            ReserveAttestation.AutoPauseReason reason,
            uint256 supply,
            uint256 reserve,
            uint64 validUntil,
            bool tokenPaused
        ) = attestation.getReserveHealth(address(eurt));
        assertFalse(healthy);
        assertEq(uint8(reason), uint8(ReserveAttestation.AutoPauseReason.RESERVE_DEFICIT));
        assertEq(supply, TEN_THOUSAND);
        assertEq(reserve, deficitReserve);
        assertEq(validUntil, newValidUntil);
        assertTrue(tokenPaused);

        // transfer, transferFrom e acceptBid revertem todos com TokenPaused(address(eurt))
        vm.expectRevert(
            abi.encodeWithSelector(IComplianceEngine.TokenPaused.selector, address(eurt))
        );
        vm.prank(TestWallets.W1);
        eurt.transfer(TestWallets.W2, 10 * SCALE);

        vm.expectRevert(
            abi.encodeWithSelector(IComplianceEngine.TokenPaused.selector, address(eurt))
        );
        vm.prank(TestWallets.W2);
        eurt.transferFrom(TestWallets.W1, TestWallets.W2, 10 * SCALE);

        vm.expectRevert(
            abi.encodeWithSelector(IComplianceEngine.TokenPaused.selector, address(eurt))
        );
        vm.prank(TestWallets.W1);
        market.acceptBid(offerId, bidId);
    }

    // -------------------------------------------------------------------------
    // 5. Watchdog Permissionless em Expiração + Idempotência
    // -------------------------------------------------------------------------

    function test_PermissionlessWatchdogAutoPauseOnExpiryAndIdempotency() public {
        _seedInitialBalancedReservesAndSupply();

        // Enquanto saudável, watchdog retorna false e não pausa
        vm.prank(TestWallets.W2);
        bool pausedWhileHealthy = attestation.checkAndEnforceReserve(address(eurt));
        assertFalse(pausedWhileHealthy);
        assertFalse(eurt.paused());

        // Avança até a expiração exata (T0 + 30 days)
        uint64 expiryTs = T0 + 30 days;
        vm.warp(expiryTs);

        (bool healthyBefore, ReserveAttestation.AutoPauseReason reasonBefore, , , , bool pausedBefore) =
            attestation.getReserveHealth(address(eurt));
        assertFalse(healthyBefore);
        assertEq(uint8(reasonBefore), uint8(ReserveAttestation.AutoPauseReason.ATTESTATION_EXPIRED));
        assertFalse(pausedBefore);

        // Qualquer terceiro (ex.: W2) dispara o watchdog e pausa EURt
        vm.expectEmit(true, true, true, true, address(attestation));
        emit ReserveAttestation.AutoPauseTriggered(
            address(eurt),
            ReserveAttestation.AutoPauseReason.ATTESTATION_EXPIRED,
            TEN_THOUSAND,
            TEN_THOUSAND,
            expiryTs,
            TestWallets.W2,
            expiryTs
        );
        vm.prank(TestWallets.W2);
        bool didPause = attestation.checkAndEnforceReserve(address(eurt));
        assertTrue(didPause);
        assertTrue(eurt.paused());

        // Idempotência: chamar novamente quando já pausado retorna false
        vm.prank(unauthorized);
        bool secondCall = attestation.checkAndEnforceReserve(address(eurt));
        assertFalse(secondCall);
        assertTrue(eurt.paused());
    }

    function test_WatchdogNoAttestationWhenSupplyZeroVsPositive() public {
        // Caso 1: token com supply == 0 e sem atestação ainda não deve ser pausado espuriamente
        (bool healthyZero, ReserveAttestation.AutoPauseReason reasonZero, uint256 supplyZero, , , bool pausedZero) =
            attestation.getReserveHealth(address(eurt));
        assertFalse(healthyZero);
        assertEq(uint8(reasonZero), uint8(ReserveAttestation.AutoPauseReason.NO_ATTESTATION));
        assertEq(supplyZero, 0);
        assertFalse(pausedZero);

        vm.prank(TestWallets.W2);
        assertFalse(attestation.checkAndEnforceReserve(address(eurt)));
        assertFalse(eurt.paused());

        // Caso 2: token já com supply > 0 que acopla ReserveAttestation sem nenhuma atestação publicada
        RegulatedToken gbpt = new RegulatedToken(
            "Libra Tokenizada",
            "GBPt",
            1 days,
            admin,
            issuer,
            governance,
            governance,
            address(engine)
        );
        vm.prank(issuer);
        gbpt.mint(TestWallets.W1, 500 * SCALE);

        vm.startPrank(governance);
        gbpt.setReserveAttestation(address(attestation), "Attach without prior report");
        attestation.setAutoPauseEnabled(address(gbpt), true, "Enable auto-pause GBPt");
        vm.stopPrank();
        bytes32 pauserRole = gbpt.PAUSER_ROLE();
        vm.prank(admin);
        gbpt.grantRole(pauserRole, address(attestation));

        vm.expectEmit(true, true, true, true, address(attestation));
        emit ReserveAttestation.AutoPauseTriggered(
            address(gbpt),
            ReserveAttestation.AutoPauseReason.NO_ATTESTATION,
            500 * SCALE,
            0,
            0,
            TestWallets.W2,
            T0
        );
        vm.prank(TestWallets.W2);
        bool pausedNoAtt = attestation.checkAndEnforceReserve(address(gbpt));
        assertTrue(pausedNoAtt);
        assertTrue(gbpt.paused());
    }

    // -------------------------------------------------------------------------
    // 6. Recuperação Institucional Segura (Manual-Only unpause)
    // -------------------------------------------------------------------------

    function test_InstitutionalRecovery_ReattestDoesNotAutoUnpause() public {
        _seedInitialBalancedReservesAndSupply();

        // Prepara oferta + proposta no mercado secundário antes do incidente
        vm.startPrank(TestWallets.W1);
        eurt.approve(address(market), 30 * SCALE);
        uint256 offerId = market.createOffer(
            address(eurt),
            address(usdt),
            30 * SCALE,
            30 * SCALE,
            T0 + 7 days
        );
        vm.stopPrank();

        vm.startPrank(TestWallets.W2);
        usdt.approve(address(market), 32_501_700);
        uint256 bidId = market.submitBid(offerId, 32_340_000, T0 + 3 days);
        vm.stopPrank();

        // Déficit dispara auto-pausa
        vm.prank(attester);
        attestation.publishAttestation(
            address(eurt),
            9_500 * SCALE,
            T0 + 30 days,
            keccak256("DEFICIT_95")
        );
        assertTrue(eurt.paused());

        // Reatestação saudável (10.500 EURt) NÃO despausa automaticamente o token
        vm.prank(attester);
        attestation.publishAttestation(
            address(eurt),
            10_500 * SCALE,
            T0 + 60 days,
            keccak256("REATTEST_10500")
        );

        assertTrue(eurt.paused());
        (bool healthy, ReserveAttestation.AutoPauseReason reason, , , , bool tokenPaused) =
            attestation.getReserveHealth(address(eurt));
        assertTrue(healthy);
        assertEq(uint8(reason), uint8(ReserveAttestation.AutoPauseReason.NONE));
        assertTrue(tokenPaused);

        // Transferência continua bloqueada até unpause() manual da governança humana
        vm.expectRevert(
            abi.encodeWithSelector(IComplianceEngine.TokenPaused.selector, address(eurt))
        );
        vm.prank(TestWallets.W1);
        eurt.transfer(TestWallets.W2, 5 * SCALE);

        // Governança humana executa unpause() após confirmar saúde do lastro
        vm.prank(governance);
        eurt.unpause();
        assertFalse(eurt.paused());

        // Transferências P2P e mercado secundário voltam a operar normalmente
        vm.prank(TestWallets.W1);
        assertTrue(eurt.transfer(TestWallets.W2, 5 * SCALE));

        vm.prank(TestWallets.W1);
        market.acceptBid(offerId, bidId);
    }

    // -------------------------------------------------------------------------
    // 7. Política Desabilitada (`autoPauseEnabled == false`)
    // -------------------------------------------------------------------------

    function test_DisabledAutoPausePolicy_BlocksMintOnlyWithoutPausingTransfers() public {
        _seedInitialBalancedReservesAndSupply();

        vm.expectEmit(true, true, false, true, address(attestation));
        emit ReserveAttestation.AutoPausePolicyUpdated(
            address(eurt),
            false,
            governance,
            "Disable auto-pause policy",
            T0
        );
        vm.prank(governance);
        attestation.setAutoPauseEnabled(address(eurt), false, "Disable auto-pause policy");
        assertFalse(attestation.autoPauseEnabled(address(eurt)));

        // Publicar déficit grava relatório e NÃO pausa transferências secundárias
        uint64 validUntil = T0 + 30 days;
        vm.prank(attester);
        attestation.publishAttestation(
            address(eurt),
            9_500 * SCALE,
            validUntil,
            keccak256("DEFICIT_NO_AUTOPAUSE")
        );
        assertFalse(eurt.paused());

        // Watchdog também não pausa quando política está desabilitada
        vm.prank(TestWallets.W2);
        assertFalse(attestation.checkAndEnforceReserve(address(eurt)));
        assertFalse(eurt.paused());

        // Mas novos mints continuam estritamente bloqueados pela Regra 5 (Código 13)
        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.ReserveAttestationInvalid.selector,
                address(eurt),
                TEN_THOUSAND + 1,
                9_500 * SCALE,
                validUntil
            )
        );
        vm.prank(issuer);
        eurt.mint(TestWallets.W1, 1);

        // Transferências secundárias continuam passando normalmente
        vm.prank(TestWallets.W1);
        assertTrue(eurt.transfer(TestWallets.W2, 10 * SCALE));
    }

    // -------------------------------------------------------------------------
    // 8. Bordas de Auditoria (AUD8-04): Perda Total (0) e Déficit Consecutivo Já Pausado
    // -------------------------------------------------------------------------

    function test_ZeroReserveTotalLossAndConsecutiveDeficitWhileAlreadyPaused() public {
        _seedInitialBalancedReservesAndSupply();
        assertEq(attestation.reportCount(address(eurt)), 1);
        assertFalse(eurt.paused());

        // 1. Perda total (attestedReserve == 0) com supply > 0 dispara auto-pausa imediata
        uint64 validUntil1 = T0 + 15 days;
        bytes32 zeroHash = keccak256("EURT_TOTAL_LOSS_ZERO");

        vm.expectEmit(true, true, true, true, address(attestation));
        emit ReserveAttestation.AutoPauseTriggered(
            address(eurt),
            ReserveAttestation.AutoPauseReason.RESERVE_DEFICIT,
            TEN_THOUSAND,
            0,
            validUntil1,
            attester,
            T0
        );
        vm.prank(attester);
        attestation.publishAttestation(address(eurt), 0, validUntil1, zeroHash);

        assertTrue(eurt.paused());
        assertEq(attestation.reportCount(address(eurt)), 2);

        (
            bool healthy1,
            ReserveAttestation.AutoPauseReason reason1,
            uint256 supply1,
            uint256 reserve1,
            uint64 reportedValid1,
            bool paused1
        ) = attestation.getReserveHealth(address(eurt));
        assertFalse(healthy1);
        assertEq(uint8(reason1), uint8(ReserveAttestation.AutoPauseReason.RESERVE_DEFICIT));
        assertEq(supply1, TEN_THOUSAND);
        assertEq(reserve1, 0);
        assertEq(reportedValid1, validUntil1);
        assertTrue(paused1);

        // 2. Segunda atestação em déficit (5.000 EURt) enquanto já pausado atualiza o relatório sem reverter com EnforcedPause()
        uint64 validUntil2 = T0 + 30 days;
        bytes32 secondDeficitHash = keccak256("EURT_SECOND_DEFICIT_5000");

        vm.expectEmit(true, true, false, true, address(attestation));
        emit IReserveAttestation.ReserveAttested(
            address(eurt),
            5_000 * SCALE,
            validUntil2,
            attester,
            secondDeficitHash,
            T0
        );
        vm.prank(attester);
        attestation.publishAttestation(address(eurt), 5_000 * SCALE, validUntil2, secondDeficitHash);

        assertTrue(eurt.paused());
        assertEq(attestation.reportCount(address(eurt)), 3);
        IReserveAttestation.ReserveReport memory latest = attestation.getLatestAttestation(address(eurt));
        assertEq(latest.attestedReserve, 5_000 * SCALE);
        assertEq(latest.validUntil, validUntil2);
        assertEq(latest.reportHash, secondDeficitHash);
    }

    // -------------------------------------------------------------------------
    // Helpers
    // -------------------------------------------------------------------------

    function _seedInitialBalancedReservesAndSupply() private {
        uint64 validUntil = T0 + 30 days;
        vm.startPrank(attester);
        attestation.publishAttestation(address(eurt), TEN_THOUSAND, validUntil, keccak256("INIT_EURT"));
        attestation.publishAttestation(address(usdt), TEN_THOUSAND, validUntil, keccak256("INIT_USDT"));
        vm.stopPrank();

        vm.startPrank(issuer);
        eurt.mint(TestWallets.W1, 500 * SCALE);
        eurt.mint(TestWallets.W2, 100 * SCALE);
        eurt.mint(liquidityHolder, 9_400 * SCALE);

        usdt.mint(TestWallets.W1, 1_000 * SCALE);
        usdt.mint(TestWallets.W2, 2_000 * SCALE);
        usdt.mint(liquidityHolder, 7_000 * SCALE);
        vm.stopPrank();
    }
}
