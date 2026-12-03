// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";

import {IdentityRegistry} from "../../src/IdentityRegistry.sol";
import {ComplianceEngine} from "../../src/ComplianceEngine.sol";
import {RegulatedToken} from "../../src/RegulatedToken.sol";
import {ReserveAttestation} from "../../src/ReserveAttestation.sol";
import {IComplianceEngine} from "../../src/interfaces/IComplianceEngine.sol";
import {TestWallets} from "../../script/TestWallets.sol";

/// @title ReserveAttestationFuzzTest
/// @notice Testes stateless fuzzing (Fase 8) comprovando:
///         - FUZZ-06: Paridade absoluta entre `isReserveValid`, `ComplianceEngine.simulateTransfer` (Código 13)
///           e `RegulatedToken.mint` para combinações aleatórias de lastro, oferta, validade e tempo;
///         - FUZZ-07: Pausa automática garantida por déficit ou expiração via `publishAttestation` ou
///           `checkAndEnforceReserve` permissionless sempre que `autoPauseEnabled == true` e `currentSupply > 0`.
contract ReserveAttestationFuzzTest is Test {
    uint64 internal constant T0 = 1_700_000_000;

    address internal admin = makeAddr("admin");
    address internal compliance = makeAddr("compliance");
    address internal issuer = makeAddr("issuer");
    address internal governance = makeAddr("governance");
    address internal attester = makeAddr("attester");

    IdentityRegistry internal registry;
    ComplianceEngine internal engine;
    RegulatedToken internal token;
    ReserveAttestation internal attestation;

    function setUp() public {
        vm.warp(T0);

        uint16[] memory initialJurisdictions = new uint16[](2);
        initialJurisdictions[0] = TestWallets.JURISDICTION_BR;
        initialJurisdictions[1] = TestWallets.JURISDICTION_PT;

        registry = new IdentityRegistry(1 days, admin, compliance, initialJurisdictions);
        engine = new ComplianceEngine(1 days, admin, governance, address(registry), 2000);
        token = new RegulatedToken(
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
        token.setReserveAttestation(address(attestation), "Attach fuzz ReserveAttestation");
        attestation.setAutoPauseEnabled(address(token), true, "Enable fuzz auto-pause");
        vm.stopPrank();

        bytes32 pauserRole = token.PAUSER_ROLE();
        vm.prank(admin);
        token.grantRole(pauserRole, address(attestation));

        // KYC de longo prazo para isolar a avaliação da Regra 5 durante o fuzzing
        vm.prank(compliance);
        registry.setIdentity(TestWallets.W1, TestWallets.JURISDICTION_BR, 0, T0 + 1000 days);
    }

    /// @notice FUZZ-06: Paridade total entre `isReserveValid`, `simulateTransfer` (Código 13) e `mint`.
    function testFuzz_ReserveValidityAndMintEnforcement(
        uint256 attestedReserve,
        uint256 requestedSupply,
        uint64 validDuration,
        uint64 warpDelta
    ) public {
        attestedReserve = bound(attestedReserve, 0, 1e18);
        requestedSupply = bound(requestedSupply, 1, 1e18);
        validDuration = uint64(bound(validDuration, 1, 365 days));
        warpDelta = uint64(bound(warpDelta, 0, 400 days));

        uint64 validUntil = T0 + validDuration;

        // Publica atestação inicial (supply atual é 0, logo não dispara auto-pausa)
        vm.prank(attester);
        attestation.publishAttestation(
            address(token),
            attestedReserve,
            validUntil,
            keccak256(abi.encode(attestedReserve, validUntil))
        );
        assertFalse(token.paused());

        // Avança o tempo para testar antes, exatamente na fronteira e depois de validUntil
        uint64 currentTime = T0 + warpDelta;
        vm.warp(currentTime);

        bool expectedValid = (currentTime < validUntil) && (attestedReserve >= requestedSupply);
        bool actualValid = attestation.isReserveValid(address(token), requestedSupply);
        assertEq(actualValid, expectedValid, "isReserveValid mismatch");

        IComplianceEngine.ComplianceDiagnosis memory diag = engine.simulateTransfer(
            address(token),
            address(0),
            TestWallets.W1,
            requestedSupply
        );

        if (expectedValid) {
            assertTrue(diag.allowed, "simulateTransfer should allow valid mint");
            assertEq(diag.primaryCode, 0);
            assertEq(diag.failureMask, 0);

            vm.prank(issuer);
            token.mint(TestWallets.W1, requestedSupply);
            assertEq(token.totalSupply(), requestedSupply);
        } else {
            assertFalse(diag.allowed, "simulateTransfer should block invalid mint");
            assertEq(diag.primaryCode, 13, "primaryCode must be 13 (ReserveAttestationInvalid)");
            assertEq(diag.failureMask, uint16(0x1000), "failureMask must be 0x1000");

            vm.expectRevert(
                abi.encodeWithSelector(
                    IComplianceEngine.ReserveAttestationInvalid.selector,
                    address(token),
                    requestedSupply,
                    attestedReserve,
                    validUntil
                )
            );
            vm.prank(issuer);
            token.mint(TestWallets.W1, requestedSupply);
            assertEq(token.totalSupply(), 0);
        }
    }

    /// @notice FUZZ-07: Com `autoPauseEnabled == true` e `currentSupply > 0`, qualquer déficit ou expiração
    ///         sempre pausa o token atomicamente (via `publishAttestation` ou `checkAndEnforceReserve`).
    function testFuzz_AutoPauseAlwaysTriggersOnDeficitOrExpiry(
        uint256 initialSupply,
        uint256 nextAttestedReserve,
        uint64 validDuration,
        uint64 warpDelta,
        address caller
    ) public {
        initialSupply = bound(initialSupply, 1, 1e15);
        nextAttestedReserve = bound(nextAttestedReserve, 0, 2e15);
        validDuration = uint64(bound(validDuration, 1, 365 days));
        warpDelta = uint64(bound(warpDelta, 0, 400 days));
        vm.assume(caller != address(0));

        // 1. Atestação inicial saudável e emissão de `initialSupply`
        vm.prank(attester);
        attestation.publishAttestation(
            address(token),
            initialSupply,
            T0 + 365 days,
            keccak256(abi.encode("INIT", initialSupply))
        );

        vm.prank(issuer);
        token.mint(TestWallets.W1, initialSupply);
        assertEq(token.totalSupply(), initialSupply);
        assertFalse(token.paused());

        // 2. Nova atestação (pode ser deficitária ou saudável)
        uint64 validUntil = T0 + validDuration;
        vm.prank(attester);
        attestation.publishAttestation(
            address(token),
            nextAttestedReserve,
            validUntil,
            keccak256(abi.encode("NEXT", nextAttestedReserve, validUntil))
        );

        bool pausedImmediately = token.paused();
        if (nextAttestedReserve < initialSupply) {
            assertTrue(pausedImmediately, "Deficit publish must immediately auto-pause");
        } else {
            assertFalse(pausedImmediately, "Healthy publish must not pause");
        }

        // 3. Avança o relógio e executa o watchdog permissionless
        vm.warp(T0 + warpDelta);

        bool validNow = attestation.isReserveValid(address(token), initialSupply);
        (
            bool healthyBefore,
            ReserveAttestation.AutoPauseReason reasonBefore,
            uint256 supplyBefore,
            uint256 reserveBefore,
            uint64 validUntilBefore,
            bool tokenPausedBefore
        ) = attestation.getReserveHealth(address(token));

        assertEq(healthyBefore, validNow);
        assertEq(supplyBefore, initialSupply);
        assertEq(reserveBefore, nextAttestedReserve);
        assertEq(validUntilBefore, validUntil);
        assertEq(tokenPausedBefore, pausedImmediately);

        vm.prank(caller);
        bool watchdogTriggered = attestation.checkAndEnforceReserve(address(token));

        if (!validNow) {
            assertFalse(healthyBefore);
            assertTrue(reasonBefore != ReserveAttestation.AutoPauseReason.NONE);
            assertTrue(token.paused(), "Token must be paused whenever reserve is invalid");
            assertEq(
                watchdogTriggered,
                !pausedImmediately,
                "Watchdog must return true iff it performed the pause transition"
            );

            // Idempotência pós-pausa
            vm.prank(caller);
            assertFalse(attestation.checkAndEnforceReserve(address(token)));
        } else {
            assertTrue(healthyBefore);
            assertEq(uint8(reasonBefore), uint8(ReserveAttestation.AutoPauseReason.NONE));
            assertFalse(watchdogTriggered);
            assertFalse(token.paused());
        }
    }
}
