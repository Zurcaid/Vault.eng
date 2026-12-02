// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ERC165} from "@openzeppelin/contracts/utils/introspection/ERC165.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";

import {IIdentityRegistry} from "../src/interfaces/IIdentityRegistry.sol";
import {IComplianceEngine} from "../src/interfaces/IComplianceEngine.sol";
import {IRegulatedToken} from "../src/interfaces/IRegulatedToken.sol";
import {ISecondaryMarket} from "../src/interfaces/ISecondaryMarket.sol";
import {IReserveAttestation} from "../src/interfaces/IReserveAttestation.sol";
import {TestWallets} from "../script/TestWallets.sol";

/// @dev Harness mínimo exclusivo de smoke test (Fase 2) para provar compilação e composição
///      de OpenZeppelin Contracts v5 (`ERC20`, `AccessControl`, `Pausable`, `ReentrancyGuard`, `ERC165`).
///      Não representa implementação de produção das Fases 3 e 4.
contract OzV5SmokeHarness is ERC20, AccessControl, Pausable, ReentrancyGuard {
    bytes32 public constant GOVERNANCE_ROLE = keccak256("GOVERNANCE_ROLE");

    constructor(address admin) ERC20("Smoke Euro", "sEURt") {
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(GOVERNANCE_ROLE, admin);
    }

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mintSmoke(address to, uint256 amount) external onlyRole(GOVERNANCE_ROLE) nonReentrant {
        _mint(to, amount);
    }

    function pause() external onlyRole(GOVERNANCE_ROLE) {
        _pause();
    }

    function unpause() external onlyRole(GOVERNANCE_ROLE) {
        _unpause();
    }

    function _update(address from, address to, uint256 value) internal override whenNotPaused {
        super._update(from, to, value);
    }

    function supportsInterface(bytes4 interfaceId) public view override(AccessControl) returns (bool) {
        return super.supportsInterface(interfaceId);
    }
}

/// @dev Stub mínimo ERC-165 para validar suporte aos interfaceIds exigidos na governança versionável.
contract InterfaceIdSmokeStub is ERC165 {
    function supportsInterface(bytes4 interfaceId) public view override returns (bool) {
        return
            interfaceId == type(IComplianceEngine).interfaceId ||
            interfaceId == type(IReserveAttestation).interfaceId ||
            super.supportsInterface(interfaceId);
    }
}

