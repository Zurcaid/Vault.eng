// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {IAccessControlDefaultAdminRules} from "@openzeppelin/contracts/access/extensions/IAccessControlDefaultAdminRules.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {IdentityRegistry} from "../../src/IdentityRegistry.sol";
import {ComplianceEngine} from "../../src/ComplianceEngine.sol";
import {RegulatedToken} from "../../src/RegulatedToken.sol";
import {SecondaryMarket} from "../../src/SecondaryMarket.sol";
import {ReserveAttestation} from "../../src/ReserveAttestation.sol";
import {ProtocolTimelock} from "../../src/ProtocolTimelock.sol";
import {IReserveAttestation} from "../../src/interfaces/IReserveAttestation.sol";
import {TestWallets} from "../../script/TestWallets.sol";

/// @title GovernanceTimelockTest
/// @notice Suíte dedicada da Fase 1 (Prioridade 5) comprovando:
///         1) Ciclo completo `schedule -> revert antes do delay (48h) -> vm.warp -> execute`
///            para `setMaxConcentrationBps`, `setFeeConfig` e `setComplianceEngine`;
///         2) Recusa de chamada direta por EOA não-timelock em funções exclusivas de `GOVERNANCE_ROLE`;
///         3) Transferência de admin em 2 etapas (`beginDefaultAdminTransfer -> delay -> acceptDefaultAdminTransfer`);
///         4) Regressão AUD8-01: revogar `PAUSER_ROLE` do `ReserveAttestation` e publicar déficit conclui sem revert
///            emitindo `AutoPauseFailed` (sem DoS na atestação);
///         5) Pausa emergencial imediata (`PAUSER_ROLE` sem delay) vs. `unpause()` sujeito ao `ProtocolTimelock`.
contract GovernanceTimelockTest is Test {
    uint64 internal constant T0 = 1_700_000_000;
    uint256 internal constant PROD_TIMELOCK_DELAY = 48 hours; // 172_800 s
    uint48 internal constant ADMIN_TRANSFER_DELAY = 48 hours;
    uint256 internal constant SCALE = TestWallets.TOKEN_SCALE;

    address internal admin = makeAddr("admin");
    address internal newAdmin = makeAddr("newAdmin");
    address internal compliance = makeAddr("compliance");
    address internal issuer = makeAddr("issuer");
    address internal governanceOps = makeAddr("governanceOps");
    address internal attester = makeAddr("attester");
    address internal feeCollector = makeAddr("feeCollector");
    address internal unauthorized = makeAddr("unauthorized");

    ProtocolTimelock internal timelock;
    IdentityRegistry internal registry;
    ComplianceEngine internal engine;
    RegulatedToken internal eurt;
    SecondaryMarket internal market;
    ReserveAttestation internal attestation;

    function setUp() public {
        vm.warp(T0);

        address[] memory proposers = new address[](1);
        proposers[0] = governanceOps;
        address[] memory executors = new address[](1);
        executors[0] = governanceOps;

        timelock = new ProtocolTimelock(PROD_TIMELOCK_DELAY, proposers, executors, address(0));

        uint16[] memory initialJurisdictions = new uint16[](3);
        initialJurisdictions[0] = TestWallets.JURISDICTION_BR;
        initialJurisdictions[1] = TestWallets.JURISDICTION_PT;
        initialJurisdictions[2] = TestWallets.JURISDICTION_DE;

        registry = new IdentityRegistry(ADMIN_TRANSFER_DELAY, admin, compliance, initialJurisdictions);
        engine = new ComplianceEngine(ADMIN_TRANSFER_DELAY, admin, address(timelock), address(registry), 2000);
        eurt = new RegulatedToken(
            "Euro Tokenizado",
            "EURt",
            ADMIN_TRANSFER_DELAY,
            admin,
            issuer,
            address(timelock),
            governanceOps,
            address(engine)
        );
        market = new SecondaryMarket(
            ADMIN_TRANSFER_DELAY,
            admin,
            address(timelock),
            feeCollector,
            50,
            50,
            50
        );
        attestation = new ReserveAttestation(
            ADMIN_TRANSFER_DELAY,
            admin,
            attester,
            address(timelock)
        );

        // Concede PAUSER_ROLE ao módulo ReserveAttestation (Least Privilege: sem GOVERNANCE_ROLE)
        bytes32 pauserRole = eurt.PAUSER_ROLE();
        vm.prank(admin);
        eurt.grantRole(pauserRole, address(attestation));

        // Cadastra W1 para testes de mint/lastro
        vm.prank(compliance);
        registry.setIdentity(TestWallets.W1, TestWallets.JURISDICTION_BR, 0, T0 + 365 days);
    }

    // -------------------------------------------------------------------------
    // 1. Ciclo Timelock 48h: setMaxConcentrationBps, setFeeConfig, setComplianceEngine
    // -------------------------------------------------------------------------

    function test_Timelock48h_ScheduleRevertsEarlyThenExecutes_SetMaxConcentrationBps() public {
        bytes memory payload = abi.encodeCall(
            ComplianceEngine.setMaxConcentrationBps,
            (2500, "TIMELOCK_CONCENTRATION_25_PCT")
        );
        bytes32 salt = keccak256("SALT_CONCENTRATION_1");
        bytes32 opId = timelock.hashOperation(address(engine), 0, payload, bytes32(0), salt);

        vm.prank(governanceOps);
        timelock.schedule(address(engine), 0, payload, bytes32(0), salt, PROD_TIMELOCK_DELAY);
        assertTrue(timelock.isOperationPending(opId));
        assertFalse(timelock.isOperationReady(opId));

        // Tentativa 1 segundo antes das 48h deve reverter
        vm.warp(T0 + PROD_TIMELOCK_DELAY - 1);
        vm.prank(governanceOps);
        vm.expectRevert(
            abi.encodeWithSelector(
                TimelockController.TimelockUnexpectedOperationState.selector,
                opId,
                bytes32(1 << uint8(TimelockController.OperationState.Ready))
            )
        );
        timelock.execute(address(engine), 0, payload, bytes32(0), salt);
        assertEq(engine.maxConcentrationBps(), 2000);

        // Exatamente em T0 + 48h executa com sucesso
        vm.warp(T0 + PROD_TIMELOCK_DELAY);
        assertTrue(timelock.isOperationReady(opId));
        vm.prank(governanceOps);
        timelock.execute(address(engine), 0, payload, bytes32(0), salt);

        assertTrue(timelock.isOperationDone(opId));
        assertEq(engine.maxConcentrationBps(), 2500);
    }

    function test_Timelock48h_ScheduleRevertsEarlyThenExecutes_SetFeeConfig() public {
        bytes memory payload = abi.encodeCall(
            SecondaryMarket.setFeeConfig,
            (75, 25, 60, feeCollector)
        );
        bytes32 salt = keccak256("SALT_FEE_1");
        bytes32 opId = timelock.hashOperation(address(market), 0, payload, bytes32(0), salt);

        vm.prank(governanceOps);
        timelock.schedule(address(market), 0, payload, bytes32(0), salt, PROD_TIMELOCK_DELAY);

        vm.warp(T0 + 24 hours);
        vm.prank(governanceOps);
        vm.expectRevert(
            abi.encodeWithSelector(
                TimelockController.TimelockUnexpectedOperationState.selector,
                opId,
                bytes32(1 << uint8(TimelockController.OperationState.Ready))
            )
        );
        timelock.execute(address(market), 0, payload, bytes32(0), salt);

        vm.warp(T0 + PROD_TIMELOCK_DELAY);
        vm.prank(governanceOps);
        timelock.execute(address(market), 0, payload, bytes32(0), salt);

        (uint16 sFee, uint16 bFee, uint16 pFee, address collector) = market.getFeeConfig();
        assertEq(sFee, 75);
        assertEq(bFee, 25);
        assertEq(pFee, 60);
        assertEq(collector, feeCollector);
    }

    function test_Timelock48h_ScheduleRevertsEarlyThenExecutes_SetComplianceEngine() public {
        ComplianceEngine engineV2 = new ComplianceEngine(
            ADMIN_TRANSFER_DELAY,
            admin,
            address(timelock),
            address(registry),
            3000
        );

        bytes memory payload = abi.encodeCall(
            RegulatedToken.setComplianceEngine,
            (address(engineV2), "TIMELOCK_UPGRADE_V2")
        );
        bytes32 salt = keccak256("SALT_UPGRADE_1");
        bytes32 opId = timelock.hashOperation(address(eurt), 0, payload, bytes32(0), salt);

        vm.prank(governanceOps);
        timelock.schedule(address(eurt), 0, payload, bytes32(0), salt, PROD_TIMELOCK_DELAY);

        vm.warp(T0 + PROD_TIMELOCK_DELAY - 10);
        vm.prank(governanceOps);
        vm.expectRevert(
            abi.encodeWithSelector(
                TimelockController.TimelockUnexpectedOperationState.selector,
                opId,
                bytes32(1 << uint8(TimelockController.OperationState.Ready))
            )
        );
        timelock.execute(address(eurt), 0, payload, bytes32(0), salt);
        assertEq(eurt.engineVersion(), 1);

        vm.warp(T0 + PROD_TIMELOCK_DELAY);
        vm.prank(governanceOps);
        timelock.execute(address(eurt), 0, payload, bytes32(0), salt);

        assertEq(eurt.engineVersion(), 2);
        assertEq(address(eurt.complianceEngine()), address(engineV2));
    }

    // -------------------------------------------------------------------------
    // 2. Recusa de chamada direta por EOA não-timelock em GOVERNANCE_ROLE
    // -------------------------------------------------------------------------

    function test_DirectGovernanceCallsByNonTimelockEOARevert() public {
        bytes32 engineGov = engine.GOVERNANCE_ROLE();
        bytes32 marketGov = market.GOVERNANCE_ROLE();
        bytes32 tokenGov = eurt.GOVERNANCE_ROLE();

        // Mesmo `governanceOps` (proposer/executor do Timelock) não pode burlar o delay
        vm.prank(governanceOps);
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector,
                governanceOps,
                engineGov
            )
        );
        engine.setMaxConcentrationBps(3000, "BYPASS_ATTEMPT");

        vm.prank(admin);
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector,
                admin,
                marketGov
            )
        );
        market.setFeeConfig(10, 10, 10, feeCollector);

        vm.prank(unauthorized);
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector,
                unauthorized,
                tokenGov
            )
        );
        eurt.setReserveAttestation(address(attestation), "BYPASS_ATTEMPT");
    }

    // -------------------------------------------------------------------------
    // 3. Transferência de Admin em 2 Etapas (AccessControlDefaultAdminRules)
    // -------------------------------------------------------------------------

    function test_TwoStepDefaultAdminTransferWithDelay() public {
        assertEq(eurt.defaultAdmin(), admin);
        assertEq(eurt.defaultAdminDelay(), ADMIN_TRANSFER_DELAY);

        // Etapa 1: admin atual inicia transferência
        vm.prank(admin);
        eurt.beginDefaultAdminTransfer(newAdmin);

        (address pending, uint48 scheduleTs) = eurt.pendingDefaultAdmin();
        assertEq(pending, newAdmin);
        assertEq(scheduleTs, T0 + ADMIN_TRANSFER_DELAY);

        // Antes do delay, newAdmin não pode aceitar
        vm.warp(T0 + ADMIN_TRANSFER_DELAY - 1);
        vm.prank(newAdmin);
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControlDefaultAdminRules.AccessControlEnforcedDefaultAdminDelay.selector,
                scheduleTs
            )
        );
        eurt.acceptDefaultAdminTransfer();
        assertEq(eurt.defaultAdmin(), admin);

        // Conta não autorizada não pode aceitar mesmo após o delay
        vm.warp(T0 + ADMIN_TRANSFER_DELAY + 1);
        vm.prank(unauthorized);
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControlDefaultAdminRules.AccessControlInvalidDefaultAdmin.selector,
                unauthorized
            )
        );
        eurt.acceptDefaultAdminTransfer();

        // Etapa 2: newAdmin aceita após o delay -> admin anterior perde DEFAULT_ADMIN_ROLE
        vm.prank(newAdmin);
        eurt.acceptDefaultAdminTransfer();

        assertEq(eurt.defaultAdmin(), newAdmin);
        assertTrue(eurt.hasRole(eurt.DEFAULT_ADMIN_ROLE(), newAdmin));
        assertFalse(eurt.hasRole(eurt.DEFAULT_ADMIN_ROLE(), admin));
    }

    // -------------------------------------------------------------------------
    // 4. Regressão AUD8-01: revogar PAUSER_ROLE do ReserveAttestation não causa DoS
    // -------------------------------------------------------------------------

    function test_Regression_AUD8_01_RevokedPauserRoleEmitsAutoPauseFailedWithoutDoS() public {
        // Anexa ReserveAttestation e habilita autoPauseEnabled via Timelock
        _executeViaTimelock(
            address(eurt),
            abi.encodeCall(RegulatedToken.setReserveAttestation, (address(attestation), "ATTACH_AUD8_01")),
            keccak256("AUD8_ATTACH")
        );
        _executeViaTimelock(
            address(attestation),
            abi.encodeCall(ReserveAttestation.setAutoPauseEnabled, (address(eurt), true, "ENABLE_AUD8_01")),
            keccak256("AUD8_ENABLE")
        );

        // Publica lastro inicial saudável e cunha 1.000 EURt
        uint64 nowTs = uint64(block.timestamp);
        vm.prank(attester);
        attestation.publishAttestation(address(eurt), 1_000 * SCALE, nowTs + 30 days, keccak256("HEALTHY_1"));

        vm.prank(issuer);
        eurt.mint(TestWallets.W1, 1_000 * SCALE);

        // Admin revoga PAUSER_ROLE do ReserveAttestation SEM desabilitar autoPauseEnabled
        bytes32 pauserRole = eurt.PAUSER_ROLE();
        vm.prank(admin);
        eurt.revokeRole(pauserRole, address(attestation));
        assertFalse(eurt.hasRole(pauserRole, address(attestation)));

        // Publicar déficit NÃO reverte mais (mitigação AUD8-01): grava o relatório e emite AutoPauseFailed!
        bytes memory expectedErr = abi.encodeWithSelector(
            IAccessControl.AccessControlUnauthorizedAccount.selector,
            address(attestation),
            pauserRole
        );

        vm.expectEmit(true, false, false, true, address(attestation));
        emit IReserveAttestation.AutoPauseFailed(address(eurt), expectedErr, nowTs);

        vm.prank(attester);
        attestation.publishAttestation(address(eurt), 900 * SCALE, nowTs + 30 days, keccak256("DEFICIT_1"));

        // Token não foi pausado, mas o relatório de déficit foi gravado on-chain e bloqueia novos mints (Regra 5)
        assertFalse(eurt.paused());
        assertEq(attestation.getLatestAttestation(address(eurt)).attestedReserve, 900 * SCALE);
        assertFalse(attestation.isReserveValid(address(eurt), 1_000 * SCALE));

        // Watchdog também falha graciosamente retornando false + emitindo AutoPauseFailed (sem revert)
        vm.expectEmit(true, false, false, true, address(attestation));
        emit IReserveAttestation.AutoPauseFailed(address(eurt), expectedErr, nowTs);
        bool pausedByWatchdog = attestation.checkAndEnforceReserve(address(eurt));
        assertFalse(pausedByWatchdog);
    }

    // -------------------------------------------------------------------------
    // 5. Pausa emergencial imediata (PAUSER_ROLE) vs. unpause() via Timelock
    // -------------------------------------------------------------------------

    function test_EmergencyPauseIsImmediateWhileUnpauseRequiresTimelock() public {
        // Pausa emergencial imediata por governanceOps (PAUSER_ROLE) — sem delay
        vm.prank(governanceOps);
        eurt.pause();
        assertTrue(eurt.paused());

        // governanceOps NÃO pode chamar unpause() diretamente (requer GOVERNANCE_ROLE = Timelock)
        bytes32 tokenGov = eurt.GOVERNANCE_ROLE();
        vm.prank(governanceOps);
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector,
                governanceOps,
                tokenGov
            )
        );
        eurt.unpause();

        // Retomada via ProtocolTimelock (schedule -> 48h -> execute)
        _executeViaTimelock(
            address(eurt),
            abi.encodeCall(RegulatedToken.unpause, ()),
            keccak256("UNPAUSE_TIMELOCK")
        );
        assertFalse(eurt.paused());
    }

    // -------------------------------------------------------------------------
    // Helper interno
    // -------------------------------------------------------------------------

    function _executeViaTimelock(address target, bytes memory data, bytes32 salt) internal {
        vm.prank(governanceOps);
        timelock.schedule(target, 0, data, bytes32(0), salt, PROD_TIMELOCK_DELAY);
        vm.warp(block.timestamp + PROD_TIMELOCK_DELAY);
        vm.prank(governanceOps);
        timelock.execute(target, 0, data, bytes32(0), salt);
    }
}
