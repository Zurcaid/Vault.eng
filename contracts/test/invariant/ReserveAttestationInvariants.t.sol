// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";

import {IdentityRegistry} from "../../src/IdentityRegistry.sol";
import {ComplianceEngine} from "../../src/ComplianceEngine.sol";
import {RegulatedToken} from "../../src/RegulatedToken.sol";
import {ReserveAttestation} from "../../src/ReserveAttestation.sol";
import {TestWallets} from "../../script/TestWallets.sol";

/// @title ReserveAttestationHandler
/// @notice Handler stateful para verificação da Invariante `INV-08` (Prova de Lastro + Pausa Automática + Recuperação Manual).
contract ReserveAttestationHandler is Test {
    uint256 internal constant SCALE = TestWallets.TOKEN_SCALE;

    RegulatedToken public immutable token;
    ReserveAttestation public immutable attestation;
    address public immutable issuer;
    address public immutable governance;
    address public immutable attester;

    address[3] public holders;
    uint256 public reportSeq;

    // Ghost violation flags (jamais podem se tornar `true`)
    bool public ghostViolationUnbackedMint;
    bool public ghostViolationExpiredMint;
    bool public ghostViolationWatchdogFailedToPause;
    bool public ghostViolationAutoUnpause;
    bool public ghostViolationTransferWhilePaused;

    // Contadores de telemetria
    uint256 public callsPublish;
    uint256 public callsMintSuccess;
    uint256 public callsMintBlocked;
    uint256 public callsBurnSuccess;
    uint256 public callsTransferSuccess;
    uint256 public callsTransferBlockedPaused;
    uint256 public callsWatchdogPaused;
    uint256 public callsManualUnpause;
    uint256 public callsWarp;

    constructor(
        RegulatedToken token_,
        ReserveAttestation attestation_,
        address issuer_,
        address governance_,
        address attester_,
        address[3] memory holders_
    ) {
        token = token_;
        attestation = attestation_;
        issuer = issuer_;
        governance = governance_;
        attester = attester_;
        holders = holders_;
    }

    function actPublishAttestation(uint256 reserveMode, uint256 deltaSeed, uint256 durationSeed) external {
        uint256 supply = token.totalSupply();
        uint256 newReserve;
        uint256 mode = reserveMode % 4;

        if (mode == 0) {
            // Exatamente 100% lastreado
            newReserve = supply;
        } else if (mode == 1) {
            // Folga saudável (100% .. +5.000 tokens)
            newReserve = supply + bound(deltaSeed, 1, 5_000 * SCALE);
        } else if (mode == 2 && supply > 0) {
            // Déficit real (< supply) para disparar pausa automática
            newReserve = bound(deltaSeed, 0, supply - 1);
        } else {
            // Reserva fixa arbitrária
            newReserve = bound(deltaSeed, 0, 20_000 * SCALE);
        }

        uint64 validDuration = uint64(bound(durationSeed, 1 hours, 30 days));
        uint64 validUntil = uint64(block.timestamp) + validDuration;
        bool wasPaused = token.paused();

        ++reportSeq;
        bytes32 reportHash = keccak256(abi.encode("INV08_REPORT", reportSeq, newReserve, validUntil));

        vm.prank(attester);
        attestation.publishAttestation(address(token), newReserve, validUntil, reportHash);
        ++callsPublish;

        // Propriedade 1: Reatestar jamais pode despausar automaticamente
        if (wasPaused && !token.paused()) {
            ghostViolationAutoUnpause = true;
        }

        // Propriedade 2: Publicar déficit com autoPauseEnabled == true sempre pausa imediatamente
        if (attestation.autoPauseEnabled(address(token)) && newReserve < supply && !token.paused()) {
            ghostViolationWatchdogFailedToPause = true;
        }
    }

    function actMint(uint256 holderSeed, uint256 amountSeed) external {
        address to = holders[holderSeed % holders.length];
        uint256 amount = bound(amountSeed, 1, 3_000 * SCALE);

        uint256 supplyBefore = token.totalSupply();
        bool validBefore = attestation.isReserveValid(address(token), supplyBefore + amount);
        bool freshBefore = attestation.isAttestationFresh(address(token));
        bool pausedBefore = token.paused();

        vm.prank(issuer);
        try token.mint(to, amount) {
            ++callsMintSuccess;
            ReserveAttestation.ReserveReport memory rep = attestation.getLatestAttestation(address(token));
            if (pausedBefore || !validBefore || token.totalSupply() > rep.attestedReserve) {
                ghostViolationUnbackedMint = true;
            }
            if (!freshBefore || block.timestamp >= rep.validUntil) {
                ghostViolationExpiredMint = true;
            }
        } catch {
            ++callsMintBlocked;
        }
    }

    function actBurn(uint256 holderSeed, uint256 amountSeed) external {
        address from = holders[holderSeed % holders.length];
        uint256 bal = token.balanceOf(from);
        if (bal == 0) return;

        uint256 amount = bound(amountSeed, 1, bal);
        bool pausedBefore = token.paused();

        vm.prank(issuer);
        try token.burn(from, amount) {
            ++callsBurnSuccess;
            if (pausedBefore) {
                ghostViolationTransferWhilePaused = true;
            }
        } catch {}
    }

    function actTransfer(uint256 fromSeed, uint256 toSeed, uint256 amountSeed) external {
        address from = holders[fromSeed % holders.length];
        address to = holders[toSeed % holders.length];
        if (from == to) return;

        uint256 bal = token.balanceOf(from);
        if (bal == 0) return;

        uint256 amount = bound(amountSeed, 1, bal);
        bool pausedBefore = token.paused();
        uint256 fromBefore = bal;
        uint256 toBefore = token.balanceOf(to);

        vm.prank(from);
        try token.transfer(to, amount) returns (bool) {
            ++callsTransferSuccess;
            if (pausedBefore) {
                ghostViolationTransferWhilePaused = true;
            }
        } catch {
            if (pausedBefore) {
                ++callsTransferBlockedPaused;
                if (token.balanceOf(from) != fromBefore || token.balanceOf(to) != toBefore) {
                    ghostViolationTransferWhilePaused = true;
                }
            }
        }
    }

    function actWarpTime(uint256 deltaSeed) external {
        uint64 delta = uint64(bound(deltaSeed, 1 minutes, 15 days));
        vm.warp(block.timestamp + delta);
        ++callsWarp;
    }

    function actWatchdog(uint256 callerSeed) external {
        address caller = holders[callerSeed % holders.length];
        uint256 supply = token.totalSupply();
        bool wasPaused = token.paused();
        bool valid = attestation.isReserveValid(address(token), supply);

        vm.prank(caller);
        bool didPause = attestation.checkAndEnforceReserve(address(token));

        if (wasPaused && !token.paused()) {
            ghostViolationAutoUnpause = true;
        }
        if (attestation.autoPauseEnabled(address(token)) && supply > 0 && !valid) {
            if (!token.paused()) {
                ghostViolationWatchdogFailedToPause = true;
            }
            if (!wasPaused && !didPause) {
                ghostViolationWatchdogFailedToPause = true;
            }
        }
        if (didPause) {
            ++callsWatchdogPaused;
        }
    }

    function actManualGovernanceUnpause() external {
        if (!token.paused()) return;

        // Governança humana só despausa após confirmar saúde do lastro
        (bool healthy, , , , , ) = attestation.getReserveHealth(address(token));
        if (!healthy) return;

        vm.prank(governance);
        token.unpause();
        ++callsManualUnpause;
    }
}

