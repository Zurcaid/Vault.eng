// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, Vm} from "forge-std/Test.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {IAccessControlDefaultAdminRules} from "@openzeppelin/contracts/access/extensions/IAccessControlDefaultAdminRules.sol";
import {ERC165} from "@openzeppelin/contracts/utils/introspection/ERC165.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";

import {IdentityRegistry} from "../../src/IdentityRegistry.sol";
import {ComplianceEngine} from "../../src/ComplianceEngine.sol";
import {RegulatedToken} from "../../src/RegulatedToken.sol";
import {IComplianceEngine} from "../../src/interfaces/IComplianceEngine.sol";
import {IReserveAttestation} from "../../src/interfaces/IReserveAttestation.sol";
import {TestWallets} from "../../script/TestWallets.sol";

/// @dev Mock de Prova de Lastro (`IReserveAttestation` + ERC-165) para testes unitários da Regra 5 (código 13) e M6.
contract MockReserveAttestationEngine is ERC165, IReserveAttestation {
    mapping(address => ReserveReport) private _reports;

    function supportsInterface(bytes4 interfaceId) public view override returns (bool) {
        return interfaceId == type(IReserveAttestation).interfaceId || super.supportsInterface(interfaceId);
    }

    function attestReserve(
        address token,
        uint256 attestedReserve,
        uint64 validUntil,
        bytes32 reportHash
    ) external override {
        if (token == address(0)) revert InvalidTokenAddress();
        if (reportHash == bytes32(0)) revert InvalidReportHash();

        _reports[token] = ReserveReport({
            attestedReserve: attestedReserve,
            attestedAt: uint64(block.timestamp),
            validUntil: validUntil,
            auditor: msg.sender,
            reportHash: reportHash
        });

        emit ReserveAttested(
            token,
            attestedReserve,
            validUntil,
            msg.sender,
            reportHash,
            uint64(block.timestamp)
        );
    }

    function getLatestAttestation(
        address token
    ) external view override returns (ReserveReport memory report) {
        return _reports[token];
    }

    function isAttestationFresh(address token) public view override returns (bool) {
        return block.timestamp < _reports[token].validUntil;
    }

    function isReserveValid(address token, uint256 requiredSupply) external view override returns (bool) {
        ReserveReport storage r = _reports[token];
        return block.timestamp < r.validUntil && r.attestedReserve >= requiredSupply;
    }
}

