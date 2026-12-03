// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC165} from "@openzeppelin/contracts/utils/introspection/ERC165.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {IdentityRegistry} from "../../src/IdentityRegistry.sol";
import {ComplianceEngine} from "../../src/ComplianceEngine.sol";
import {RegulatedToken} from "../../src/RegulatedToken.sol";
import {IComplianceEngine} from "../../src/interfaces/IComplianceEngine.sol";
import {IIdentityRegistry} from "../../src/interfaces/IIdentityRegistry.sol";
import {IReserveAttestation} from "../../src/interfaces/IReserveAttestation.sol";
import {TestWallets} from "../../script/TestWallets.sol";

/// @dev Mock minimalista de `IReserveAttestation` (ERC-165) para cobrir também o código 13 no fuzzing de paridade.
contract FuzzMockReserveAttestation is ERC165, IReserveAttestation {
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

        emit ReserveAttested(token, attestedReserve, validUntil, msg.sender, reportHash, uint64(block.timestamp));
    }

    function getLatestAttestation(address token) external view override returns (ReserveReport memory) {
        return _reports[token];
    }

    function isAttestationFresh(address token) external view override returns (bool) {
        return block.timestamp < _reports[token].validUntil;
    }

    function isReserveValid(address token, uint256 requiredSupply) external view override returns (bool) {
        ReserveReport storage r = _reports[token];
        return block.timestamp < r.validUntil && r.attestedReserve >= requiredSupply;
    }
}

