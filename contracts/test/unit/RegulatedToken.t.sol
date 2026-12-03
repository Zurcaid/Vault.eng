// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {IAccessControlDefaultAdminRules} from "@openzeppelin/contracts/access/extensions/IAccessControlDefaultAdminRules.sol";
import {ERC165} from "@openzeppelin/contracts/utils/introspection/ERC165.sol";

import {IdentityRegistry} from "../../src/IdentityRegistry.sol";
import {ComplianceEngine} from "../../src/ComplianceEngine.sol";
import {RegulatedToken} from "../../src/RegulatedToken.sol";
import {IComplianceEngine} from "../../src/interfaces/IComplianceEngine.sol";
import {IRegulatedToken} from "../../src/interfaces/IRegulatedToken.sol";
import {IReserveAttestation} from "../../src/interfaces/IReserveAttestation.sol";
import {TestWallets} from "../../script/TestWallets.sol";

/// @dev Contrato sem suporte a ERC-165 para provar rejeição em `setComplianceEngine` e no construtor.
contract NonErc165Contract {
    function ping() external pure returns (bool) {
        return true;
    }
}

/// @dev Contrato ERC-165 válido porém que NÃO implementa `IComplianceEngine`.
contract WrongErc165Contract is ERC165 {
    function supportsInterface(bytes4 interfaceId) public view override returns (bool) {
        return super.supportsInterface(interfaceId);
    }
}

/// @dev Contrato malicioso que retorna `true` para qualquer interface (incluindo `0xffffffff`), violando EIP-165.
contract SpoofedErc165Contract {
    function supportsInterface(bytes4) external pure returns (bool) {
        return true;
    }
}

/// @dev Mock de `IReserveAttestation` (com suporte ERC-165) para testar acoplamento, bloqueio (código 13) e desacoplamento no `RegulatedToken`.
contract MockReserveAttestationToken is ERC165, IReserveAttestation {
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

    function isAttestationFresh(address token) external view override returns (bool) {
        return block.timestamp < _reports[token].validUntil;
    }

    function isReserveValid(address token, uint256 requiredSupply) external view override returns (bool) {
        ReserveReport storage r = _reports[token];
        return block.timestamp < r.validUntil && r.attestedReserve >= requiredSupply;
    }
}