/// @title ComplianceEngineTest
/// @notice Suíte unitária completa da Fase 3 para `ComplianceEngine`:
///         códigos 0..13 isolados, fronteiras exatas, cenários multi-falha M1..M6,
///         `auditTransferAttempt`, segregação `isSystemExempt` vs `isEscrowContract` e governança.
contract ComplianceEngineTest is Test {
    uint64 internal constant T0 = 1_700_000_000;
    uint256 internal constant SCALE = TestWallets.TOKEN_SCALE;

    address internal admin = makeAddr("admin");
    address internal compliance = makeAddr("compliance");
    address internal issuer = makeAddr("issuer");
    address internal governance = makeAddr("governance");
    address internal liquidityHolder = makeAddr("liquidityHolder");
    address internal otherUnregistered = makeAddr("otherUnregistered");
    address internal feeCollector = makeAddr("feeCollector");
    address internal escrowContract = makeAddr("escrowContract");
    address internal unauthorized = makeAddr("unauthorized");

    IdentityRegistry internal registry;
    ComplianceEngine internal engine;
    RegulatedToken internal eurt;
    MockReserveAttestationEngine internal attestation;

    function setUp() public {
        // Inicia em T0 - 10 dias para cadastrar W5 (-3d) e W9 (-5d) sem backdoor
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
        attestation = new MockReserveAttestationEngine();

        // Provisiona carteiras sintéticas W1..W9 (alinhadas 1:1 com docs/01 e TestWallets.sol)
        vm.startPrank(compliance);
        // Habilita 999 temporariamente apenas para mint inicial de W7 e W9 antes de bloquear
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
        registry.setIdentity(liquidityHolder, TestWallets.JURISDICTION_BR, 0, T0 + 365 days);
        vm.stopPrank();

        // Emite saldos iniciais totalizando exatamente 10.000,000000 EURt (10_000 * 1e6)
        vm.startPrank(issuer);
        eurt.mint(TestWallets.W1, TestWallets.W1_INIT_EURT); // 500
        eurt.mint(TestWallets.W2, TestWallets.W2_INIT_EURT); // 100
        eurt.mint(TestWallets.W4, TestWallets.W4_INIT_EURT); // 100
        eurt.mint(TestWallets.W5, TestWallets.W5_INIT_EURT); // 100
        eurt.mint(TestWallets.W6, TestWallets.W6_INIT_EURT); // 200
        eurt.mint(TestWallets.W7, TestWallets.W7_INIT_EURT); // 100
        eurt.mint(TestWallets.W8, TestWallets.W8_INIT_EURT); // 1.680
        eurt.mint(TestWallets.W9, TestWallets.W9_INIT_EURT); // 50
        eurt.mint(liquidityHolder, 7_170 * SCALE);           // 7.170 -> totalSupply == 10.000 EURt
        vm.stopPrank();

        // Aplica restrições finais: bloqueia jurisdição 999 e revoga W4
        vm.startPrank(compliance);
        registry.setJurisdictionAllowed(TestWallets.JURISDICTION_RESTRICTED, false);
        registry.revokeIdentity(TestWallets.W4, "KYC_POLICY_BREACH");
        vm.stopPrank();

        // Avança para T0: W5 expirada há 3d, W9 expirada há 5d, W6 com carência de 12d 4h
        vm.warp(T0);

        assertEq(eurt.totalSupply(), 10_000 * SCALE);
        assertEq(eurt.balanceOf(TestWallets.W8), 1_680 * SCALE);
    }

    // -------------------------------------------------------------------------
    // ERC-165 & Constructor
    // -------------------------------------------------------------------------

    function test_SupportsInterfaceErc165() public view {
        assertTrue(engine.supportsInterface(type(IComplianceEngine).interfaceId));
        assertTrue(engine.supportsInterface(type(IAccessControl).interfaceId));
        assertTrue(engine.supportsInterface(type(IERC165).interfaceId));
        assertFalse(engine.supportsInterface(type(IReserveAttestation).interfaceId));
        assertFalse(engine.supportsInterface(bytes4(0xffffffff)));
    }

    function test_ConstructorValidation() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControlDefaultAdminRules.AccessControlInvalidDefaultAdmin.selector,
                address(0)
            )
        );
        new ComplianceEngine(1 days, address(0), governance, address(registry), 2000);

        vm.expectRevert(IComplianceEngine.InvalidAddress.selector);
        new ComplianceEngine(1 days, admin, address(0), address(registry), 2000);

        vm.expectRevert(IComplianceEngine.InvalidAddress.selector);
        new ComplianceEngine(1 days, admin, governance, address(0), 2000);

        vm.expectRevert(abi.encodeWithSelector(IComplianceEngine.InvalidConcentrationBps.selector, uint16(0)));
        new ComplianceEngine(1 days, admin, governance, address(registry), 0);

        vm.expectRevert(
            abi.encodeWithSelector(IComplianceEngine.InvalidConcentrationBps.selector, uint16(10_001))
        );
        new ComplianceEngine(1 days, admin, governance, address(registry), 10_001);
    }

    // -------------------------------------------------------------------------
    // Individual Codes 0..13 (Parity: simulateTransfer == canTransfer == validateTransfer)
    // -------------------------------------------------------------------------

    function test_Code0_OK() public view {
        IComplianceEngine.ComplianceDiagnosis memory d =
            engine.simulateTransfer(address(eurt), TestWallets.W1, TestWallets.W2, 50 * SCALE);

        assertTrue(d.allowed);
        assertEq(d.primaryCode, 0);
        assertEq(d.failureMask, 0x0000);
        assertEq(d.senderJurisdiction, TestWallets.JURISDICTION_BR);
        assertEq(d.recipientJurisdiction, TestWallets.JURISDICTION_PT);
        assertEq(d.lockupRemainingSeconds, 0);
        assertEq(d.kycExpiredSinceSeconds, 0);
        assertEq(d.recipientKycExpiredSinceSeconds, 0);
        assertEq(d.maxAllowedAmount, 1_900 * SCALE); // 2000 - 100

        (bool allowed, uint8 code, uint16 mask) =
            engine.canTransfer(address(eurt), TestWallets.W1, TestWallets.W2, 50 * SCALE);
        assertTrue(allowed);
        assertEq(code, 0);
        assertEq(mask, 0);

        engine.validateTransfer(address(eurt), TestWallets.W1, TestWallets.W2, 50 * SCALE);
    }

    function test_Code1_TokenPaused() public {
        vm.prank(governance);
        eurt.pause();

        IComplianceEngine.ComplianceDiagnosis memory d =
            engine.simulateTransfer(address(eurt), TestWallets.W1, TestWallets.W2, 50 * SCALE);
        assertFalse(d.allowed);
        assertEq(d.primaryCode, 1);
        assertEq(d.failureMask, 0x0001);

        vm.expectRevert(abi.encodeWithSelector(IComplianceEngine.TokenPaused.selector, address(eurt)));
        engine.validateTransfer(address(eurt), TestWallets.W1, TestWallets.W2, 50 * SCALE);
    }

    function test_Code2_ZeroAmount() public {
        IComplianceEngine.ComplianceDiagnosis memory d =
            engine.simulateTransfer(address(eurt), TestWallets.W1, TestWallets.W2, 0);
        assertFalse(d.allowed);
        assertEq(d.primaryCode, 2);
        assertEq(d.failureMask, 0x0002);

        vm.expectRevert(IComplianceEngine.ZeroTransferAmount.selector);
        engine.validateTransfer(address(eurt), TestWallets.W1, TestWallets.W2, 0);
    }

    function test_Code3_SenderNotRegistered_NoZeroJurisdictionFalsePositive() public {
        IComplianceEngine.ComplianceDiagnosis memory d =
            engine.simulateTransfer(address(eurt), TestWallets.W3, TestWallets.W2, 10 * SCALE);
        assertFalse(d.allowed);
        assertEq(d.primaryCode, 3);
        assertEq(d.failureMask, 0x0004); // Sem bit 8 (0x0100)
        assertEq(d.senderJurisdiction, 0);

        vm.expectRevert(abi.encodeWithSelector(IComplianceEngine.SenderNotRegistered.selector, TestWallets.W3));
        engine.validateTransfer(address(eurt), TestWallets.W3, TestWallets.W2, 10 * SCALE);
    }

    function test_Code4_SenderRevoked() public {
        IComplianceEngine.ComplianceDiagnosis memory d =
            engine.simulateTransfer(address(eurt), TestWallets.W4, TestWallets.W2, 10 * SCALE);
        assertFalse(d.allowed);
        assertEq(d.primaryCode, 4);
        assertEq(d.failureMask, 0x0008);
        assertEq(d.senderJurisdiction, TestWallets.JURISDICTION_BR);

        vm.expectRevert(abi.encodeWithSelector(IComplianceEngine.SenderRevoked.selector, TestWallets.W4));
        engine.validateTransfer(address(eurt), TestWallets.W4, TestWallets.W2, 10 * SCALE);
    }

    function test_Code5_SenderKycExpired() public {
        IComplianceEngine.ComplianceDiagnosis memory d =
            engine.simulateTransfer(address(eurt), TestWallets.W5, TestWallets.W2, 10 * SCALE);
        assertFalse(d.allowed);
        assertEq(d.primaryCode, 5);
        assertEq(d.failureMask, 0x0010);
        assertEq(d.kycExpiredSinceSeconds, 3 days);
        assertEq(d.recipientKycExpiredSinceSeconds, 0);

        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.SenderKycExpired.selector,
                TestWallets.W5,
                T0 - 3 days,
                uint64(3 days)
            )
        );
        engine.validateTransfer(address(eurt), TestWallets.W5, TestWallets.W2, 10 * SCALE);
    }

    function test_Code6_RecipientNotRegistered_NoZeroJurisdictionFalsePositive() public {
        IComplianceEngine.ComplianceDiagnosis memory d =
            engine.simulateTransfer(address(eurt), TestWallets.W1, TestWallets.W3, 10 * SCALE);
        assertFalse(d.allowed);
        assertEq(d.primaryCode, 6);
        assertEq(d.failureMask, 0x0020); // Sem bit 9 (0x0200)
        assertEq(d.recipientJurisdiction, 0);

        vm.expectRevert(
            abi.encodeWithSelector(IComplianceEngine.RecipientNotRegistered.selector, TestWallets.W3)
        );
        engine.validateTransfer(address(eurt), TestWallets.W1, TestWallets.W3, 10 * SCALE);
    }

    function test_Code7_RecipientRevoked() public {
        IComplianceEngine.ComplianceDiagnosis memory d =
            engine.simulateTransfer(address(eurt), TestWallets.W1, TestWallets.W4, 10 * SCALE);
        assertFalse(d.allowed);
        assertEq(d.primaryCode, 7);
        assertEq(d.failureMask, 0x0040);
        assertEq(d.recipientJurisdiction, TestWallets.JURISDICTION_BR);

        vm.expectRevert(abi.encodeWithSelector(IComplianceEngine.RecipientRevoked.selector, TestWallets.W4));
        engine.validateTransfer(address(eurt), TestWallets.W1, TestWallets.W4, 10 * SCALE);
    }

    function test_Code8_RecipientKycExpired() public {
        IComplianceEngine.ComplianceDiagnosis memory d =
            engine.simulateTransfer(address(eurt), TestWallets.W1, TestWallets.W5, 10 * SCALE);
        assertFalse(d.allowed);
        assertEq(d.primaryCode, 8);
        assertEq(d.failureMask, 0x0080);
        assertEq(d.kycExpiredSinceSeconds, 3 days);
        assertEq(d.recipientKycExpiredSinceSeconds, 3 days);

        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.RecipientKycExpired.selector,
                TestWallets.W5,
                T0 - 3 days,
                uint64(3 days)
            )
        );
        engine.validateTransfer(address(eurt), TestWallets.W1, TestWallets.W5, 10 * SCALE);
    }

    function test_Code9_SenderJurisdictionBlocked() public {
        IComplianceEngine.ComplianceDiagnosis memory d =
            engine.simulateTransfer(address(eurt), TestWallets.W7, TestWallets.W2, 10 * SCALE);
        assertFalse(d.allowed);
        assertEq(d.primaryCode, 9);
        assertEq(d.failureMask, 0x0100);
        assertEq(d.senderJurisdiction, TestWallets.JURISDICTION_RESTRICTED);

        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.SenderJurisdictionBlocked.selector,
                TestWallets.W7,
                TestWallets.JURISDICTION_RESTRICTED
            )
        );
        engine.validateTransfer(address(eurt), TestWallets.W7, TestWallets.W2, 10 * SCALE);
    }

    function test_Code10_RecipientJurisdictionBlocked() public {
        IComplianceEngine.ComplianceDiagnosis memory d =
            engine.simulateTransfer(address(eurt), TestWallets.W1, TestWallets.W7, 10 * SCALE);
        assertFalse(d.allowed);
        assertEq(d.primaryCode, 10);
        assertEq(d.failureMask, 0x0200);
        assertEq(d.recipientJurisdiction, TestWallets.JURISDICTION_RESTRICTED);

        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.RecipientJurisdictionBlocked.selector,
                TestWallets.W7,
                TestWallets.JURISDICTION_RESTRICTED
            )
        );
        engine.validateTransfer(address(eurt), TestWallets.W1, TestWallets.W7, 10 * SCALE);
    }

    function test_Code11_SenderLockupActive() public {
        uint64 expectedRemaining = 12 days + 4 hours;
        IComplianceEngine.ComplianceDiagnosis memory d =
            engine.simulateTransfer(address(eurt), TestWallets.W6, TestWallets.W2, 10 * SCALE);
        assertFalse(d.allowed);
        assertEq(d.primaryCode, 11);
        assertEq(d.failureMask, 0x0400);
        assertEq(d.lockupRemainingSeconds, expectedRemaining);

        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.SenderLockupActive.selector,
                TestWallets.W6,
                T0 + expectedRemaining,
                expectedRemaining
            )
        );
        engine.validateTransfer(address(eurt), TestWallets.W6, TestWallets.W2, 10 * SCALE);
    }

    function test_Code12_ConcentrationLimitExceeded() public {
        uint256 amount = 320_000_001; // +0,000001 EURt acima do teto
        IComplianceEngine.ComplianceDiagnosis memory d =
            engine.simulateTransfer(address(eurt), TestWallets.W1, TestWallets.W8, amount);
        assertFalse(d.allowed);
        assertEq(d.primaryCode, 12);
        assertEq(d.failureMask, 0x0800);
        assertEq(d.maxAllowedAmount, 320_000_000);

        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.ConcentrationLimitExceeded.selector,
                TestWallets.W8,
                2_000_000_001,
                2_000_000_000,
                320_000_000
            )
        );
        engine.validateTransfer(address(eurt), TestWallets.W1, TestWallets.W8, amount);
    }

    function test_Code13_ReserveAttestationInvalidOnMint() public {
        uint64 validUntil = T0 + 1 days;
        uint256 attested = 10_050 * SCALE; // Cobre apenas +50 EURt além do supply atual (10.000)

        attestation.attestReserve(address(eurt), attested, validUntil, keccak256("POR_REPORT_V1"));
        vm.prank(governance);
        eurt.setReserveAttestation(address(attestation), "ENABLE_POR_V1");

        // Mint de 100 EURt excede lastro -> código 13
        uint256 mintAmount = 100 * SCALE;
        IComplianceEngine.ComplianceDiagnosis memory d =
            engine.simulateTransfer(address(eurt), address(0), TestWallets.W2, mintAmount);
        assertFalse(d.allowed);
        assertEq(d.primaryCode, 13);
        assertEq(d.failureMask, 0x1000);

        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.ReserveAttestationInvalid.selector,
                address(eurt),
                10_100 * SCALE,
                attested,
                validUntil
            )
        );
        engine.validateTransfer(address(eurt), address(0), TestWallets.W2, mintAmount);

        // Mint de 50 EURt exatamente no lastro -> OK
        IComplianceEngine.ComplianceDiagnosis memory okDiag =
            engine.simulateTransfer(address(eurt), address(0), TestWallets.W2, 50 * SCALE);
        assertTrue(okDiag.allowed);
        assertEq(okDiag.primaryCode, 0);
        assertEq(okDiag.failureMask, 0);
    }

    // -------------------------------------------------------------------------
    // Exact Boundaries & Edge Cases
    // -------------------------------------------------------------------------

    function test_Boundary_LockupExactSecond() public {
        uint64 lockupUntil = T0 + 12 days + 4 hours;

        // lockupUntil - 1: bloqueia com remainingSeconds == 1
        vm.warp(lockupUntil - 1);
        IComplianceEngine.ComplianceDiagnosis memory dBefore =
            engine.simulateTransfer(address(eurt), TestWallets.W6, TestWallets.W2, 10 * SCALE);
        assertFalse(dBefore.allowed);
        assertEq(dBefore.primaryCode, 11);
        assertEq(dBefore.lockupRemainingSeconds, 1);

        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.SenderLockupActive.selector,
                TestWallets.W6,
                lockupUntil,
                uint64(1)
            )
        );
        engine.validateTransfer(address(eurt), TestWallets.W6, TestWallets.W2, 10 * SCALE);

        // block.timestamp == lockupUntil: libera
        vm.warp(lockupUntil);
        IComplianceEngine.ComplianceDiagnosis memory dExact =
            engine.simulateTransfer(address(eurt), TestWallets.W6, TestWallets.W2, 10 * SCALE);
        assertTrue(dExact.allowed);
        assertEq(dExact.primaryCode, 0);
        assertEq(dExact.lockupRemainingSeconds, 0);
        engine.validateTransfer(address(eurt), TestWallets.W6, TestWallets.W2, 10 * SCALE);

        // lockupUntil + 1: permanece liberado
        vm.warp(lockupUntil + 1);
        IComplianceEngine.ComplianceDiagnosis memory dAfter =
            engine.simulateTransfer(address(eurt), TestWallets.W6, TestWallets.W2, 10 * SCALE);
        assertTrue(dAfter.allowed);
        assertEq(dAfter.lockupRemainingSeconds, 0);
    }

    function test_Boundary_ConcentrationExactAtomicUnit() public {
        // W8 tem 1.680 EURt em supply de 10.000 EURt (teto 20% = 2.000 EURt)
        // +320_000_000 (exatamente no teto): passa
        IComplianceEngine.ComplianceDiagnosis memory dExact =
            engine.simulateTransfer(address(eurt), TestWallets.W1, TestWallets.W8, 320_000_000);
        assertTrue(dExact.allowed);
        assertEq(dExact.primaryCode, 0);
        assertEq(dExact.failureMask, 0);
        assertEq(dExact.maxAllowedAmount, 320_000_000);
        engine.validateTransfer(address(eurt), TestWallets.W1, TestWallets.W8, 320_000_000);

        // +320_000_001 (+1 unidade atômica): reverte ConcentrationLimitExceeded
        IComplianceEngine.ComplianceDiagnosis memory dOver =
            engine.simulateTransfer(address(eurt), TestWallets.W1, TestWallets.W8, 320_000_001);
        assertFalse(dOver.allowed);
        assertEq(dOver.primaryCode, 12);
        assertEq(dOver.failureMask, 0x0800);
        assertEq(dOver.maxAllowedAmount, 320_000_000);

        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.ConcentrationLimitExceeded.selector,
                TestWallets.W8,
                2_000_000_001,
                2_000_000_000,
                320_000_000
            )
        );
        engine.validateTransfer(address(eurt), TestWallets.W1, TestWallets.W8, 320_000_001);

        // Carteira já acima do teto (liquidityHolder com 7.170 EURt): maxAllowedAmount == 0
        IComplianceEngine.ComplianceDiagnosis memory dAlreadyOver =
            engine.simulateTransfer(address(eurt), TestWallets.W1, liquidityHolder, 1);
        assertFalse(dAlreadyOver.allowed);
        assertEq(dAlreadyOver.primaryCode, 12);
        assertEq(dAlreadyOver.maxAllowedAmount, 0);
    }

    function test_SelfTransferExemptsConcentrationButEnforcesKycAndLockup() public view {
        // W1 -> W1: permitido
        IComplianceEngine.ComplianceDiagnosis memory dW1 =
            engine.simulateTransfer(address(eurt), TestWallets.W1, TestWallets.W1, 100 * SCALE);
        assertTrue(dW1.allowed);

        // liquidityHolder (71,7% do supply) -> liquidityHolder: autotransferência não dispara concentração
        IComplianceEngine.ComplianceDiagnosis memory dWhale =
            engine.simulateTransfer(address(eurt), liquidityHolder, liquidityHolder, 100 * SCALE);
        assertTrue(dWhale.allowed);
        assertEq(dWhale.failureMask, 0);

        // W6 -> W6 (em carência): respeita carência (código 11)
        IComplianceEngine.ComplianceDiagnosis memory dW6 =
            engine.simulateTransfer(address(eurt), TestWallets.W6, TestWallets.W6, 10 * SCALE);
        assertFalse(dW6.allowed);
        assertEq(dW6.primaryCode, 11);
        assertEq(dW6.failureMask, 0x0400);

        // W5 -> W5 (KYC expirado): dispara 5 e 8 (0x0090)
        IComplianceEngine.ComplianceDiagnosis memory dW5 =
            engine.simulateTransfer(address(eurt), TestWallets.W5, TestWallets.W5, 10 * SCALE);
        assertFalse(dW5.allowed);
        assertEq(dW5.primaryCode, 5);
        assertEq(dW5.failureMask, 0x0090);
        assertEq(dW5.kycExpiredSinceSeconds, 3 days);
        assertEq(dW5.recipientKycExpiredSinceSeconds, 3 days);
    }

    function test_SimultaneousSenderAndRecipientKycExpirationPopulatesBothFields() public {
        // W9 (expirada há 5d) -> W5 (expirada há 3d)
        IComplianceEngine.ComplianceDiagnosis memory d =
            engine.simulateTransfer(address(eurt), TestWallets.W9, TestWallets.W5, 10 * SCALE);
        assertFalse(d.allowed);
        assertEq(d.primaryCode, 5);
        assertEq(d.kycExpiredSinceSeconds, 5 days);
        assertEq(d.recipientKycExpiredSinceSeconds, 3 days);

        // Fronteira: remetente expira exatamente em block.timestamp (0s) e destinatário expirou há 3d
        address senderJustExpired = makeAddr("senderJustExpired");
        vm.prank(compliance);
        registry.setIdentity(senderJustExpired, TestWallets.JURISDICTION_BR, 0, T0 + 10);

        vm.warp(T0 + 10);
        IComplianceEngine.ComplianceDiagnosis memory dBoundary =
            engine.simulateTransfer(address(eurt), senderJustExpired, TestWallets.W5, 10 * SCALE);
        assertFalse(dBoundary.allowed);
        assertEq(dBoundary.primaryCode, 5);
        assertEq(dBoundary.failureMask, 0x0090); // bits 4 (5) e 7 (8)
        assertEq(dBoundary.kycExpiredSinceSeconds, 0);
        assertEq(dBoundary.recipientKycExpiredSinceSeconds, 3 days + 10);
    }

    function test_EnforceConcentrationOnMintPolicy() public {
        // Padrão false: mint de 500 EURt para W8 passa mesmo excedendo 20%
        IComplianceEngine.ComplianceDiagnosis memory dOff =
            engine.simulateTransfer(address(eurt), address(0), TestWallets.W8, 500 * SCALE);
        assertTrue(dOff.allowed);

        // Ativa enforceConcentrationOnMint:
        // S = 10_000, B = 1_680, bps = 2000 -> x_max = (10_000 * 2000 - 1_680 * 10_000) / 8_000 = 400 EURt
        vm.expectEmit(true, false, false, true);
        emit IComplianceEngine.MintConcentrationPolicyUpdated(true, governance, T0);
        vm.prank(governance);
        engine.setEnforceConcentrationOnMint(true);

        IComplianceEngine.ComplianceDiagnosis memory dOn =
            engine.simulateTransfer(address(eurt), address(0), TestWallets.W8, 500 * SCALE);
        assertFalse(dOn.allowed);
        assertEq(dOn.primaryCode, 12);
        assertEq(dOn.failureMask, 0x0800);
        assertEq(dOn.maxAllowedAmount, 400 * SCALE);

        // Fronteira exata: emitir exatamente maxAllowedAmount (400 EURt) passa!
        IComplianceEngine.ComplianceDiagnosis memory dExact =
            engine.simulateTransfer(address(eurt), address(0), TestWallets.W8, 400 * SCALE);
        assertTrue(dExact.allowed);
        assertEq(dExact.primaryCode, 0);
        assertEq(dExact.failureMask, 0);
        assertEq(dExact.maxAllowedAmount, 400 * SCALE);

        // +1 unidade atômica acima (400,000001 EURt) falha com código 12 e maxAllowedAmount == 400 EURt
        IComplianceEngine.ComplianceDiagnosis memory dOver =
            engine.simulateTransfer(address(eurt), address(0), TestWallets.W8, 400 * SCALE + 1);
        assertFalse(dOver.allowed);
        assertEq(dOver.primaryCode, 12);
        assertEq(dOver.failureMask, 0x0800);
        assertEq(dOver.maxAllowedAmount, 400 * SCALE);

        // Executa o mint exato de 400 EURt on-chain e verifica sucesso (1_680 + 400 = 2_080 == 20% de 10_400)
        vm.prank(issuer);
        eurt.mint(TestWallets.W8, 400 * SCALE);
        assertEq(eurt.balanceOf(TestWallets.W8), 2_080 * SCALE);
        assertEq(eurt.totalSupply(), 10_400 * SCALE);
    }

    function test_EnforceConcentrationOnMint_ZeroTotalSupplyReturnsZeroMaxAllowed() public {
        RegulatedToken freshToken = new RegulatedToken(
            "Libra Tokenizada Ficticia",
            "GBPt",
            1 days,
            admin,
            issuer,
            governance,
            governance,
            address(engine)
        );
        assertEq(freshToken.totalSupply(), 0);

        vm.prank(governance);
        engine.setEnforceConcentrationOnMint(true);

        // Com totalSupply == 0 e bps == 2000 (< 10_000), nenhum mint satisfaz concentração e maxAllowedAmount == 0
        IComplianceEngine.ComplianceDiagnosis memory d =
            engine.simulateTransfer(address(freshToken), address(0), TestWallets.W2, 100 * SCALE);
        assertFalse(d.allowed);
        assertEq(d.primaryCode, 12);
        assertEq(d.failureMask, 0x0800);
        assertEq(d.maxAllowedAmount, 0);

        vm.prank(issuer);
        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.ConcentrationLimitExceeded.selector,
                TestWallets.W2,
                100 * SCALE,
                20 * SCALE,
                0
            )
        );
        freshToken.mint(TestWallets.W2, 100 * SCALE);
    }

    function test_SimulateTransfer_ExtremeMaxUint256NeverRevertsWithPanic() public {
        // 1) P2P com amount == type(uint256).max -> código 12 sem Panic(0x11)
        IComplianceEngine.ComplianceDiagnosis memory dP2p =
            engine.simulateTransfer(address(eurt), TestWallets.W1, TestWallets.W2, type(uint256).max);
        assertFalse(dP2p.allowed);
        assertEq(dP2p.primaryCode, 12);
        assertEq(dP2p.failureMask, 0x0800);
        assertEq(dP2p.maxAllowedAmount, 1_900 * SCALE);

        // 2) Mint com enforceConcentrationOnMint == true e reserveAttestation ativa -> bits 12 | 13 sem Panic(0x11)
        attestation.attestReserve(address(eurt), 50_000 * SCALE, T0 + 1 days, keccak256("POR_EXTREME"));
        vm.startPrank(governance);
        eurt.setReserveAttestation(address(attestation), "ENABLE_POR_EXTREME");
        engine.setEnforceConcentrationOnMint(true);
        vm.stopPrank();

        IComplianceEngine.ComplianceDiagnosis memory dMintBoth =
            engine.simulateTransfer(address(eurt), address(0), TestWallets.W8, type(uint256).max);
        assertFalse(dMintBoth.allowed);
        assertEq(dMintBoth.primaryCode, 12);
        assertEq(dMintBoth.failureMask, 0x1800); // códigos 12 e 13 simultâneos
        assertEq(dMintBoth.maxAllowedAmount, 400 * SCALE);

        // 3) Mint com enforceConcentrationOnMint == false e reserveAttestation ativa -> código 13 sem Panic(0x11)
        vm.prank(governance);
        engine.setEnforceConcentrationOnMint(false);

        IComplianceEngine.ComplianceDiagnosis memory dMintPor =
            engine.simulateTransfer(address(eurt), address(0), TestWallets.W2, type(uint256).max);
        assertFalse(dMintPor.allowed);
        assertEq(dMintPor.primaryCode, 13);
        assertEq(dMintPor.failureMask, 0x1000);
    }

    // -------------------------------------------------------------------------
    // Multi-Failure Scenarios M1..M6 (docs/02-matriz-decisoes.md)
    // -------------------------------------------------------------------------

    function test_MultiFailure_M1_LockupAndConcentration() public {
        // W6 (carência 12d 4h) -> W8 (só comporta 320 EURt) com 500 EURt
        // Bits: 11 (0x0400) | 12 (0x0800) = 0x0C00, primaryCode = 11
        IComplianceEngine.ComplianceDiagnosis memory d =
            engine.simulateTransfer(address(eurt), TestWallets.W6, TestWallets.W8, 500 * SCALE);

        assertFalse(d.allowed);
        assertEq(d.failureMask, 0x0C00);
        assertEq(d.primaryCode, 11);
        assertEq(d.lockupRemainingSeconds, 12 days + 4 hours);
        assertEq(d.maxAllowedAmount, 320 * SCALE);

        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.SenderLockupActive.selector,
                TestWallets.W6,
                T0 + 12 days + 4 hours,
                uint64(12 days + 4 hours)
            )
        );
        engine.validateTransfer(address(eurt), TestWallets.W6, TestWallets.W8, 500 * SCALE);
    }

    function test_MultiFailure_M2_ExpiredJurisdictionLockup() public {
        // W9 (expirada -5d + jurisdição 999 + carência +10d) -> W2 com 10 EURt
        // Bits: 5 (0x0010) | 9 (0x0100) | 11 (0x0400) = 0x0510, primaryCode = 5
        IComplianceEngine.ComplianceDiagnosis memory d =
            engine.simulateTransfer(address(eurt), TestWallets.W9, TestWallets.W2, 10 * SCALE);

        assertFalse(d.allowed);
        assertEq(d.failureMask, 0x0510);
        assertEq(d.primaryCode, 5);
        assertEq(d.kycExpiredSinceSeconds, 5 days);
        assertEq(d.senderJurisdiction, TestWallets.JURISDICTION_RESTRICTED);
        assertEq(d.lockupRemainingSeconds, 10 days);

        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.SenderKycExpired.selector,
                TestWallets.W9,
                T0 - 5 days,
                uint64(5 days)
            )
        );
        engine.validateTransfer(address(eurt), TestWallets.W9, TestWallets.W2, 10 * SCALE);
    }

    function test_MultiFailure_M3_SenderExpiredRecipientRevokedConcentration() public {
        // W5 (expirada -3d) -> W4 (revogada, saldo 100 EURt) com 1.901 EURt (excede teto 2.000 EURt)
        // Bits: 5 (0x0010) | 7 (0x0040) | 12 (0x0800) = 0x0850, primaryCode = 5
        uint256 amount = 1_901 * SCALE;
        IComplianceEngine.ComplianceDiagnosis memory d =
            engine.simulateTransfer(address(eurt), TestWallets.W5, TestWallets.W4, amount);

        assertFalse(d.allowed);
        assertEq(d.failureMask, 0x0850);
        assertEq(d.primaryCode, 5);
        assertEq(d.kycExpiredSinceSeconds, 3 days);
        assertEq(d.maxAllowedAmount, 1_900 * SCALE);

        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.SenderKycExpired.selector,
                TestWallets.W5,
                T0 - 3 days,
                uint64(3 days)
            )
        );
        engine.validateTransfer(address(eurt), TestWallets.W5, TestWallets.W4, amount);
    }

    function test_MultiFailure_M4_ZeroAmountAndBothUnregistered() public {
        // W3 (NONE) -> otherUnregistered (NONE) com 0 EURt
        // Bits: 2 (0x0002) | 3 (0x0004) | 6 (0x0020) = 0x0026, primaryCode = 2
        IComplianceEngine.ComplianceDiagnosis memory d =
            engine.simulateTransfer(address(eurt), TestWallets.W3, otherUnregistered, 0);

        assertFalse(d.allowed);
        assertEq(d.failureMask, 0x0026);
        assertEq(d.primaryCode, 2);
        assertEq(d.senderJurisdiction, 0);
        assertEq(d.recipientJurisdiction, 0);

        vm.expectRevert(IComplianceEngine.ZeroTransferAmount.selector);
        engine.validateTransfer(address(eurt), TestWallets.W3, otherUnregistered, 0);
    }

    function test_MultiFailure_M5_PausedRecipientJurisdictionConcentration() public {
        vm.prank(governance);
        eurt.pause();

        // Token pausado + W1 -> W7 (jurisdição 999, saldo 100 EURt) com 1.901 EURt (excede teto 2.000)
        // Bits: 1 (0x0001) | 10 (0x0200) | 12 (0x0800) = 0x0A01, primaryCode = 1
        uint256 amount = 1_901 * SCALE;
        IComplianceEngine.ComplianceDiagnosis memory d =
            engine.simulateTransfer(address(eurt), TestWallets.W1, TestWallets.W7, amount);

        assertFalse(d.allowed);
        assertEq(d.failureMask, 0x0A01);
        assertEq(d.primaryCode, 1);
        assertEq(d.recipientJurisdiction, TestWallets.JURISDICTION_RESTRICTED);
        assertEq(d.maxAllowedAmount, 1_900 * SCALE);

        vm.expectRevert(abi.encodeWithSelector(IComplianceEngine.TokenPaused.selector, address(eurt)));
        engine.validateTransfer(address(eurt), TestWallets.W1, TestWallets.W7, amount);
    }

    function test_MultiFailure_M6_MintToExpiredRecipientWithExpiredReserveAttestation() public {
        // Publica atestação já vencida (validUntil = T0 - 1)
        attestation.attestReserve(address(eurt), 50_000 * SCALE, T0 - 1, keccak256("EXPIRED_POR"));
        vm.prank(governance);
        eurt.setReserveAttestation(address(attestation), "ENABLE_POR_FOR_M6");

        // Mint para W5 (expirada -3d) com prova de lastro expirada
        // Bits: 8 (0x0080) | 13 (0x1000) = 0x1080, primaryCode = 8
        uint256 mintAmount = 100 * SCALE;
        IComplianceEngine.ComplianceDiagnosis memory d =
            engine.simulateTransfer(address(eurt), address(0), TestWallets.W5, mintAmount);

        assertFalse(d.allowed);
        assertEq(d.failureMask, 0x1080);
        assertEq(d.primaryCode, 8);
        assertEq(d.kycExpiredSinceSeconds, 3 days);
        assertEq(d.recipientKycExpiredSinceSeconds, 3 days);

        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.RecipientKycExpired.selector,
                TestWallets.W5,
                T0 - 3 days,
                uint64(3 days)
            )
        );
        engine.validateTransfer(address(eurt), address(0), TestWallets.W5, mintAmount);
    }

    // -------------------------------------------------------------------------
    // Layer 2 Audit Trail: auditTransferAttempt
    // -------------------------------------------------------------------------

    function test_AuditTransferAttemptEmitsEventWhenBlockedWithoutMovingBalances() public {
        uint256 w6BalBefore = eurt.balanceOf(TestWallets.W6);
        uint256 w8BalBefore = eurt.balanceOf(TestWallets.W8);

        vm.expectEmit(true, true, true, true);
        emit IComplianceEngine.TransferAttemptBlocked(
            TestWallets.W1, // caller (auditor/usuário) distinto de from/to
            TestWallets.W6,
            TestWallets.W8,
            500 * SCALE,
            11,
            0x0C00,
            T0
        );

        vm.prank(TestWallets.W1);
        IComplianceEngine.ComplianceDiagnosis memory d =
            engine.auditTransferAttempt(address(eurt), TestWallets.W6, TestWallets.W8, 500 * SCALE);

        assertFalse(d.allowed);
        assertEq(d.primaryCode, 11);
        assertEq(d.failureMask, 0x0C00);
        assertEq(eurt.balanceOf(TestWallets.W6), w6BalBefore);
        assertEq(eurt.balanceOf(TestWallets.W8), w8BalBefore);
    }

    function test_AuditTransferAttemptDoesNotEmitWhenAllowed() public {
        vm.recordLogs();
        vm.prank(TestWallets.W1);
        IComplianceEngine.ComplianceDiagnosis memory d =
            engine.auditTransferAttempt(address(eurt), TestWallets.W1, TestWallets.W2, 50 * SCALE);

        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertTrue(d.allowed);
        assertEq(d.primaryCode, 0);
        assertEq(d.failureMask, 0);
        assertEq(logs.length, 0);
    }

    // -------------------------------------------------------------------------
    // Technical Exemptions Segregation: isSystemExempt vs isEscrowContract
    // -------------------------------------------------------------------------

    function test_SystemExemptExemptsRecipientOnlyAndStillBlocksIneligibleSenders() public {
        vm.expectEmit(true, true, false, true);
        emit IComplianceEngine.SystemExemptionUpdated(
            feeCollector,
            true,
            "FEE_COLLECTOR_SYSTEM_EXEMPT",
            governance,
            T0
        );
        vm.prank(governance);
        engine.setSystemExempt(feeCollector, true, "FEE_COLLECTOR_SYSTEM_EXEMPT");

        assertTrue(engine.isSystemExempt(feeCollector));
        assertFalse(engine.isEscrowContract(feeCollector));

        // Remetente aprovado (W1) -> feeCollector (NONE, acima do teto de concentração): PERMITIDO
        IComplianceEngine.ComplianceDiagnosis memory dOk =
            engine.simulateTransfer(address(eurt), TestWallets.W1, feeCollector, 3_000 * SCALE);
        assertTrue(dOk.allowed);
        engine.validateTransfer(address(eurt), TestWallets.W1, feeCollector, 3_000 * SCALE);

        // Remetente em carência (W6) -> feeCollector: BLOQUEADO (código 11)
        IComplianceEngine.ComplianceDiagnosis memory dLockup =
            engine.simulateTransfer(address(eurt), TestWallets.W6, feeCollector, 10 * SCALE);
        assertFalse(dLockup.allowed);
        assertEq(dLockup.primaryCode, 11);
        assertEq(dLockup.failureMask, 0x0400);

        // Remetente revogado (W4) -> feeCollector: BLOQUEADO (código 4)
        IComplianceEngine.ComplianceDiagnosis memory dRevoked =
            engine.simulateTransfer(address(eurt), TestWallets.W4, feeCollector, 10 * SCALE);
        assertFalse(dRevoked.allowed);
        assertEq(dRevoked.primaryCode, 4);

        // feeCollector como REMETENTE -> W2: BLOQUEADO (código 3) pois não é escrow autorizado
        IComplianceEngine.ComplianceDiagnosis memory dFromFee =
            engine.simulateTransfer(address(eurt), feeCollector, TestWallets.W2, 10 * SCALE);
        assertFalse(dFromFee.allowed);
        assertEq(dFromFee.primaryCode, 3);
        assertEq(dFromFee.failureMask, 0x0004);
    }

    function test_EscrowContractDelegatesUserChecksButPreservesGlobalPreRules() public {
        vm.expectEmit(true, true, false, true);
        emit IComplianceEngine.EscrowContractUpdated(
            escrowContract,
            true,
            "SECONDARY_MARKET_ESCROW",
            governance,
            T0
        );
        vm.prank(governance);
        engine.setEscrowContract(escrowContract, true, "SECONDARY_MARKET_ESCROW");

        assertTrue(engine.isEscrowContract(escrowContract));

        // Devolução de principal para carteira revogada (W4) ou expirada (W5): permitida (evita fundos presos)
        assertTrue(
            engine.simulateTransfer(address(eurt), escrowContract, TestWallets.W4, 100 * SCALE).allowed
        );
        assertTrue(
            engine.simulateTransfer(address(eurt), escrowContract, TestWallets.W5, 100 * SCALE).allowed
        );

        // Pré-regra 0B (amount == 0) continua ativa mesmo para escrow
        IComplianceEngine.ComplianceDiagnosis memory dZero =
            engine.simulateTransfer(address(eurt), escrowContract, TestWallets.W2, 0);
        assertFalse(dZero.allowed);
        assertEq(dZero.primaryCode, 2);

        // Pré-regra 0A (pause) continua ativa mesmo para escrow
        vm.prank(governance);
        eurt.pause();
        IComplianceEngine.ComplianceDiagnosis memory dPaused =
            engine.simulateTransfer(address(eurt), escrowContract, TestWallets.W2, 10 * SCALE);
        assertFalse(dPaused.allowed);
        assertEq(dPaused.primaryCode, 1);
    }

    // -------------------------------------------------------------------------
    // Governance & Access Control
    // -------------------------------------------------------------------------

    function test_GovernanceConfigValidationsAndAccessControl() public {
        vm.expectEmit(true, false, false, true);
        emit IComplianceEngine.ConcentrationLimitUpdated(2000, 3500, "POLICY_UPDATE", governance, T0);
        vm.prank(governance);
        engine.setMaxConcentrationBps(3500, "POLICY_UPDATE");
        assertEq(engine.maxConcentrationBps(), 3500);

        vm.startPrank(governance);
        vm.expectRevert(abi.encodeWithSelector(IComplianceEngine.InvalidConcentrationBps.selector, uint16(0)));
        engine.setMaxConcentrationBps(0, "ZERO");

        vm.expectRevert(
            abi.encodeWithSelector(IComplianceEngine.InvalidConcentrationBps.selector, uint16(10_001))
        );
        engine.setMaxConcentrationBps(10_001, "OVER");

        vm.expectRevert(IComplianceEngine.EmptyReason.selector);
        engine.setMaxConcentrationBps(2500, "");

        vm.expectRevert(IComplianceEngine.InvalidAddress.selector);
        engine.setSystemExempt(address(0), true, "ZERO_ADDR");

        vm.expectRevert(IComplianceEngine.EmptyReason.selector);
        engine.setSystemExempt(feeCollector, true, "");

        vm.expectRevert(IComplianceEngine.InvalidAddress.selector);
        engine.setEscrowContract(address(0), true, "ZERO_ADDR");

        vm.expectRevert(IComplianceEngine.EmptyReason.selector);
        engine.setEscrowContract(escrowContract, true, "");
        vm.stopPrank();

        bytes32 govRole = engine.GOVERNANCE_ROLE();
        vm.startPrank(unauthorized);
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector,
                unauthorized,
                govRole
            )
        );
        engine.setMaxConcentrationBps(1500, "UNAUTH");

        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector,
                unauthorized,
                govRole
            )
        );
        engine.setEnforceConcentrationOnMint(true);

        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector,
                unauthorized,
                govRole
            )
        );
        engine.setSystemExempt(feeCollector, true, "UNAUTH");

        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector,
                unauthorized,
                govRole
            )
        );
        engine.setEscrowContract(escrowContract, true, "UNAUTH");
        vm.stopPrank();
    }
}