/// @title ComplianceFuzzTest
/// @notice Testes stateless fuzzing (Fase 5) para `ComplianceEngine`:
///         1) Paridade absoluta entre `simulateTransfer`, `canTransfer` e `validateTransfer` (incluindo `type(uint256).max`);
///         2) Fronteira exata `maxAllowedAmount` / `maxAllowedAmount + 1` em transferências P2P;
///         3) Fronteira exata `maxAllowedAmount` / `maxAllowedAmount + 1` em `mint` com concentração ativa (incluindo `totalSupply == 0`).
contract ComplianceFuzzTest is Test {
    uint64 internal constant T_INIT = 1_600_000_000;
    uint256 internal constant SCALE = TestWallets.TOKEN_SCALE;

    address internal admin = makeAddr("admin");
    address internal compliance = makeAddr("compliance");
    address internal issuer = makeAddr("issuer");
    address internal governance = makeAddr("governance");
    address internal actorA = makeAddr("actorA");
    address internal actorB = makeAddr("actorB");
    address internal systemExemptAddr = makeAddr("systemExemptAddr");
    address internal escrowAddr = makeAddr("escrowAddr");

    IdentityRegistry internal registry;
    ComplianceEngine internal engine;
    RegulatedToken internal token;
    FuzzMockReserveAttestation internal attestation;

    struct ParityFuzzInput {
        uint8 fromKind;
        uint8 toKind;
        uint8 amountMode;
        uint256 rawAmount;
        bool isPaused;
        uint8 statusA;
        uint8 statusB;
        uint8 jurisdictionSeedA;
        uint8 jurisdictionSeedB;
        uint64 kycOffsetA;
        uint64 kycOffsetB;
        uint64 lockupOffsetA;
        uint64 lockupOffsetB;
        uint64 timeDelta;
        uint16 rawMaxBps;
        bool enforceMintConc;
        bool attachAttestation;
        uint256 attestedReserve;
        uint64 attestationOffset;
    }

    function setUp() public {
        vm.warp(T_INIT);

        uint16[] memory initialJurisdictions = new uint16[](5);
        initialJurisdictions[0] = TestWallets.JURISDICTION_BR;
        initialJurisdictions[1] = TestWallets.JURISDICTION_PT;
        initialJurisdictions[2] = TestWallets.JURISDICTION_DE;
        initialJurisdictions[3] = TestWallets.JURISDICTION_US;
        initialJurisdictions[4] = TestWallets.JURISDICTION_GB;

        registry = new IdentityRegistry(1 days, admin, compliance, initialJurisdictions);
        engine = new ComplianceEngine(1 days, admin, governance, address(registry), 2000);
        token = new RegulatedToken(
            "Euro Tokenizado Ficticio",
            "EURt",
            1 days,
            admin,
            issuer,
            governance,
            governance,
            address(engine)
        );
        attestation = new FuzzMockReserveAttestation();

        vm.startPrank(governance);
        engine.setSystemExempt(systemExemptAddr, true, "FUZZ_SYSTEM_EXEMPT");
        engine.setEscrowContract(escrowAddr, true, "FUZZ_ESCROW");
        vm.stopPrank();
    }

    // -------------------------------------------------------------------------
    // Fuzz 1: Paridade total simulateTransfer <-> canTransfer <-> validateTransfer
    // -------------------------------------------------------------------------

    function testFuzz_SimulateCanValidateParity(ParityFuzzInput calldata input) public {
        // 1. Provisiona liquidez base antes de aplicar estados restritivos
        vm.startPrank(compliance);
        registry.setIdentity(actorA, TestWallets.JURISDICTION_BR, 0, T_INIT + 365 days);
        registry.setIdentity(actorB, TestWallets.JURISDICTION_PT, 0, T_INIT + 365 days);
        vm.stopPrank();

        vm.startPrank(issuer);
        token.mint(actorA, 5_000 * SCALE);
        token.mint(actorB, 1_500 * SCALE);
        vm.stopPrank();

        // 2. Reconfigura identidades aleatórias (NONE / APPROVED / REVOKED, jurisdição, carência e KYC)
        //    Para testar NONE de forma limpa, usamos um endereço novo caso status == 0.
        address resolvedA = _configureActor(
            actorA,
            makeAddr("unregisteredA"),
            input.statusA,
            input.jurisdictionSeedA,
            input.lockupOffsetA,
            input.kycOffsetA
        );
        address resolvedB = _configureActor(
            actorB,
            makeAddr("unregisteredB"),
            input.statusB,
            input.jurisdictionSeedB,
            input.lockupOffsetB,
            input.kycOffsetB
        );

        // 3. Configura parâmetros do motor, pausa e prova de lastro opcional
        uint16 bps = uint16(bound(input.rawMaxBps, 1, 10_000));
        vm.startPrank(governance);
        engine.setMaxConcentrationBps(bps, "FUZZ_CONCENTRATION");
        engine.setEnforceConcentrationOnMint(input.enforceMintConc);
        if (input.attachAttestation) {
            uint64 attValidUntil = T_INIT + uint64(bound(input.attestationOffset, 1, 300 days));
            uint256 attReserve = bound(input.attestedReserve, 0, 20_000 * SCALE);
            attestation.attestReserve(address(token), attReserve, attValidUntil, keccak256("FUZZ_REPORT"));
            token.setReserveAttestation(address(attestation), "FUZZ_ATTACH_RESERVE");
        }
        if (input.isPaused) {
            token.pause();
        }
        vm.stopPrank();

        // 4. Avança o tempo para exercitar KYC válido/expirado e carência ativa/liberada
        uint64 targetTime = T_INIT + uint64(bound(input.timeDelta, 0, 400 days));
        vm.warp(targetTime);

        // 5. Resolve (from, to, amount) incluindo casos extremos até type(uint256).max
        address from = _resolveFrom(input.fromKind, resolvedA, resolvedB);
        address to = _resolveTo(input.toKind, resolvedA, resolvedB);
        uint256 amount = _resolveAmount(input.amountMode, input.rawAmount);

        // 6. simulateTransfer NUNCA pode reverter (nem com Panic(0x11))
        IComplianceEngine.ComplianceDiagnosis memory d = engine.simulateTransfer(address(token), from, to, amount);

        // 7. canTransfer deve ter paridade absoluta com simulateTransfer
        (bool canAllowed, uint8 canPrimaryCode, uint16 canFailureMask) = engine.canTransfer(
            address(token),
            from,
            to,
            amount
        );
        assertEq(canAllowed, d.allowed, "canTransfer.allowed mismatch");
        assertEq(canPrimaryCode, d.primaryCode, "canTransfer.primaryCode mismatch");
        assertEq(canFailureMask, d.failureMask, "canTransfer.failureMask mismatch");

        // 8. Invariantes estruturais de allowed / failureMask / primaryCode
        assertEq(d.allowed, d.failureMask == 0, "allowed must equal (failureMask == 0)");
        assertEq(d.allowed, d.primaryCode == 0, "allowed must equal (primaryCode == 0)");

        // 9. validateTransfer deve reverter com o seletor exato correspondente ao primaryCode ou nunca reverter se allowed
        (bool ok, bytes memory ret) = address(engine).staticcall(
            abi.encodeCall(IComplianceEngine.validateTransfer, (address(token), from, to, amount))
        );

        if (d.allowed) {
            assertTrue(ok, "validateTransfer reverted when diagnosis.allowed == true");
            assertEq(ret.length, 0, "unexpected return data on allowed validateTransfer");
        } else {
            uint8 expectedPrimaryCode = _lsbPlusOne(d.failureMask);
            assertEq(d.primaryCode, expectedPrimaryCode, "primaryCode != lsb(failureMask) + 1");
            assertFalse(ok, "validateTransfer succeeded when diagnosis.allowed == false");
            assertGe(ret.length, 4, "revert data shorter than 4-byte selector");

            bytes4 actualSelector;
            assembly {
                actualSelector := mload(add(ret, 32))
            }
            assertEq(
                actualSelector,
                _expectedSelector(d.primaryCode),
                "validateTransfer reverted with wrong custom error selector"
            );
        }
    }

    // -------------------------------------------------------------------------
    // Fuzz 2: Fronteira exata de concentração P2P (maxAllowed vs maxAllowed + 1)
    // -------------------------------------------------------------------------

    function testFuzz_ConcentrationMaxAllowedIsExactBoundary_P2P(
        uint256 rawSupply,
        uint16 rawBps,
        uint256 rawRecipientBal,
        uint256 rawAmount
    ) public {
        uint256 totalSupply = bound(rawSupply, 1, 1e24);
        uint16 bps = uint16(bound(rawBps, 1, 10_000));
        uint256 recipientBal = bound(rawRecipientBal, 0, totalSupply);
        uint256 senderBal = totalSupply - recipientBal;
        uint256 amount = bound(rawAmount, 1, totalSupply * 2 + 100);

        vm.startPrank(compliance);
        registry.setIdentity(actorA, TestWallets.JURISDICTION_BR, 0, T_INIT + 365 days);
        registry.setIdentity(actorB, TestWallets.JURISDICTION_PT, 0, T_INIT + 365 days);
        vm.stopPrank();

        vm.prank(governance);
        engine.setMaxConcentrationBps(bps, "FUZZ_P2P_BOUNDARY");

        vm.startPrank(issuer);
        if (recipientBal > 0) token.mint(actorB, recipientBal);
        if (senderBal > 0) token.mint(actorA, senderBal);
        vm.stopPrank();

        assertEq(token.totalSupply(), totalSupply, "supply setup mismatch");

        IComplianceEngine.ComplianceDiagnosis memory d = engine.simulateTransfer(
            address(token),
            actorA,
            actorB,
            amount
        );

        uint256 expectedMaxBal = Math.mulDiv(totalSupply, bps, 10_000);
        uint256 expectedMaxAllowed = recipientBal < expectedMaxBal ? (expectedMaxBal - recipientBal) : 0;
        assertEq(d.maxAllowedAmount, expectedMaxAllowed, "P2P maxAllowedAmount formula mismatch");

        // Se a única falha for concentração e maxAllowedAmount > 0, valida fronteira exata
        if (d.failureMask == uint16(1 << 11) && d.maxAllowedAmount > 0) {
            IComplianceEngine.ComplianceDiagnosis memory atCap = engine.simulateTransfer(
                address(token),
                actorA,
                actorB,
                d.maxAllowedAmount
            );
            assertTrue(atCap.allowed, "P2P transfer at exact maxAllowedAmount must pass");
            assertEq(atCap.primaryCode, 0);
            assertEq(atCap.failureMask, 0);

            IComplianceEngine.ComplianceDiagnosis memory overCap = engine.simulateTransfer(
                address(token),
                actorA,
                actorB,
                d.maxAllowedAmount + 1
            );
            assertFalse(overCap.allowed, "P2P transfer at maxAllowedAmount + 1 must fail");
            assertEq(overCap.primaryCode, 12, "overCap primaryCode must be 12");
            assertEq(overCap.failureMask, uint16(1 << 11));
        }

        // Mesmo quando o amount aleatório coube no limite, valida sempre a fronteira exata do maxAllowedAmount
        if (d.maxAllowedAmount > 0) {
            IComplianceEngine.ComplianceDiagnosis memory atCapAlways = engine.simulateTransfer(
                address(token),
                actorA,
                actorB,
                d.maxAllowedAmount
            );
            assertTrue(atCapAlways.allowed, "exact maxAllowedAmount must always be allowed");

            IComplianceEngine.ComplianceDiagnosis memory overCapAlways = engine.simulateTransfer(
                address(token),
                actorA,
                actorB,
                d.maxAllowedAmount + 1
            );
            assertEq(overCapAlways.primaryCode, 12, "maxAllowedAmount + 1 must always fail with code 12");
        } else {
            IComplianceEngine.ComplianceDiagnosis memory dustOver = engine.simulateTransfer(
                address(token),
                actorA,
                actorB,
                1
            );
            assertEq(dustOver.primaryCode, 12, "when maxAllowedAmount == 0, amount == 1 must fail with code 12");
        }
    }

    // -------------------------------------------------------------------------
    // Fuzz 3: Fronteira exata de concentração em MINT (incluindo totalSupply == 0)
    // -------------------------------------------------------------------------

    function testFuzz_ConcentrationMaxAllowedIsExactBoundary_Mint(
        bool forceZeroSupply,
        uint256 rawSupply,
        uint16 rawBps,
        uint256 rawRecipientBal,
        uint256 rawAmount
    ) public {
        uint256 totalSupply = forceZeroSupply ? 0 : bound(rawSupply, 0, 1e24);
        uint16 bps = uint16(bound(rawBps, 1, 10_000));
        uint256 recipientBal = totalSupply == 0 ? 0 : bound(rawRecipientBal, 0, totalSupply);
        uint256 otherBal = totalSupply - recipientBal;
        uint256 amount = bound(rawAmount, 1, totalSupply * 2 + 1000);

        vm.startPrank(compliance);
        registry.setIdentity(actorA, TestWallets.JURISDICTION_BR, 0, T_INIT + 365 days);
        registry.setIdentity(actorB, TestWallets.JURISDICTION_PT, 0, T_INIT + 365 days);
        vm.stopPrank();

        // Provisiona o supply inicial antes de ligar enforceConcentrationOnMint
        vm.startPrank(issuer);
        if (recipientBal > 0) token.mint(actorB, recipientBal);
        if (otherBal > 0) token.mint(actorA, otherBal);
        vm.stopPrank();

        vm.startPrank(governance);
        engine.setMaxConcentrationBps(bps, "FUZZ_MINT_BOUNDARY");
        engine.setEnforceConcentrationOnMint(true);
        vm.stopPrank();

        IComplianceEngine.ComplianceDiagnosis memory d = engine.simulateTransfer(
            address(token),
            address(0),
            actorB,
            amount
        );

        // Caso especial: totalSupply == 0 e bps < 10_000 -> maxAllowedAmount DEVE ser 0
        if (totalSupply == 0 && bps < 10_000) {
            assertEq(d.maxAllowedAmount, 0, "mint with zero supply and bps < 10_000 must have maxAllowed == 0");
            assertFalse(d.allowed, "mint with zero supply and bps < 10_000 must be blocked");
            assertEq(d.primaryCode, 12, "primaryCode must be 12");
            return;
        }

        if (bps == 10_000) {
            assertEq(d.maxAllowedAmount, type(uint256).max, "bps == 10_000 allows unbounded mint");
            assertTrue(d.allowed, "bps == 10_000 must allow any positive mint");
            return;
        }

        if (d.maxAllowedAmount == 0) {
            IComplianceEngine.ComplianceDiagnosis memory dustOver = engine.simulateTransfer(
                address(token),
                address(0),
                actorB,
                1
            );
            assertFalse(dustOver.allowed);
            assertEq(dustOver.primaryCode, 12);
            // Prova matemática: B + 1 > floor((S + 1) * bps / 10_000)
            assertGt(recipientBal + 1, Math.mulDiv(totalSupply + 1, bps, 10_000));
        } else {
            uint256 x = d.maxAllowedAmount;

            // Fronteira aceita: amount = maxAllowedAmount
            IComplianceEngine.ComplianceDiagnosis memory atCap = engine.simulateTransfer(
                address(token),
                address(0),
                actorB,
                x
            );
            assertTrue(atCap.allowed, "mint at exact maxAllowedAmount must pass");
            assertEq(atCap.primaryCode, 0);
            assertEq(atCap.failureMask, 0);

            // Prova matemática: B + x <= floor((S + x) * bps / 10_000)
            assertLe(recipientBal + x, Math.mulDiv(totalSupply + x, bps, 10_000));

            // Fronteira rejeitada: amount = maxAllowedAmount + 1
            if (x < type(uint256).max) {
                IComplianceEngine.ComplianceDiagnosis memory overCap = engine.simulateTransfer(
                    address(token),
                    address(0),
                    actorB,
                    x + 1
                );
                assertFalse(overCap.allowed, "mint at maxAllowedAmount + 1 must fail");
                assertEq(overCap.primaryCode, 12, "overCap mint primaryCode must be 12");
                assertEq(overCap.failureMask, uint16(1 << 11));

                // Prova matemática: B + (x + 1) > floor((S + x + 1) * bps / 10_000)
                if (x + 1 <= type(uint256).max - totalSupply) {
                    assertGt(recipientBal + x + 1, Math.mulDiv(totalSupply + x + 1, bps, 10_000));
                }
            }
        }
    }

    // -------------------------------------------------------------------------
    // Internal Helpers
    // -------------------------------------------------------------------------

    function _configureActor(
        address registeredAddr,
        address unregisteredAddr,
        uint8 rawStatus,
        uint8 jurisdictionSeed,
        uint64 lockupOffset,
        uint64 kycOffset
    ) internal returns (address) {
        uint8 statusMode = rawStatus % 3;
        if (statusMode == 0) {
            return unregisteredAddr; // Status NONE
        }

        uint16 jurisdiction = _pickJurisdiction(jurisdictionSeed);
        uint64 lockupUntil = (lockupOffset % 3 == 0)
            ? 0
            : T_INIT + uint64(bound(lockupOffset, 1, 365 days));
        uint64 kycExpiresAt = T_INIT + uint64(bound(kycOffset, 1, 365 days));

        vm.startPrank(compliance);
        registry.setIdentity(registeredAddr, jurisdiction, lockupUntil, kycExpiresAt);
        if (statusMode == 2) {
            registry.revokeIdentity(registeredAddr, "FUZZ_REVOKED");
        }
        vm.stopPrank();

        return registeredAddr;
    }

    function _pickJurisdiction(uint8 seed) internal pure returns (uint16) {
        uint8 idx = seed % 6;
        if (idx == 0) return TestWallets.JURISDICTION_BR;
        if (idx == 1) return TestWallets.JURISDICTION_PT;
        if (idx == 2) return TestWallets.JURISDICTION_DE;
        if (idx == 3) return TestWallets.JURISDICTION_US;
        if (idx == 4) return TestWallets.JURISDICTION_RESTRICTED;
        return 888; // Outra jurisdição não permitida
    }

    function _resolveFrom(uint8 kind, address a, address b) internal view returns (address) {
        uint8 m = kind % 4;
        if (m == 0) return address(0); // Mint
        if (m == 1) return a;
        if (m == 2) return b;
        return escrowAddr;
    }

    function _resolveTo(uint8 kind, address a, address b) internal view returns (address) {
        uint8 m = kind % 4;
        if (m == 0) return address(0); // Burn
        if (m == 1) return a;
        if (m == 2) return b;
        return systemExemptAddr;
    }

    function _resolveAmount(uint8 mode, uint256 rawAmount) internal pure returns (uint256) {
        uint8 m = mode % 5;
        if (m == 0) return 0;
        if (m == 1) return bound(rawAmount, 1, 20_000 * SCALE);
        if (m == 2) return type(uint256).max;
        if (m == 3) return type(uint256).max - bound(rawAmount, 0, 1_000_000);
        return rawAmount;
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
