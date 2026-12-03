// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {IAccessControlDefaultAdminRules} from "@openzeppelin/contracts/access/extensions/IAccessControlDefaultAdminRules.sol";

import {IdentityRegistry} from "../../src/IdentityRegistry.sol";
import {IIdentityRegistry} from "../../src/interfaces/IIdentityRegistry.sol";
import {TestWallets} from "../../script/TestWallets.sol";

/// @title IdentityRegistryTest
/// @notice Suíte unitária da Fase 3 para `IdentityRegistry`: CRUD completo, RBAC, eventos,
///         fronteira exata de `kycExpiresAt` e garantia de que `renewKyc` não reaprova carteiras `REVOKED`.
contract IdentityRegistryTest is Test {
    uint64 internal constant T0 = 1_700_000_000;

    address internal admin = makeAddr("admin");
    address internal compliance = makeAddr("compliance");
    address internal unauthorized = makeAddr("unauthorized");

    IdentityRegistry internal registry;

    function setUp() public {
        vm.warp(T0);

        uint16[] memory initialJurisdictions = new uint16[](5);
        initialJurisdictions[0] = TestWallets.JURISDICTION_BR;
        initialJurisdictions[1] = TestWallets.JURISDICTION_PT;
        initialJurisdictions[2] = TestWallets.JURISDICTION_DE;
        initialJurisdictions[3] = TestWallets.JURISDICTION_US;
        initialJurisdictions[4] = TestWallets.JURISDICTION_GB;

        registry = new IdentityRegistry(1 days, admin, compliance, initialJurisdictions);
    }

    // -------------------------------------------------------------------------
    // Constructor & Initial State
    // -------------------------------------------------------------------------

    function test_ConstructorGrantsRolesAndInitialJurisdictions() public view {
        assertTrue(registry.hasRole(registry.DEFAULT_ADMIN_ROLE(), admin));
        assertTrue(registry.hasRole(registry.COMPLIANCE_ROLE(), compliance));
        assertFalse(registry.hasRole(registry.COMPLIANCE_ROLE(), admin));

        assertTrue(registry.isJurisdictionAllowed(TestWallets.JURISDICTION_BR));
        assertTrue(registry.isJurisdictionAllowed(TestWallets.JURISDICTION_PT));
        assertTrue(registry.isJurisdictionAllowed(TestWallets.JURISDICTION_DE));
        assertTrue(registry.isJurisdictionAllowed(TestWallets.JURISDICTION_US));
        assertTrue(registry.isJurisdictionAllowed(TestWallets.JURISDICTION_GB));

        assertFalse(registry.isJurisdictionAllowed(TestWallets.JURISDICTION_NONE));
        assertFalse(registry.isJurisdictionAllowed(TestWallets.JURISDICTION_RESTRICTED));
    }

    function test_ConstructorRevertsOnZeroAdminOrCompliance() public {
        uint16[] memory empty = new uint16[](0);

        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControlDefaultAdminRules.AccessControlInvalidDefaultAdmin.selector,
                address(0)
            )
        );
        new IdentityRegistry(1 days, address(0), compliance, empty);

        vm.expectRevert(IIdentityRegistry.InvalidWalletAddress.selector);
        new IdentityRegistry(1 days, admin, address(0), empty);
    }

    function test_ConstructorRevertsOnZeroJurisdictionInInitialList() public {
        uint16[] memory badList = new uint16[](2);
        badList[0] = TestWallets.JURISDICTION_BR;
        badList[1] = 0;

        vm.expectRevert(abi.encodeWithSelector(IIdentityRegistry.InvalidJurisdiction.selector, uint16(0)));
        new IdentityRegistry(1 days, admin, compliance, badList);
    }

    // -------------------------------------------------------------------------
    // setIdentity
    // -------------------------------------------------------------------------

    function test_SetIdentityStoresRecordAndEmitsEvent() public {
        uint64 lockup = T0 + 30 days;
        uint64 kycExp = T0 + 365 days;

        vm.expectEmit(true, true, false, true);
        emit IIdentityRegistry.IdentityUpdated(
            TestWallets.W1,
            IIdentityRegistry.IdentityStatus.APPROVED,
            TestWallets.JURISDICTION_BR,
            lockup,
            kycExp,
            compliance,
            T0
        );

        vm.prank(compliance);
        registry.setIdentity(TestWallets.W1, TestWallets.JURISDICTION_BR, lockup, kycExp);

        IIdentityRegistry.IdentityRecord memory rec = registry.getIdentity(TestWallets.W1);
        assertEq(uint8(rec.status), uint8(IIdentityRegistry.IdentityStatus.APPROVED));
        assertEq(rec.jurisdiction, TestWallets.JURISDICTION_BR);
        assertEq(rec.lockupUntil, lockup);
        assertEq(rec.kycExpiresAt, kycExp);
        assertEq(rec.updatedAt, T0);
        assertTrue(registry.isEffectiveApproved(TestWallets.W1));
        assertFalse(registry.isKycExpired(TestWallets.W1));
    }

    function test_SetIdentityRevertsForUnauthorizedCaller() public {
        bytes32 role = registry.COMPLIANCE_ROLE();
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector,
                unauthorized,
                role
            )
        );
        vm.prank(unauthorized);
        registry.setIdentity(TestWallets.W1, TestWallets.JURISDICTION_BR, 0, T0 + 30 days);
    }

    function test_SetIdentityRevertsOnInvalidInputs() public {
        vm.startPrank(compliance);

        vm.expectRevert(IIdentityRegistry.InvalidWalletAddress.selector);
        registry.setIdentity(address(0), TestWallets.JURISDICTION_BR, 0, T0 + 30 days);

        vm.expectRevert(abi.encodeWithSelector(IIdentityRegistry.InvalidJurisdiction.selector, uint16(0)));
        registry.setIdentity(TestWallets.W1, 0, 0, T0 + 30 days);

        // Fronteira exata: kycExpiresAt == block.timestamp deve reverter (sem backdoor)
        vm.expectRevert(
            abi.encodeWithSelector(IIdentityRegistry.InvalidKycExpiration.selector, T0, T0)
        );
        registry.setIdentity(TestWallets.W1, TestWallets.JURISDICTION_BR, 0, T0);

        // Passado: kycExpiresAt < block.timestamp deve reverter
        vm.expectRevert(
            abi.encodeWithSelector(IIdentityRegistry.InvalidKycExpiration.selector, T0 - 1, T0)
        );
        registry.setIdentity(TestWallets.W1, TestWallets.JURISDICTION_BR, 0, T0 - 1);

        vm.stopPrank();
    }

    // -------------------------------------------------------------------------
    // Exact Boundary of kycExpiresAt
    // -------------------------------------------------------------------------

    function test_KycExpirationExactBoundary() public {
        uint64 expiry = T0 + 100;

        vm.prank(compliance);
        registry.setIdentity(TestWallets.W1, TestWallets.JURISDICTION_BR, 0, expiry);

        // kycExpiresAt - 1: ainda aprovado
        vm.warp(expiry - 1);
        assertTrue(registry.isEffectiveApproved(TestWallets.W1));
        assertFalse(registry.isKycExpired(TestWallets.W1));

        // block.timestamp == kycExpiresAt: expirado automaticamente
        vm.warp(expiry);
        assertFalse(registry.isEffectiveApproved(TestWallets.W1));
        assertTrue(registry.isKycExpired(TestWallets.W1));

        // block.timestamp > kycExpiresAt: permanece expirado
        vm.warp(expiry + 1);
        assertFalse(registry.isEffectiveApproved(TestWallets.W1));
        assertTrue(registry.isKycExpired(TestWallets.W1));

        // Carteira NONE nunca é aprovada nem expirada
        assertFalse(registry.isEffectiveApproved(TestWallets.W3));
        assertFalse(registry.isKycExpired(TestWallets.W3));
    }

    // -------------------------------------------------------------------------
    // renewKyc & Security Invariant on REVOKED
    // -------------------------------------------------------------------------

    function test_RenewKycUpdatesExpirationPreservingJurisdictionAndLockup() public {
        uint64 initialLockup = T0 + 15 days;
        uint64 initialExp = T0 + 10 days;

        vm.prank(compliance);
        registry.setIdentity(TestWallets.W5, TestWallets.JURISDICTION_DE, initialLockup, initialExp);

        // Deixa expirar
        vm.warp(initialExp + 3 days);
        assertTrue(registry.isKycExpired(TestWallets.W5));
        assertFalse(registry.isEffectiveApproved(TestWallets.W5));

        uint64 newExp = uint64(block.timestamp) + 180 days;
        uint64 nowTs = uint64(block.timestamp);

        vm.expectEmit(true, true, false, true);
        emit IIdentityRegistry.IdentityUpdated(
            TestWallets.W5,
            IIdentityRegistry.IdentityStatus.APPROVED,
            TestWallets.JURISDICTION_DE,
            initialLockup,
            newExp,
            compliance,
            nowTs
        );

        vm.prank(compliance);
        registry.renewKyc(TestWallets.W5, newExp);

        IIdentityRegistry.IdentityRecord memory rec = registry.getIdentity(TestWallets.W5);
        assertEq(uint8(rec.status), uint8(IIdentityRegistry.IdentityStatus.APPROVED));
        assertEq(rec.jurisdiction, TestWallets.JURISDICTION_DE);
        assertEq(rec.lockupUntil, initialLockup);
        assertEq(rec.kycExpiresAt, newExp);
        assertEq(rec.updatedAt, nowTs);
        assertTrue(registry.isEffectiveApproved(TestWallets.W5));
        assertFalse(registry.isKycExpired(TestWallets.W5));
    }

    function test_RenewKycDoesNotSilentlyReapproveRevokedWallet() public {
        uint64 lockup = T0 + 5 days;
        vm.startPrank(compliance);
        registry.setIdentity(TestWallets.W4, TestWallets.JURISDICTION_BR, lockup, T0 + 90 days);
        registry.revokeIdentity(TestWallets.W4, "KYC_POLICY_BREACH");

        uint64 newExp = T0 + 365 days;
        vm.expectEmit(true, true, false, true);
        emit IIdentityRegistry.IdentityUpdated(
            TestWallets.W4,
            IIdentityRegistry.IdentityStatus.REVOKED,
            TestWallets.JURISDICTION_BR,
            lockup,
            newExp,
            compliance,
            T0
        );
        registry.renewKyc(TestWallets.W4, newExp);
        vm.stopPrank();

        IIdentityRegistry.IdentityRecord memory rec = registry.getIdentity(TestWallets.W4);
        assertEq(uint8(rec.status), uint8(IIdentityRegistry.IdentityStatus.REVOKED));
        assertEq(rec.kycExpiresAt, newExp);
        assertFalse(registry.isEffectiveApproved(TestWallets.W4));
        assertFalse(registry.isKycExpired(TestWallets.W4));

        // Reaprovação exige chamada explícita a setIdentity
        vm.prank(compliance);
        registry.setIdentity(TestWallets.W4, TestWallets.JURISDICTION_BR, lockup, newExp);
        assertTrue(registry.isEffectiveApproved(TestWallets.W4));
    }

    function test_RenewKycRevertsOnUnregisteredOrInvalidExpirationOrUnauthorized() public {
        vm.prank(compliance);
        vm.expectRevert(
            abi.encodeWithSelector(IIdentityRegistry.IdentityNotRegistered.selector, TestWallets.W3)
        );
        registry.renewKyc(TestWallets.W3, T0 + 30 days);

        vm.prank(compliance);
        registry.setIdentity(TestWallets.W1, TestWallets.JURISDICTION_BR, 0, T0 + 30 days);

        vm.prank(compliance);
        vm.expectRevert(
            abi.encodeWithSelector(IIdentityRegistry.InvalidKycExpiration.selector, T0, T0)
        );
        registry.renewKyc(TestWallets.W1, T0);

        bytes32 role = registry.COMPLIANCE_ROLE();
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector,
                unauthorized,
                role
            )
        );
        vm.prank(unauthorized);
        registry.renewKyc(TestWallets.W1, T0 + 60 days);
    }

    // -------------------------------------------------------------------------
    // setLockup
    // -------------------------------------------------------------------------

    function test_SetLockupUpdatesLockupAndEmitsEvent() public {
        uint64 kycExp = T0 + 365 days;
        vm.prank(compliance);
        registry.setIdentity(TestWallets.W6, TestWallets.JURISDICTION_BR, 0, kycExp);

        uint64 newLockup = T0 + 12 days + 4 hours;
        vm.warp(T0 + 60);

        vm.expectEmit(true, true, false, true);
        emit IIdentityRegistry.IdentityUpdated(
            TestWallets.W6,
            IIdentityRegistry.IdentityStatus.APPROVED,
            TestWallets.JURISDICTION_BR,
            newLockup,
            kycExp,
            compliance,
            T0 + 60
        );

        vm.prank(compliance);
        registry.setLockup(TestWallets.W6, newLockup);

        IIdentityRegistry.IdentityRecord memory rec = registry.getIdentity(TestWallets.W6);
        assertEq(rec.lockupUntil, newLockup);
        assertEq(rec.updatedAt, T0 + 60);
        assertEq(rec.kycExpiresAt, kycExp);
    }

    function test_SetLockupRevertsOnUnregisteredOrUnauthorized() public {
        vm.prank(compliance);
        vm.expectRevert(
            abi.encodeWithSelector(IIdentityRegistry.IdentityNotRegistered.selector, TestWallets.W3)
        );
        registry.setLockup(TestWallets.W3, T0 + 10 days);

        bytes32 role = registry.COMPLIANCE_ROLE();
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector,
                unauthorized,
                role
            )
        );
        vm.prank(unauthorized);
        registry.setLockup(TestWallets.W3, T0 + 10 days);
    }

    // -------------------------------------------------------------------------
    // revokeIdentity
    // -------------------------------------------------------------------------

    function test_RevokeIdentityUpdatesStatusAndEmitsEvent() public {
        vm.prank(compliance);
        registry.setIdentity(TestWallets.W4, TestWallets.JURISDICTION_BR, 0, T0 + 180 days);

        vm.warp(T0 + 120);

        vm.expectEmit(true, true, false, true);
        emit IIdentityRegistry.IdentityRevoked(TestWallets.W4, "ACCOUNT_CLOSURE", compliance, T0 + 120);

        vm.prank(compliance);
        registry.revokeIdentity(TestWallets.W4, "ACCOUNT_CLOSURE");

        IIdentityRegistry.IdentityRecord memory rec = registry.getIdentity(TestWallets.W4);
        assertEq(uint8(rec.status), uint8(IIdentityRegistry.IdentityStatus.REVOKED));
        assertEq(rec.updatedAt, T0 + 120);
        assertFalse(registry.isEffectiveApproved(TestWallets.W4));
    }

    function test_RevokeIdentityRevertsOnInvalidInputsOrUnauthorized() public {
        vm.startPrank(compliance);

        vm.expectRevert(IIdentityRegistry.InvalidWalletAddress.selector);
        registry.revokeIdentity(address(0), "REASON");

        vm.expectRevert(
            abi.encodeWithSelector(IIdentityRegistry.IdentityNotRegistered.selector, TestWallets.W3)
        );
        registry.revokeIdentity(TestWallets.W3, "REASON");

        registry.setIdentity(TestWallets.W4, TestWallets.JURISDICTION_BR, 0, T0 + 180 days);

        vm.expectRevert(IIdentityRegistry.EmptyReason.selector);
        registry.revokeIdentity(TestWallets.W4, "");

        vm.stopPrank();

        bytes32 role = registry.COMPLIANCE_ROLE();
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector,
                unauthorized,
                role
            )
        );
        vm.prank(unauthorized);
        registry.revokeIdentity(TestWallets.W4, "UNAUTHORIZED");
    }

    // -------------------------------------------------------------------------
    // setJurisdictionAllowed
    // -------------------------------------------------------------------------

    function test_SetJurisdictionAllowedTogglesAndEmitsEvent() public {
        vm.expectEmit(true, true, false, true);
        emit IIdentityRegistry.JurisdictionUpdated(
            TestWallets.JURISDICTION_RESTRICTED,
            true,
            compliance,
            T0
        );

        vm.prank(compliance);
        registry.setJurisdictionAllowed(TestWallets.JURISDICTION_RESTRICTED, true);
        assertTrue(registry.isJurisdictionAllowed(TestWallets.JURISDICTION_RESTRICTED));

        vm.expectEmit(true, true, false, true);
        emit IIdentityRegistry.JurisdictionUpdated(
            TestWallets.JURISDICTION_RESTRICTED,
            false,
            compliance,
            T0
        );

        vm.prank(compliance);
        registry.setJurisdictionAllowed(TestWallets.JURISDICTION_RESTRICTED, false);
        assertFalse(registry.isJurisdictionAllowed(TestWallets.JURISDICTION_RESTRICTED));
    }

    function test_SetJurisdictionAllowedRevertsOnZeroOrUnauthorized() public {
        vm.prank(compliance);
        vm.expectRevert(abi.encodeWithSelector(IIdentityRegistry.InvalidJurisdiction.selector, uint16(0)));
        registry.setJurisdictionAllowed(0, true);

        bytes32 role = registry.COMPLIANCE_ROLE();
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector,
                unauthorized,
                role
            )
        );
        vm.prank(unauthorized);
        registry.setJurisdictionAllowed(TestWallets.JURISDICTION_BR, false);
    }
}