/// @title SetupSmokeTest
/// @notice Smoke test da Fase 2: valida compilação solc 0.8.24/cancun, OpenZeppelin v5,
///         interfaceIds ERC-165, herança `IERC20Metadata` em `IRegulatedToken` e carteiras sintéticas.
contract SetupSmokeTest is Test {
    OzV5SmokeHarness internal harness;
    InterfaceIdSmokeStub internal erc165Stub;

    function setUp() public {
        harness = new OzV5SmokeHarness(TestWallets.ADMIN);
        erc165Stub = new InterfaceIdSmokeStub();
    }

    function test_OpenZeppelinV5ModulesWork() public {
        assertEq(harness.decimals(), 6);
        assertTrue(harness.hasRole(harness.DEFAULT_ADMIN_ROLE(), TestWallets.ADMIN));
        assertTrue(harness.hasRole(harness.GOVERNANCE_ROLE(), TestWallets.ADMIN));

        vm.prank(TestWallets.ADMIN);
        harness.mintSmoke(TestWallets.W1, 100 * TestWallets.TOKEN_SCALE);
        assertEq(harness.balanceOf(TestWallets.W1), 100 * TestWallets.TOKEN_SCALE);

        vm.prank(TestWallets.ADMIN);
        harness.pause();
        assertTrue(harness.paused());

        vm.prank(TestWallets.W1);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        bool ok = harness.transfer(TestWallets.W2, 10 * TestWallets.TOKEN_SCALE);
        assertFalse(ok);

        vm.prank(TestWallets.ADMIN);
        harness.unpause();
        assertFalse(harness.paused());

        vm.prank(TestWallets.W1);
        bool transferred = harness.transfer(TestWallets.W2, 10 * TestWallets.TOKEN_SCALE);
        assertTrue(transferred);
        assertEq(harness.balanceOf(TestWallets.W2), 10 * TestWallets.TOKEN_SCALE);
    }

    function test_GovernanceInterfaceIdsAreNonZeroAndDistinct() public view {
        bytes4 complianceId = type(IComplianceEngine).interfaceId;
        bytes4 reserveId = type(IReserveAttestation).interfaceId;
        bytes4 identityId = type(IIdentityRegistry).interfaceId;
        bytes4 marketId = type(ISecondaryMarket).interfaceId;
        bytes4 regulatedTokenId = type(IRegulatedToken).interfaceId;
        bytes4 erc20MetadataId = type(IERC20Metadata).interfaceId;
        bytes4 erc20Id = type(IERC20).interfaceId;

        assertTrue(complianceId != bytes4(0), "IComplianceEngine interfaceId must be non-zero");
        assertTrue(reserveId != bytes4(0), "IReserveAttestation interfaceId must be non-zero");
        assertTrue(complianceId != bytes4(0xffffffff), "IComplianceEngine interfaceId invalid");
        assertTrue(reserveId != bytes4(0xffffffff), "IReserveAttestation interfaceId invalid");
        assertTrue(complianceId != reserveId, "interfaceIds must be distinct");

        assertTrue(identityId != bytes4(0), "IIdentityRegistry interfaceId must be non-zero");
        assertTrue(marketId != bytes4(0), "ISecondaryMarket interfaceId must be non-zero");
        assertTrue(regulatedTokenId != bytes4(0), "IRegulatedToken interfaceId must be non-zero");
        assertTrue(erc20MetadataId != bytes4(0), "IERC20Metadata interfaceId must be non-zero");
        assertTrue(erc20Id != bytes4(0), "IERC20 interfaceId must be non-zero");

        assertTrue(erc165Stub.supportsInterface(type(IERC165).interfaceId));
        assertTrue(erc165Stub.supportsInterface(complianceId));
        assertTrue(erc165Stub.supportsInterface(reserveId));
        assertFalse(erc165Stub.supportsInterface(bytes4(0xffffffff)));
    }

    function test_IRegulatedTokenInheritsIERC20Metadata() public view {
        // Verifica em tempo de compilação e execução que IRegulatedToken herda IERC20Metadata / IERC20
        IRegulatedToken token = IRegulatedToken(address(harness));
        IERC20Metadata asMetadata = token;
        IERC20 asErc20 = token;

        assertEq(token.name(), "Smoke Euro");
        assertEq(token.symbol(), "sEURt");
        assertEq(token.decimals(), 6);
        assertEq(asMetadata.decimals(), 6);
        assertEq(asErc20.totalSupply(), 0);
        assertEq(token.paused(), false);
    }

    function test_SyntheticWalletsAreDeterministicAndUnique() public pure {
        address[10] memory addrs = TestWallets.allAddresses();
        for (uint256 i = 0; i < addrs.length; i++) {
            assertTrue(addrs[i] != address(0), "wallet cannot be zero");
            for (uint256 j = i + 1; j < addrs.length; j++) {
                assertTrue(addrs[i] != addrs[j], "duplicate wallet address");
            }
        }

        TestWallets.SyntheticProfile[9] memory profiles = TestWallets.syntheticProfiles();
        assertEq(profiles[0].wallet, TestWallets.W1);
        assertEq(profiles[0].jurisdiction, TestWallets.JURISDICTION_BR);
        assertEq(profiles[1].wallet, TestWallets.W2);
        assertEq(profiles[1].jurisdiction, TestWallets.JURISDICTION_PT);
        assertEq(uint8(profiles[2].targetStatus), uint8(IIdentityRegistry.IdentityStatus.NONE));
        assertEq(uint8(profiles[3].targetStatus), uint8(IIdentityRegistry.IdentityStatus.REVOKED));
        assertEq(profiles[5].lockupOffsetSeconds, int64(12 days + 4 hours));
        assertEq(profiles[7].initialEurt, 1_680 * TestWallets.TOKEN_SCALE);
        assertEq(profiles[8].jurisdiction, TestWallets.JURISDICTION_RESTRICTED);
    }
}
