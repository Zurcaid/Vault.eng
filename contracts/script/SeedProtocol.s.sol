// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console2} from "forge-std/console2.sol";
import {IdentityRegistry} from "../src/IdentityRegistry.sol";
import {ComplianceEngine} from "../src/ComplianceEngine.sol";
import {RegulatedToken} from "../src/RegulatedToken.sol";
import {ReserveAttestation} from "../src/ReserveAttestation.sol";
import {ProtocolScriptBase} from "./ProtocolScriptBase.sol";
import {TestWallets} from "./TestWallets.sol";

/// @title SeedProtocol
/// @notice Provisiona o cenário oficial das 9 carteiras sintéticas (`W1..W9`) executando cada etapa
///         com sua conta operacional segregada real:
///         - Etapa 0: Financiamento econômico de gás (apenas contas < 0.0003 ETH completadas até 0.0005 ETH);
///         - Etapa A: `COMPLIANCE_ROLE` (#10) cadastra identidades elegíveis;
///         - Etapa A.5: `ATTESTER_ROLE` (#13) publica lastro inicial 1:1 de 10.000 por ativo;
///         - Etapa B: `ISSUER_ROLE` (#11) cunha 10.000 EURt, USDt e GBPt;
///         - Etapa C: `COMPLIANCE_ROLE` (#10) aplica estados restritos finais (`W4`, `W5`, `W6`, `W7`, `W9`).
contract SeedProtocol is ProtocolScriptBase {
    uint256 internal constant SCALE = TestWallets.TOKEN_SCALE;
    uint256 internal constant TARGET_SUPPLY = 10_000 * SCALE;

    // Adendo de orçamento de gás (Base Sepolia): completa apenas contas < 0.0003 ETH até 0.0005 ETH
    uint256 internal constant GAS_MIN_THRESHOLD = 0.0003 ether;
    uint256 internal constant GAS_TOPUP_TARGET = 0.0005 ether;

    uint256 internal constant W1_EURT = 500 * SCALE;
    uint256 internal constant W2_EURT = 100 * SCALE;
    uint256 internal constant W4_EURT = 100 * SCALE;
    uint256 internal constant W5_EURT = 100 * SCALE;
    uint256 internal constant W6_EURT = 200 * SCALE;
    uint256 internal constant W7_EURT = 100 * SCALE;
    uint256 internal constant W8_EURT = 1_680 * SCALE;
    uint256 internal constant W9_EURT = 50 * SCALE;
    uint256 internal constant TREASURY_EURT = 7_170 * SCALE;

    uint256 internal constant W1_USDT = 1_000 * SCALE;
    uint256 internal constant W2_USDT = 2_000 * SCALE;
    uint256 internal constant W4_USDT = 500 * SCALE;
    uint256 internal constant W5_USDT = 500 * SCALE;
    uint256 internal constant W6_USDT = 500 * SCALE;
    uint256 internal constant W7_USDT = 500 * SCALE;
    uint256 internal constant W8_USDT = 1_000 * SCALE;
    uint256 internal constant TREASURY_USDT = 4_000 * SCALE;

    uint256 internal constant W1_GBPT = 500 * SCALE;
    uint256 internal constant W2_GBPT = 500 * SCALE;
    uint256 internal constant TREASURY_GBPT = 9_000 * SCALE;

    struct SeedTimestamps {
        uint64 oneYearExpiry;
        uint64 reserveValidUntil;
        uint64 shortTtl;
        uint64 shortExpiry;
        uint64 w6Lockup;
        uint64 w9Lockup;
    }

    struct RoleKeys {
        uint256 deployerPk;
        uint256 compliancePk;
        uint256 issuerPk;
        uint256 attesterPk;
    }

    function run() external {
        DeploymentAddresses memory d = _loadDeployment();
        DemoWallets memory w = _resolveDemoWallets();
        RoleKeys memory keys = _loadAndVerifyKeys(d);

        require(
            !ComplianceEngine(d.complianceEngine).enforceConcentrationOnMint(),
            "SeedProtocol: enforceConcentrationOnMint must be false"
        );
        require(
            RegulatedToken(d.eurt).totalSupply() == 0 &&
                RegulatedToken(d.usdt).totalSupply() == 0 &&
                RegulatedToken(d.gbpt).totalSupply() == 0,
            "SeedProtocol: protocol tokens already minted"
        );

        SeedTimestamps memory ts = _buildTimestamps();

        uint256 totalFundedWei = _fundOperationalAndDemoAccounts(keys.deployerPk, d.roles, w);
        _stepA_RegisterIdentities(keys.compliancePk, d.identityRegistry, d.deployer, w, ts);
        _stepA5_PublishReserves(keys.attesterPk, d, ts);
        _stepB_MintTokens(keys.issuerPk, d, w);
        _stepC_ApplyRestrictions(keys.compliancePk, d.identityRegistry, w, ts);

        _assertSeeded(d, w);
        _writeWalletsJson(d, w, ts);
        _logSummary(d, w, ts.shortTtl, totalFundedWei);
    }

    function _loadAndVerifyKeys(DeploymentAddresses memory d) private view returns (RoleKeys memory keys) {
        keys = RoleKeys({
            deployerPk: _resolveDeployerPrivateKey(),
            compliancePk: _resolveDerivedKey(COMPLIANCE_DERIVATION_INDEX),
            issuerPk: _resolveDerivedKey(ISSUER_DERIVATION_INDEX),
            attesterPk: _resolveDerivedKey(ATTESTER_DERIVATION_INDEX)
        });
        require(vm.addr(keys.deployerPk) == d.deployer, "SeedProtocol: signer does not match deployment deployer");
        require(vm.addr(keys.compliancePk) == d.roles.compliance, "SeedProtocol: compliance key mismatch");
        require(vm.addr(keys.issuerPk) == d.roles.issuer, "SeedProtocol: issuer key mismatch");
        require(vm.addr(keys.attesterPk) == d.roles.attester, "SeedProtocol: attester key mismatch");
    }

    function _buildTimestamps() private view returns (SeedTimestamps memory ts) {
        uint64 wallClockTs = uint64(vm.unixTime() / 1000);
        uint64 blockTs = uint64(block.timestamp);
        uint64 baseTs = wallClockTs > blockTs ? wallClockTs : blockTs;
        uint64 shortTtl = _resolveShortKycTtlSeconds();
        ts = SeedTimestamps({
            oneYearExpiry: baseTs + 365 days,
            reserveValidUntil: baseTs + 30 days,
            shortTtl: shortTtl,
            shortExpiry: baseTs + shortTtl,
            w6Lockup: baseTs + 12 days + 4 hours,
            w9Lockup: baseTs + 10 days
        });
    }

    function _stepA_RegisterIdentities(
        uint256 compliancePk,
        address registryAddr,
        address deployer,
        DemoWallets memory w,
        SeedTimestamps memory ts
    ) private {
        IdentityRegistry registry = IdentityRegistry(registryAddr);
        vm.startBroadcast(compliancePk);
        registry.setIdentity(deployer, TestWallets.JURISDICTION_BR, 0, ts.oneYearExpiry);
        registry.setIdentity(w.w1, TestWallets.JURISDICTION_BR, 0, ts.oneYearExpiry);
        registry.setIdentity(w.w2, TestWallets.JURISDICTION_PT, 0, ts.oneYearExpiry);
        registry.setIdentity(w.w4, TestWallets.JURISDICTION_BR, 0, ts.oneYearExpiry);
        registry.setIdentity(w.w5, TestWallets.JURISDICTION_DE, 0, ts.oneYearExpiry);
        registry.setIdentity(w.w6, TestWallets.JURISDICTION_BR, 0, ts.oneYearExpiry);
        registry.setIdentity(w.w7, TestWallets.JURISDICTION_BR, 0, ts.oneYearExpiry);
        registry.setIdentity(w.w8, TestWallets.JURISDICTION_BR, 0, ts.oneYearExpiry);
        registry.setIdentity(w.w9, TestWallets.JURISDICTION_BR, 0, ts.oneYearExpiry);
        vm.stopBroadcast();
    }

    function _stepA5_PublishReserves(
        uint256 attesterPk,
        DeploymentAddresses memory d,
        SeedTimestamps memory ts
    ) private {
        ReserveAttestation att = ReserveAttestation(d.reserveAttestation);
        vm.startBroadcast(attesterPk);
        att.publishAttestation(d.eurt, TARGET_SUPPLY, ts.reserveValidUntil, keccak256("INITIAL_RESERVE_ATTESTATION_V2_EURT"));
        att.publishAttestation(d.usdt, TARGET_SUPPLY, ts.reserveValidUntil, keccak256("INITIAL_RESERVE_ATTESTATION_V2_USDT"));
        att.publishAttestation(d.gbpt, TARGET_SUPPLY, ts.reserveValidUntil, keccak256("INITIAL_RESERVE_ATTESTATION_V2_GBPT"));
        vm.stopBroadcast();
    }

    function _stepB_MintTokens(
        uint256 issuerPk,
        DeploymentAddresses memory d,
        DemoWallets memory w
    ) private {
        RegulatedToken eurt = RegulatedToken(d.eurt);
        RegulatedToken usdt = RegulatedToken(d.usdt);
        RegulatedToken gbpt = RegulatedToken(d.gbpt);

        vm.startBroadcast(issuerPk);
        eurt.mint(w.w1, W1_EURT);
        eurt.mint(w.w2, W2_EURT);
        eurt.mint(w.w4, W4_EURT);
        eurt.mint(w.w5, W5_EURT);
        eurt.mint(w.w6, W6_EURT);
        eurt.mint(w.w7, W7_EURT);
        eurt.mint(w.w8, W8_EURT);
        eurt.mint(w.w9, W9_EURT);
        eurt.mint(d.deployer, TREASURY_EURT);

        usdt.mint(w.w1, W1_USDT);
        usdt.mint(w.w2, W2_USDT);
        usdt.mint(w.w4, W4_USDT);
        usdt.mint(w.w5, W5_USDT);
        usdt.mint(w.w6, W6_USDT);
        usdt.mint(w.w7, W7_USDT);
        usdt.mint(w.w8, W8_USDT);
        usdt.mint(d.deployer, TREASURY_USDT);

        gbpt.mint(w.w1, W1_GBPT);
        gbpt.mint(w.w2, W2_GBPT);
        gbpt.mint(d.deployer, TREASURY_GBPT);
        vm.stopBroadcast();
    }

    function _stepC_ApplyRestrictions(
        uint256 compliancePk,
        address registryAddr,
        DemoWallets memory w,
        SeedTimestamps memory ts
    ) private {
        IdentityRegistry registry = IdentityRegistry(registryAddr);
        vm.startBroadcast(compliancePk);
        registry.revokeIdentity(w.w4, "DEMO_REVOKED_WALLET");
        registry.setLockup(w.w6, ts.w6Lockup);
        registry.setIdentity(w.w7, TestWallets.JURISDICTION_RESTRICTED, 0, ts.oneYearExpiry);
        registry.setIdentity(w.w5, TestWallets.JURISDICTION_DE, 0, ts.shortExpiry);
        registry.setIdentity(w.w9, TestWallets.JURISDICTION_RESTRICTED, ts.w9Lockup, ts.shortExpiry);
        vm.stopBroadcast();
    }

    function _assertSeeded(DeploymentAddresses memory d, DemoWallets memory w) private view {
        ReserveAttestation att = ReserveAttestation(d.reserveAttestation);
        require(RegulatedToken(d.eurt).totalSupply() == TARGET_SUPPLY, "SeedProtocol: EURt totalSupply mismatch");
        require(RegulatedToken(d.usdt).totalSupply() == TARGET_SUPPLY, "SeedProtocol: USDt totalSupply mismatch");
        require(RegulatedToken(d.gbpt).totalSupply() == TARGET_SUPPLY, "SeedProtocol: GBPt totalSupply mismatch");
        require(RegulatedToken(d.eurt).balanceOf(w.w8) == W8_EURT, "SeedProtocol: W8 EURt balance mismatch");
        require(att.isReserveValid(d.eurt, TARGET_SUPPLY), "SeedProtocol: EURt reserve invalid");
        require(!att.isReserveValid(d.eurt, TARGET_SUPPLY + 1), "SeedProtocol: EURt cap not tight");
        require(att.isReserveValid(d.usdt, TARGET_SUPPLY), "SeedProtocol: USDt reserve invalid");
        require(att.isReserveValid(d.gbpt, TARGET_SUPPLY), "SeedProtocol: GBPt reserve invalid");
    }

    function _fundOperationalAndDemoAccounts(
        uint256 deployerPk,
        ProtocolRoles memory roles,
        DemoWallets memory w
    ) private returns (uint256 totalFunded) {
        if (block.chainid == ANVIL_CHAIN_ID) {
            return 0;
        }

        address[13] memory targets = [
            roles.compliance,
            roles.issuer,
            roles.governance,
            roles.attester,
            w.w1,
            w.w2,
            w.w3,
            w.w4,
            w.w5,
            w.w6,
            w.w7,
            w.w8,
            w.w9
        ];

        bool anyNeedsFunding = false;
        for (uint256 i = 0; i < targets.length; ++i) {
            if (targets[i].balance < GAS_MIN_THRESHOLD) {
                anyNeedsFunding = true;
                break;
            }
        }
        if (!anyNeedsFunding) {
            return 0;
        }

        vm.startBroadcast(deployerPk);
        for (uint256 i = 0; i < targets.length; ++i) {
            address target = targets[i];
            if (target.balance < GAS_MIN_THRESHOLD) {
                uint256 delta = GAS_TOPUP_TARGET - target.balance;
                (bool ok, ) = payable(target).call{value: delta}("");
                require(ok, "SeedProtocol: ETH funding transfer failed");
                totalFunded += delta;
            }
        }
        vm.stopBroadcast();
    }

    function _writeWalletsJson(
        DeploymentAddresses memory d,
        DemoWallets memory w,
        SeedTimestamps memory ts
    ) private {
        string memory walletsKey = "wallets";
        vm.serializeAddress(walletsKey, "W1", w.w1);
        vm.serializeAddress(walletsKey, "W2", w.w2);
        vm.serializeAddress(walletsKey, "W3", w.w3);
        vm.serializeAddress(walletsKey, "W4", w.w4);
        vm.serializeAddress(walletsKey, "W5", w.w5);
        vm.serializeAddress(walletsKey, "W6", w.w6);
        vm.serializeAddress(walletsKey, "W7", w.w7);
        vm.serializeAddress(walletsKey, "W8", w.w8);
        string memory walletsJson = vm.serializeAddress(walletsKey, "W9", w.w9);

        string memory metaKey = "seedMeta";
        vm.serializeUint(metaKey, "shortKycTtlSeconds", ts.shortTtl);
        vm.serializeUint(metaKey, "w5AndW9KycExpiresAt", ts.shortExpiry);
        vm.serializeUint(metaKey, "w6LockupUntil", ts.w6Lockup);
        string memory metaJson = vm.serializeUint(metaKey, "w9LockupUntil", ts.w9Lockup);

        string memory rootKey = "walletsRoot";
        vm.serializeUint(rootKey, "chainId", block.chainid);
        vm.serializeString(rootKey, "networkName", _networkName());
        vm.serializeUint(rootKey, "seededAt", block.timestamp);
        vm.serializeAddress(rootKey, "deployer", d.deployer);
        vm.serializeAddress(rootKey, "feeCollector", d.feeCollector);
        vm.serializeString(rootKey, "wallets", walletsJson);
        string memory finalJson = vm.serializeString(rootKey, "seedMeta", metaJson);

        vm.createDir("./deployments", true);
        string memory outPath = _walletsFilePath();
        vm.writeJson(finalJson, outPath);
        console2.log("[SeedProtocol] Mapa publico W1..W9 exportado em:", outPath);
    }

    function _logSummary(
        DeploymentAddresses memory d,
        DemoWallets memory w,
        uint64 shortTtl,
        uint256 totalFundedWei
    ) private view {
        console2.log("=== SeedProtocol Concluido (Assinado por Papeis Segregados) ===");
        console2.log("Chain ID:         ", block.chainid);
        console2.log("Deployer/Treasury:", d.deployer);
        console2.log("Compliance (#10): ", d.roles.compliance);
        console2.log("Issuer (#11):     ", d.roles.issuer);
        console2.log("Attester (#13):   ", d.roles.attester);
        console2.log("FeeCollector(#14):", d.feeCollector);
        console2.log("W1..W9 OK | Short KYC TTL (s):", shortTtl);
        console2.log("W1:", w.w1);
        console2.log("W8:", w.w8);
        console2.log("Total Gas Funded (wei):", totalFundedWei);
    }
}