/// @title ReserveAttestationInvariantsTest
/// @notice Suíte stateful de invariantes da Fase 8 comprovando `INV-08`:
///         - Jamais é possível cunhar acima do `attestedReserve` ou com atestação expirada;
///         - Qualquer déficit/expiração acionado pelo watchdog ou por publicação pausa o token atomicamente;
///         - Reatestação nunca despausa automaticamente e nenhuma transferência altera saldos enquanto pausado.
contract ReserveAttestationInvariantsTest is Test {
    uint64 internal constant T0 = 1_700_000_000;
    uint256 internal constant SCALE = TestWallets.TOKEN_SCALE;

    address internal admin = makeAddr("admin");
    address internal compliance = makeAddr("compliance");
    address internal issuer = makeAddr("issuer");
    address internal governance = makeAddr("governance");
    address internal attester = makeAddr("attester");
    address internal treasury = makeAddr("treasury");

    IdentityRegistry internal registry;
    ComplianceEngine internal engine;
    RegulatedToken internal eurt;
    ReserveAttestation internal attestation;
    ReserveAttestationHandler internal handler;

    function setUp() public {
        vm.warp(T0);

        uint16[] memory initialJurisdictions = new uint16[](2);
        initialJurisdictions[0] = TestWallets.JURISDICTION_BR;
        initialJurisdictions[1] = TestWallets.JURISDICTION_PT;

        registry = new IdentityRegistry(1 days, admin, compliance, initialJurisdictions);
        engine = new ComplianceEngine(1 days, admin, governance, address(registry), 2000);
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
        attestation = new ReserveAttestation(1 days, admin, attester, governance);

        vm.startPrank(governance);
        eurt.setReserveAttestation(address(attestation), "Attach INV-08 ReserveAttestation");
        attestation.setAutoPauseEnabled(address(eurt), true, "Enable INV-08 auto-pause");
        vm.stopPrank();

        bytes32 pauserRole = eurt.PAUSER_ROLE();
        vm.prank(admin);
        eurt.grantRole(pauserRole, address(attestation));

        // KYC de longa duração (10 anos) para evitar interferência de expiração de KYC durante warps de 15d
        vm.startPrank(compliance);
        registry.setIdentity(TestWallets.W1, TestWallets.JURISDICTION_BR, 0, T0 + 3650 days);
        registry.setIdentity(TestWallets.W2, TestWallets.JURISDICTION_PT, 0, T0 + 3650 days);
        registry.setIdentity(treasury, TestWallets.JURISDICTION_BR, 0, T0 + 3650 days);
        vm.stopPrank();

        // Lastro inicial de 10.000 EURt e emissão inicial
        vm.prank(attester);
        attestation.publishAttestation(
            address(eurt),
            10_000 * SCALE,
            T0 + 30 days,
            keccak256("INV08_INIT")
        );

        vm.startPrank(issuer);
        eurt.mint(TestWallets.W1, 1_000 * SCALE);
        eurt.mint(TestWallets.W2, 1_000 * SCALE);
        eurt.mint(treasury, 8_000 * SCALE);
        vm.stopPrank();

        address[3] memory holders = [TestWallets.W1, TestWallets.W2, treasury];
        handler = new ReserveAttestationHandler(
            eurt,
            attestation,
            issuer,
            governance,
            attester,
            holders
        );

        targetContract(address(handler));
    }

    /// @notice INV-08: Nenhum mint descoberto/expirado, pausa automática garantida, zero auto-unpause e zero transfer enquanto pausado.
    function invariant_INV08_ReserveBackingAutoPauseAndManualRecovery() public view {
        assertFalse(handler.ghostViolationUnbackedMint(), "INV-08: unbacked mint detected");
        assertFalse(handler.ghostViolationExpiredMint(), "INV-08: expired mint detected");
        assertFalse(handler.ghostViolationWatchdogFailedToPause(), "INV-08: watchdog failed to pause");
        assertFalse(handler.ghostViolationAutoUnpause(), "INV-08: unexpected auto-unpause detected");
        assertFalse(
            handler.ghostViolationTransferWhilePaused(),
            "INV-08: transfer/burn succeeded while paused"
        );

        // Consistência contínua entre getReserveHealth e isReserveValid
        uint256 supply = eurt.totalSupply();
        bool valid = attestation.isReserveValid(address(eurt), supply);
        (
            bool healthy,
            ReserveAttestation.AutoPauseReason reason,
            uint256 reportedSupply,
            ,
            ,
            bool reportedPaused
        ) = attestation.getReserveHealth(address(eurt));

        assertEq(healthy, valid, "INV-08: getReserveHealth.healthy diverged from isReserveValid");
        assertEq(reportedSupply, supply, "INV-08: reported supply mismatch");
        assertEq(reportedPaused, eurt.paused(), "INV-08: reported paused mismatch");
        if (healthy) {
            assertEq(uint8(reason), uint8(ReserveAttestation.AutoPauseReason.NONE));
        } else {
            assertTrue(reason != ReserveAttestation.AutoPauseReason.NONE);
        }
    }

    /// @notice Telemetria determinística comprovando o ciclo completo da INV-08 (déficit, expiração, bloqueio, reatestação e unpause manual).
    function test_INV08_FullReserveLifecycleDeterministicCheck() public {
        // 1. Emissão acima do lastro é bloqueada
        handler.actMint(0, 100 * SCALE);
        assertEq(eurt.totalSupply(), 10_000 * SCALE);

        // 2. Expiração (> 30 dias) + watchdog pausa o token
        handler.actWarpTime(15 days);
        handler.actWarpTime(15 days);
        handler.actWarpTime(1 days);
        handler.actWatchdog(1);
        assertTrue(eurt.paused());

        // 3. Transferência enquanto pausado não altera saldos
        handler.actTransfer(0, 1, 10 * SCALE);
        assertFalse(handler.ghostViolationTransferWhilePaused());

        // 4. Reatestação saudável não despausa automaticamente
        handler.actPublishAttestation(1, 500 * SCALE, 30 days);
        assertTrue(eurt.paused());
        assertFalse(handler.ghostViolationAutoUnpause());

        // 5. Somente governança manual despausa após saúde restaurada
        handler.actManualGovernanceUnpause();
        assertFalse(eurt.paused());

        // 6. Déficit publicado pausa imediatamente
        handler.actPublishAttestation(2, 9_500 * SCALE, 30 days);
        assertTrue(eurt.paused());

        invariant_INV08_ReserveBackingAutoPauseAndManualRecovery();
    }
}