/// @title RegulatedTokenTest
/// @notice Suíte unitária completa da Fase 3 para `RegulatedToken`:
///         `transfer` e `transferFrom` (nenhuma regra contornável), `mint` e `burn`,
///         pausa global (`TokenPaused`), upgrade versionável de `ComplianceEngine` (ERC-165)
///         e gancho opcional `IReserveAttestation`.
contract RegulatedTokenTest is Test {
    uint64 internal constant T0 = 1_700_000_000;
    uint256 internal constant SCALE = TestWallets.TOKEN_SCALE;

    address internal admin = makeAddr("admin");
    address internal compliance = makeAddr("compliance");
    address internal issuer = makeAddr("issuer");
    address internal governance = makeAddr("governance");
    address internal spender = makeAddr("spender");
    address internal liquidityHolder = makeAddr("liquidityHolder");
    address internal unauthorized = makeAddr("unauthorized");

    IdentityRegistry internal registry;
    ComplianceEngine internal engineV1;
    RegulatedToken internal eurt;
    MockReserveAttestationToken internal attestation;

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
        engineV1 = new ComplianceEngine(1 days, admin, governance, address(registry), 2000);
        eurt = new RegulatedToken(
            "Euro Tokenizado Ficticio",
            "EURt",
            1 days,
            admin,
            issuer,
            governance,
            governance,
            address(engineV1)
        );
        attestation = new MockReserveAttestationToken();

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
        registry.setIdentity(liquidityHolder, TestWallets.JURISDICTION_BR, 0, T0 + 365 days);
        vm.stopPrank();

        vm.startPrank(issuer);
        eurt.mint(TestWallets.W1, TestWallets.W1_INIT_EURT); // 500
        eurt.mint(TestWallets.W2, TestWallets.W2_INIT_EURT); // 100
        eurt.mint(TestWallets.W4, TestWallets.W4_INIT_EURT); // 100
        eurt.mint(TestWallets.W5, TestWallets.W5_INIT_EURT); // 100
        eurt.mint(TestWallets.W6, TestWallets.W6_INIT_EURT); // 200
        eurt.mint(TestWallets.W7, TestWallets.W7_INIT_EURT); // 100
        eurt.mint(TestWallets.W8, TestWallets.W8_INIT_EURT); // 1.680
        eurt.mint(TestWallets.W9, TestWallets.W9_INIT_EURT); // 50
        eurt.mint(liquidityHolder, 7_170 * SCALE);           // totalSupply == 10.000 EURt
        vm.stopPrank();

        vm.startPrank(compliance);
        registry.setJurisdictionAllowed(TestWallets.JURISDICTION_RESTRICTED, false);
        registry.revokeIdentity(TestWallets.W4, "KYC_POLICY_BREACH");
        vm.stopPrank();

        vm.warp(T0);
    }

    // -------------------------------------------------------------------------
    // Metadata, Roles & Constructor
    // -------------------------------------------------------------------------

    function test_InitialMetadataAndGovernanceState() public view {
        assertEq(eurt.name(), "Euro Tokenizado Ficticio");
        assertEq(eurt.symbol(), "EURt");
        assertEq(eurt.decimals(), 6);
        assertFalse(eurt.paused());
        assertEq(address(eurt.complianceEngine()), address(engineV1));
        assertEq(eurt.engineVersion(), 1);
        assertEq(address(eurt.reserveAttestation()), address(0));

        assertTrue(eurt.hasRole(eurt.DEFAULT_ADMIN_ROLE(), admin));
        assertTrue(eurt.hasRole(eurt.ISSUER_ROLE(), issuer));
        assertTrue(eurt.hasRole(eurt.GOVERNANCE_ROLE(), governance));
    }

    function test_ConstructorValidatesAddressesAndErc165() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControlDefaultAdminRules.AccessControlInvalidDefaultAdmin.selector,
                address(0)
            )
        );
        new RegulatedToken("T", "T", 1 days, address(0), issuer, governance, governance, address(engineV1));

        vm.expectRevert(RegulatedToken.InvalidRoleAddress.selector);
        new RegulatedToken("T", "T", 1 days, admin, address(0), governance, governance, address(engineV1));

        vm.expectRevert(RegulatedToken.InvalidRoleAddress.selector);
        new RegulatedToken("T", "T", 1 days, admin, issuer, address(0), governance, address(engineV1));

        vm.expectRevert(RegulatedToken.InvalidRoleAddress.selector);
        new RegulatedToken("T", "T", 1 days, admin, issuer, governance, address(0), address(engineV1));

        vm.expectRevert(
            abi.encodeWithSelector(IRegulatedToken.InvalidComplianceEngine.selector, address(0))
        );
        new RegulatedToken("T", "T", 1 days, admin, issuer, governance, governance, address(0));

        // EOA rejeitada
        vm.expectRevert(
            abi.encodeWithSelector(IRegulatedToken.InvalidComplianceEngine.selector, unauthorized)
        );
        new RegulatedToken("T", "T", 1 days, admin, issuer, governance, governance, unauthorized);

        // Contrato sem ERC-165 rejeitado
        NonErc165Contract bad = new NonErc165Contract();
        vm.expectRevert(
            abi.encodeWithSelector(IRegulatedToken.InvalidComplianceEngine.selector, address(bad))
        );
        new RegulatedToken("T", "T", 1 days, admin, issuer, governance, governance, address(bad));

        // Contrato ERC-165 sem IComplianceEngine rejeitado
        WrongErc165Contract wrong = new WrongErc165Contract();
        vm.expectRevert(
            abi.encodeWithSelector(IRegulatedToken.InvalidComplianceEngine.selector, address(wrong))
        );
        new RegulatedToken("T", "T", 1 days, admin, issuer, governance, governance, address(wrong));

        // Contrato que viola EIP-165 retornando true para 0xffffffff rejeitado por ERC165Checker
        SpoofedErc165Contract spoofed = new SpoofedErc165Contract();
        vm.expectRevert(
            abi.encodeWithSelector(IRegulatedToken.InvalidComplianceEngine.selector, address(spoofed))
        );
        new RegulatedToken("T", "T", 1 days, admin, issuer, governance, governance, address(spoofed));
    }

    // -------------------------------------------------------------------------
    // transfer & transferFrom: No Rule Can Be Bypassed via approve + transferFrom
    // -------------------------------------------------------------------------

    function test_TransferAndTransferFromSucceedForEligibleWallets() public {
        vm.prank(TestWallets.W1);
        assertTrue(eurt.transfer(TestWallets.W2, 50 * SCALE));
        assertEq(eurt.balanceOf(TestWallets.W1), 450 * SCALE);
        assertEq(eurt.balanceOf(TestWallets.W2), 150 * SCALE);

        vm.prank(TestWallets.W1);
        assertTrue(eurt.approve(spender, 25 * SCALE));

        vm.prank(spender);
        assertTrue(eurt.transferFrom(TestWallets.W1, TestWallets.W2, 25 * SCALE));
        assertEq(eurt.balanceOf(TestWallets.W1), 425 * SCALE);
        assertEq(eurt.balanceOf(TestWallets.W2), 175 * SCALE);
    }

    function test_TransferAndTransferFromBlockRule1_W3_W4_W5() public {
        // Prepara allowances para testar tentativa de burla via transferFrom
        vm.prank(TestWallets.W1);
        eurt.approve(spender, type(uint256).max);
        vm.prank(TestWallets.W3);
        eurt.approve(spender, type(uint256).max);
        vm.prank(TestWallets.W4);
        eurt.approve(spender, type(uint256).max);
        vm.prank(TestWallets.W5);
        eurt.approve(spender, type(uint256).max);

        // W3 (Não cadastrada): como destinatário e remetente em transfer e transferFrom
        vm.prank(TestWallets.W1);
        vm.expectRevert(
            abi.encodeWithSelector(IComplianceEngine.RecipientNotRegistered.selector, TestWallets.W3)
        );
        eurt.transfer(TestWallets.W3, 10 * SCALE);

        vm.prank(spender);
        vm.expectRevert(
            abi.encodeWithSelector(IComplianceEngine.RecipientNotRegistered.selector, TestWallets.W3)
        );
        eurt.transferFrom(TestWallets.W1, TestWallets.W3, 10 * SCALE);

        vm.prank(TestWallets.W3);
        vm.expectRevert(abi.encodeWithSelector(IComplianceEngine.SenderNotRegistered.selector, TestWallets.W3));
        eurt.transfer(TestWallets.W2, 10 * SCALE);

        vm.prank(spender);
        vm.expectRevert(abi.encodeWithSelector(IComplianceEngine.SenderNotRegistered.selector, TestWallets.W3));
        eurt.transferFrom(TestWallets.W3, TestWallets.W2, 10 * SCALE);

        // W4 (Revogada): remetente e destinatário em transfer e transferFrom
        vm.prank(TestWallets.W4);
        vm.expectRevert(abi.encodeWithSelector(IComplianceEngine.SenderRevoked.selector, TestWallets.W4));
        eurt.transfer(TestWallets.W2, 10 * SCALE);

        vm.prank(spender);
        vm.expectRevert(abi.encodeWithSelector(IComplianceEngine.SenderRevoked.selector, TestWallets.W4));
        eurt.transferFrom(TestWallets.W4, TestWallets.W2, 10 * SCALE);

        vm.prank(TestWallets.W1);
        vm.expectRevert(abi.encodeWithSelector(IComplianceEngine.RecipientRevoked.selector, TestWallets.W4));
        eurt.transfer(TestWallets.W4, 10 * SCALE);

        vm.prank(spender);
        vm.expectRevert(abi.encodeWithSelector(IComplianceEngine.RecipientRevoked.selector, TestWallets.W4));
        eurt.transferFrom(TestWallets.W1, TestWallets.W4, 10 * SCALE);

        // W5 (KYC expirado): remetente e destinatário em transfer e transferFrom
        vm.prank(TestWallets.W5);
        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.SenderKycExpired.selector,
                TestWallets.W5,
                T0 - 3 days,
                uint64(3 days)
            )
        );
        eurt.transfer(TestWallets.W2, 10 * SCALE);

        vm.prank(spender);
        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.SenderKycExpired.selector,
                TestWallets.W5,
                T0 - 3 days,
                uint64(3 days)
            )
        );
        eurt.transferFrom(TestWallets.W5, TestWallets.W2, 10 * SCALE);

        vm.prank(TestWallets.W1);
        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.RecipientKycExpired.selector,
                TestWallets.W5,
                T0 - 3 days,
                uint64(3 days)
            )
        );
        eurt.transfer(TestWallets.W5, 10 * SCALE);

        vm.prank(spender);
        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.RecipientKycExpired.selector,
                TestWallets.W5,
                T0 - 3 days,
                uint64(3 days)
            )
        );
        eurt.transferFrom(TestWallets.W1, TestWallets.W5, 10 * SCALE);
    }

    function test_TransferAndTransferFromBlockRule2_W7Jurisdiction() public {
        vm.prank(TestWallets.W1);
        eurt.approve(spender, type(uint256).max);
        vm.prank(TestWallets.W7);
        eurt.approve(spender, type(uint256).max);

        // W7 remetente
        vm.prank(TestWallets.W7);
        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.SenderJurisdictionBlocked.selector,
                TestWallets.W7,
                TestWallets.JURISDICTION_RESTRICTED
            )
        );
        eurt.transfer(TestWallets.W2, 10 * SCALE);

        vm.prank(spender);
        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.SenderJurisdictionBlocked.selector,
                TestWallets.W7,
                TestWallets.JURISDICTION_RESTRICTED
            )
        );
        eurt.transferFrom(TestWallets.W7, TestWallets.W2, 10 * SCALE);

        // W7 destinatário
        vm.prank(TestWallets.W1);
        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.RecipientJurisdictionBlocked.selector,
                TestWallets.W7,
                TestWallets.JURISDICTION_RESTRICTED
            )
        );
        eurt.transfer(TestWallets.W7, 10 * SCALE);

        vm.prank(spender);
        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.RecipientJurisdictionBlocked.selector,
                TestWallets.W7,
                TestWallets.JURISDICTION_RESTRICTED
            )
        );
        eurt.transferFrom(TestWallets.W1, TestWallets.W7, 10 * SCALE);
    }

    function test_TransferAndTransferFromBlockRule3_W6LockupAndReleaseAtBoundary() public {
        uint64 lockupUntil = T0 + 12 days + 4 hours;

        vm.prank(TestWallets.W6);
        eurt.approve(spender, 100 * SCALE);

        vm.prank(TestWallets.W6);
        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.SenderLockupActive.selector,
                TestWallets.W6,
                lockupUntil,
                uint64(12 days + 4 hours)
            )
        );
        eurt.transfer(TestWallets.W2, 10 * SCALE);

        vm.prank(spender);
        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.SenderLockupActive.selector,
                TestWallets.W6,
                lockupUntil,
                uint64(12 days + 4 hours)
            )
        );
        eurt.transferFrom(TestWallets.W6, TestWallets.W2, 10 * SCALE);

        // Ao atingir lockupUntil exato, transfer e transferFrom passam
        vm.warp(lockupUntil);

        vm.prank(TestWallets.W6);
        assertTrue(eurt.transfer(TestWallets.W2, 10 * SCALE));

        vm.prank(spender);
        assertTrue(eurt.transferFrom(TestWallets.W6, TestWallets.W2, 10 * SCALE));
        assertEq(eurt.balanceOf(TestWallets.W6), 180 * SCALE);
    }

    function test_TransferAndTransferFromBlockRule4_W8Concentration() public {
        vm.prank(TestWallets.W1);
        eurt.approve(spender, 400 * SCALE);

        // +320_000_001 reverte em transfer e transferFrom
        vm.prank(TestWallets.W1);
        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.ConcentrationLimitExceeded.selector,
                TestWallets.W8,
                2_000_000_001,
                2_000_000_000,
                320_000_000
            )
        );
        eurt.transfer(TestWallets.W8, 320_000_001);

        vm.prank(spender);
        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.ConcentrationLimitExceeded.selector,
                TestWallets.W8,
                2_000_000_001,
                2_000_000_000,
                320_000_000
            )
        );
        eurt.transferFrom(TestWallets.W1, TestWallets.W8, 320_000_001);

        // +320_000_000 exatamente no teto passa via transferFrom
        vm.prank(spender);
        assertTrue(eurt.transferFrom(TestWallets.W1, TestWallets.W8, 320_000_000));
        assertEq(eurt.balanceOf(TestWallets.W8), 2_000_000_000);

        // Qualquer +1 adicional agora reverte com maxAllowedAmount == 0
        vm.prank(TestWallets.W1);
        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.ConcentrationLimitExceeded.selector,
                TestWallets.W8,
                2_000_000_001,
                2_000_000_000,
                0
            )
        );
        eurt.transfer(TestWallets.W8, 1);
    }

    function test_TransferAndTransferFromBlockZeroAmount() public {
        vm.prank(TestWallets.W1);
        eurt.approve(spender, 100 * SCALE);

        vm.prank(TestWallets.W1);
        vm.expectRevert(IComplianceEngine.ZeroTransferAmount.selector);
        eurt.transfer(TestWallets.W2, 0);

        vm.prank(spender);
        vm.expectRevert(IComplianceEngine.ZeroTransferAmount.selector);
        eurt.transferFrom(TestWallets.W1, TestWallets.W2, 0);
    }

    // -------------------------------------------------------------------------
    // Mint & Burn Rules and RBAC
    // -------------------------------------------------------------------------

    function test_MintAndBurnRestrictedToIssuerRole() public {
        bytes32 issuerRole = eurt.ISSUER_ROLE();

        vm.prank(unauthorized);
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector,
                unauthorized,
                issuerRole
            )
        );
        eurt.mint(TestWallets.W1, 10 * SCALE);

        vm.prank(governance);
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector,
                governance,
                issuerRole
            )
        );
        eurt.burn(TestWallets.W1, 10 * SCALE);
    }

    function test_MintBlockedForIneligibleRecipients() public {
        vm.startPrank(issuer);

        vm.expectRevert(
            abi.encodeWithSelector(IComplianceEngine.RecipientNotRegistered.selector, TestWallets.W3)
        );
        eurt.mint(TestWallets.W3, 10 * SCALE);

        vm.expectRevert(abi.encodeWithSelector(IComplianceEngine.RecipientRevoked.selector, TestWallets.W4));
        eurt.mint(TestWallets.W4, 10 * SCALE);

        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.RecipientKycExpired.selector,
                TestWallets.W5,
                T0 - 3 days,
                uint64(3 days)
            )
        );
        eurt.mint(TestWallets.W5, 10 * SCALE);

        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.RecipientJurisdictionBlocked.selector,
                TestWallets.W7,
                TestWallets.JURISDICTION_RESTRICTED
            )
        );
        eurt.mint(TestWallets.W7, 10 * SCALE);

        // Mint para W2 (aprovada) funciona
        eurt.mint(TestWallets.W2, 50 * SCALE);
        assertEq(eurt.balanceOf(TestWallets.W2), 150 * SCALE);
        vm.stopPrank();
    }

    function test_BurnBlockedDuringRigidLockupAndAllowedAfter() public {
        uint64 lockupUntil = T0 + 12 days + 4 hours;

        // Resgate / burn bloqueado para W6 em carência rígida
        vm.prank(issuer);
        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.SenderLockupActive.selector,
                TestWallets.W6,
                lockupUntil,
                uint64(12 days + 4 hours)
            )
        );
        eurt.burn(TestWallets.W6, 50 * SCALE);

        // Burn funciona para W1 (fora da carência)
        vm.prank(issuer);
        eurt.burn(TestWallets.W1, 50 * SCALE);
        assertEq(eurt.balanceOf(TestWallets.W1), 450 * SCALE);

        // Após encerrar carência de W6, burn é liberado
        vm.warp(lockupUntil);
        vm.prank(issuer);
        eurt.burn(TestWallets.W6, 50 * SCALE);
        assertEq(eurt.balanceOf(TestWallets.W6), 150 * SCALE);
    }

    // -------------------------------------------------------------------------
    // Global Pause (TokenPaused Canonical Custom Error)
    // -------------------------------------------------------------------------

    function test_GlobalPauseRevertsAllOperationsWithCanonicalTokenPaused() public {
        bytes32 pauserRole = eurt.PAUSER_ROLE();
        vm.prank(unauthorized);
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector,
                unauthorized,
                pauserRole
            )
        );
        eurt.pause();

        vm.prank(TestWallets.W1);
        eurt.approve(spender, 50 * SCALE);

        vm.prank(governance);
        eurt.pause();
        assertTrue(eurt.paused());

        // transfer -> TokenPaused(address(eurt))
        vm.prank(TestWallets.W1);
        vm.expectRevert(abi.encodeWithSelector(IComplianceEngine.TokenPaused.selector, address(eurt)));
        eurt.transfer(TestWallets.W2, 10 * SCALE);

        // transferFrom -> TokenPaused(address(eurt))
        vm.prank(spender);
        vm.expectRevert(abi.encodeWithSelector(IComplianceEngine.TokenPaused.selector, address(eurt)));
        eurt.transferFrom(TestWallets.W1, TestWallets.W2, 10 * SCALE);

        // mint -> TokenPaused(address(eurt))
        vm.prank(issuer);
        vm.expectRevert(abi.encodeWithSelector(IComplianceEngine.TokenPaused.selector, address(eurt)));
        eurt.mint(TestWallets.W2, 10 * SCALE);

        // burn -> TokenPaused(address(eurt))
        vm.prank(issuer);
        vm.expectRevert(abi.encodeWithSelector(IComplianceEngine.TokenPaused.selector, address(eurt)));
        eurt.burn(TestWallets.W1, 10 * SCALE);

        // unpause restaura tudo
        vm.prank(governance);
        eurt.unpause();
        assertFalse(eurt.paused());

        vm.prank(TestWallets.W1);
        assertTrue(eurt.transfer(TestWallets.W2, 10 * SCALE));
    }

    // -------------------------------------------------------------------------
    // Versionable ComplianceEngine Upgrade (ERC-165 + Audit Trail)
    // -------------------------------------------------------------------------

    function test_ComplianceEngineUpgradeValidatesErc165AndAppliesNewPolicyWithoutMigratingBalances() public {
        ComplianceEngine engineV2 = new ComplianceEngine(1 days, admin, governance, address(registry), 5000); // 50%
        NonErc165Contract bad = new NonErc165Contract();
        WrongErc165Contract wrong = new WrongErc165Contract();

        // Acesso restrito a GOVERNANCE_ROLE
        bytes32 govRole = eurt.GOVERNANCE_ROLE();
        vm.prank(unauthorized);
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector,
                unauthorized,
                govRole
            )
        );
        eurt.setComplianceEngine(address(engineV2), "UNAUTH");

        vm.startPrank(governance);
        // Zero address
        vm.expectRevert(
            abi.encodeWithSelector(IRegulatedToken.InvalidComplianceEngine.selector, address(0))
        );
        eurt.setComplianceEngine(address(0), "ZERO");

        // Mesmo motor
        vm.expectRevert(
            abi.encodeWithSelector(IRegulatedToken.SameComplianceEngine.selector, address(engineV1))
        );
        eurt.setComplianceEngine(address(engineV1), "SAME");

        // Reason vazio
        vm.expectRevert(IRegulatedToken.EmptyReason.selector);
        eurt.setComplianceEngine(address(engineV2), "");

        // EOA rejeitada
        vm.expectRevert(
            abi.encodeWithSelector(IRegulatedToken.InvalidComplianceEngine.selector, unauthorized)
        );
        eurt.setComplianceEngine(unauthorized, "EOA");

        // Contrato sem ERC-165 rejeitado
        vm.expectRevert(
            abi.encodeWithSelector(IRegulatedToken.InvalidComplianceEngine.selector, address(bad))
        );
        eurt.setComplianceEngine(address(bad), "NO_ERC165");

        // Contrato ERC-165 sem IComplianceEngine rejeitado
        vm.expectRevert(
            abi.encodeWithSelector(IRegulatedToken.InvalidComplianceEngine.selector, address(wrong))
        );
        eurt.setComplianceEngine(address(wrong), "WRONG_ERC165");

        // Contrato que retorna true para 0xffffffff (spoofed EIP-165) rejeitado por ERC165Checker
        SpoofedErc165Contract spoofed = new SpoofedErc165Contract();
        vm.expectRevert(
            abi.encodeWithSelector(IRegulatedToken.InvalidComplianceEngine.selector, address(spoofed))
        );
        eurt.setComplianceEngine(address(spoofed), "SPOOFED_ERC165");

        // Upgrade válido v1 -> v2
        uint256 w1BalBefore = eurt.balanceOf(TestWallets.W1);
        uint256 w8BalBefore = eurt.balanceOf(TestWallets.W8);

        vm.expectEmit(true, true, true, true);
        emit IRegulatedToken.ComplianceEngineUpgraded(
            2,
            address(engineV1),
            address(engineV2),
            "RAISE_CONCENTRATION_TO_50_PCT",
            governance,
            T0
        );
        eurt.setComplianceEngine(address(engineV2), "RAISE_CONCENTRATION_TO_50_PCT");
        vm.stopPrank();

        assertEq(eurt.engineVersion(), 2);
        assertEq(address(eurt.complianceEngine()), address(engineV2));
        // Saldos intactos sem migração
        assertEq(eurt.balanceOf(TestWallets.W1), w1BalBefore);
        assertEq(eurt.balanceOf(TestWallets.W8), w8BalBefore);

        // Nova regra entra em vigor imediatamente: W1 -> W8 com 400 EURt (antes bloqueada em 20%) agora passa!
        vm.prank(TestWallets.W1);
        assertTrue(eurt.transfer(TestWallets.W8, 400 * SCALE));
        assertEq(eurt.balanceOf(TestWallets.W8), 2_080 * SCALE);
    }

    // -------------------------------------------------------------------------
    // Reserve Attestation Hook (IReserveAttestation)
    // -------------------------------------------------------------------------

    function test_ReserveAttestationHookLifecycle() public {
        // Validações de governança em setReserveAttestation
        bytes32 govRole = eurt.GOVERNANCE_ROLE();
        vm.prank(unauthorized);
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector,
                unauthorized,
                govRole
            )
        );
        eurt.setReserveAttestation(address(attestation), "UNAUTH");

        vm.startPrank(governance);
        vm.expectRevert(IRegulatedToken.EmptyReason.selector);
        eurt.setReserveAttestation(address(attestation), "");

        vm.expectRevert(
            abi.encodeWithSelector(IRegulatedToken.InvalidReserveAttestation.selector, unauthorized)
        );
        eurt.setReserveAttestation(unauthorized, "EOA_NOT_ALLOWED");

        // Contrato existente que não implementa IReserveAttestation (ex.: IdentityRegistry) rejeitado
        vm.expectRevert(
            abi.encodeWithSelector(IRegulatedToken.InvalidReserveAttestation.selector, address(registry))
        );
        eurt.setReserveAttestation(address(registry), "WRONG_CONTRACT_IDENTITY_REGISTRY");

        NonErc165Contract nonErc165 = new NonErc165Contract();
        vm.expectRevert(
            abi.encodeWithSelector(IRegulatedToken.InvalidReserveAttestation.selector, address(nonErc165))
        );
        eurt.setReserveAttestation(address(nonErc165), "NO_ERC165_ATTESTATION");

        SpoofedErc165Contract spoofedAtt = new SpoofedErc165Contract();
        vm.expectRevert(
            abi.encodeWithSelector(IRegulatedToken.InvalidReserveAttestation.selector, address(spoofedAtt))
        );
        eurt.setReserveAttestation(address(spoofedAtt), "SPOOFED_ERC165_ATTESTATION");

        // Conecta atestação
        vm.expectEmit(true, true, false, true);
        emit IRegulatedToken.ReserveAttestationUpdated(
            address(0),
            address(attestation),
            "ENABLE_POR_V1",
            governance,
            T0
        );
        eurt.setReserveAttestation(address(attestation), "ENABLE_POR_V1");
        vm.stopPrank();

        assertEq(address(eurt.reserveAttestation()), address(attestation));

        // 1) Atestação válida cobrindo até 10.200 EURt por 1 dia -> mint de 150 EURt aprovado
        uint64 validUntil = T0 + 1 days;
        attestation.attestReserve(address(eurt), 10_200 * SCALE, validUntil, keccak256("POR_1"));

        vm.prank(issuer);
        eurt.mint(TestWallets.W2, 150 * SCALE);
        assertEq(eurt.totalSupply(), 10_150 * SCALE);

        // 2) Mint que ultrapassa attestedReserve (10.150 + 51 = 10.201 > 10.200) -> bloqueado com código 13
        vm.prank(issuer);
        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.ReserveAttestationInvalid.selector,
                address(eurt),
                10_201 * SCALE,
                10_200 * SCALE,
                validUntil
            )
        );
        eurt.mint(TestWallets.W2, 51 * SCALE);

        // 3) Expiração da atestação (block.timestamp == validUntil) -> mesmo 1 unidade atômica é bloqueada
        vm.warp(validUntil);
        vm.prank(issuer);
        vm.expectRevert(
            abi.encodeWithSelector(
                IComplianceEngine.ReserveAttestationInvalid.selector,
                address(eurt),
                10_150 * SCALE + 1,
                10_200 * SCALE,
                validUntil
            )
        );
        eurt.mint(TestWallets.W2, 1);

        // 4) Renovação da atestação retoma o mint
        uint64 renewedValidUntil = validUntil + 7 days;
        attestation.attestReserve(
            address(eurt),
            12_000 * SCALE,
            renewedValidUntil,
            keccak256("POR_2")
        );
        vm.prank(issuer);
        eurt.mint(TestWallets.W2, 100 * SCALE);
        assertEq(eurt.totalSupply(), 10_250 * SCALE);

        // 5) Expirando novamente e desconectando (address(0)) retoma o mint sem checagem de lastro
        uint64 afterExpiry = validUntil + 8 days;
        vm.warp(afterExpiry);

        vm.expectEmit(true, true, false, true);
        emit IRegulatedToken.ReserveAttestationUpdated(
            address(attestation),
            address(0),
            "DISABLE_POR",
            governance,
            afterExpiry
        );
        vm.prank(governance);
        eurt.setReserveAttestation(address(0), "DISABLE_POR");
        assertEq(address(eurt.reserveAttestation()), address(0));

        vm.prank(issuer);
        eurt.mint(TestWallets.W2, 50 * SCALE);
        assertEq(eurt.totalSupply(), 10_300 * SCALE);
    }
}
