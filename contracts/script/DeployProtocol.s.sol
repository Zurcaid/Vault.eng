// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console2} from "forge-std/console2.sol";
import {IdentityRegistry} from "../src/IdentityRegistry.sol";
import {ComplianceEngine} from "../src/ComplianceEngine.sol";
import {RegulatedToken} from "../src/RegulatedToken.sol";
import {SecondaryMarket} from "../src/SecondaryMarket.sol";
import {ReserveAttestation} from "../src/ReserveAttestation.sol";
import {ProtocolScriptBase} from "./ProtocolScriptBase.sol";
import {TestWallets} from "./TestWallets.sol";

/// @title DeployProtocol
/// @notice Script oficial da Fase 6 para deploy e configuração inicial do protocolo regulado
///         (IdentityRegistry, ComplianceEngine, EURt, USDt, GBPt e SecondaryMarket).
/// @dev Exporta metadados públicos de deploy em `contracts/deployments/<chainId>.json`.
///      Uso:
///      - Local (Anvil): `forge script script/DeployProtocol.s.sol:DeployProtocol --rpc-url anvil --broadcast`
///      - Base Sepolia:  `forge script script/DeployProtocol.s.sol:DeployProtocol --rpc-url base_sepolia --broadcast --verify`
///      - Sepolia L1:    `forge script script/DeployProtocol.s.sol:DeployProtocol --rpc-url sepolia --broadcast --verify`
contract DeployProtocol is ProtocolScriptBase {
    uint16 internal constant MAX_CONCENTRATION_BPS = 2_000; // 20,00%
    uint16 internal constant SELLER_FEE_BPS = 50; // 0,50%
    uint16 internal constant BUYER_FEE_BPS = 50; // 0,50%
    uint16 internal constant PRIMARY_FEE_BPS = 50; // 0,50%

    function run() external returns (DeploymentAddresses memory deployed) {
        uint256 deployerPk = _resolveDeployerPrivateKey();
        address deployer = vm.addr(deployerPk);
        address feeCollector = _resolveFeeCollector(deployer);

        uint16[] memory allowedJurisdictions = new uint16[](5);
        allowedJurisdictions[0] = TestWallets.JURISDICTION_BR; // 76
        allowedJurisdictions[1] = TestWallets.JURISDICTION_PT; // 620
        allowedJurisdictions[2] = TestWallets.JURISDICTION_DE; // 276
        allowedJurisdictions[3] = TestWallets.JURISDICTION_US; // 840
        allowedJurisdictions[4] = TestWallets.JURISDICTION_GB; // 826

        vm.startBroadcast(deployerPk);

        // 1. Deploy dos contratos centrais
        IdentityRegistry identityRegistry = new IdentityRegistry(
            deployer,
            deployer,
            allowedJurisdictions
        );

        ComplianceEngine complianceEngine = new ComplianceEngine(
            deployer,
            deployer,
            address(identityRegistry),
            MAX_CONCENTRATION_BPS
        );

        RegulatedToken eurt = new RegulatedToken(
            "Euro Tokenizado",
            "EURt",
            deployer,
            deployer,
            deployer,
            address(complianceEngine)
        );

        RegulatedToken usdt = new RegulatedToken(
            "Dolar Tokenizado",
            "USDt",
            deployer,
            deployer,
            deployer,
            address(complianceEngine)
        );

        RegulatedToken gbpt = new RegulatedToken(
            "Libra Tokenizada",
            "GBPt",
            deployer,
            deployer,
            deployer,
            address(complianceEngine)
        );

        SecondaryMarket market = new SecondaryMarket(
            deployer,
            deployer,
            feeCollector,
            SELLER_FEE_BPS,
            BUYER_FEE_BPS,
            PRIMARY_FEE_BPS
        );

        ReserveAttestation reserveAttestation = new ReserveAttestation(
            deployer,
            deployer,
            deployer
        );

        // 2. Governança obrigatória pós-deploy
        complianceEngine.setSystemExempt(address(market), true, "SecondaryMarket escrow contract");
        complianceEngine.setSystemExempt(feeCollector, true, "Protocol fee collector");
        complianceEngine.setEscrowContract(address(market), true, "SecondaryMarket DvP escrow");

        market.setPairAllowed(address(eurt), address(usdt), true);
        market.setPairAllowed(address(gbpt), address(usdt), true);
        market.setPairAllowed(address(eurt), address(gbpt), true);

        // 3. Acoplamento do módulo de Prova de Lastro (Fase 8) + Pausa Automática em EURt, USDt e GBPt
        _attachReserveAttestation(reserveAttestation, eurt);
        _attachReserveAttestation(reserveAttestation, usdt);
        _attachReserveAttestation(reserveAttestation, gbpt);

        vm.stopBroadcast();

        deployed = DeploymentAddresses({
            deployer: deployer,
            feeCollector: feeCollector,
            identityRegistry: address(identityRegistry),
            complianceEngine: address(complianceEngine),
            eurt: address(eurt),
            usdt: address(usdt),
            gbpt: address(gbpt),
            secondaryMarket: address(market),
            reserveAttestation: address(reserveAttestation)
        });

        _writeDeploymentJson(deployed, allowedJurisdictions);
        _logSummary(deployed);
    }

    function _writeDeploymentJson(
        DeploymentAddresses memory d,
        uint16[] memory allowedJurisdictions
    ) private {
        string memory contractsKey = "contracts";
        vm.serializeAddress(contractsKey, "identityRegistry", d.identityRegistry);
        vm.serializeAddress(contractsKey, "complianceEngine", d.complianceEngine);
        vm.serializeAddress(contractsKey, "eurt", d.eurt);
        vm.serializeAddress(contractsKey, "usdt", d.usdt);
        vm.serializeAddress(contractsKey, "gbpt", d.gbpt);
        vm.serializeAddress(contractsKey, "secondaryMarket", d.secondaryMarket);
        string memory contractsJson = vm.serializeAddress(
            contractsKey,
            "reserveAttestation",
            d.reserveAttestation
        );

        uint256[] memory jurisdictionsUint = new uint256[](allowedJurisdictions.length);
        for (uint256 i = 0; i < allowedJurisdictions.length; ++i) {
            jurisdictionsUint[i] = allowedJurisdictions[i];
        }

        string memory configKey = "config";
        vm.serializeUint(configKey, "maxConcentrationBps", MAX_CONCENTRATION_BPS);
        vm.serializeUint(configKey, "sellerFeeBps", SELLER_FEE_BPS);
        vm.serializeUint(configKey, "buyerFeeBps", BUYER_FEE_BPS);
        vm.serializeUint(configKey, "primaryFeeBps", PRIMARY_FEE_BPS);
        string memory configJson = vm.serializeUint(configKey, "allowedJurisdictions", jurisdictionsUint);

        string memory rootKey = "deployment";
        vm.serializeUint(rootKey, "chainId", block.chainid);
        vm.serializeString(rootKey, "networkName", _networkName());
        vm.serializeUint(rootKey, "deployedAt", block.timestamp);
        vm.serializeUint(rootKey, "deployedBlock", block.number);
        vm.serializeAddress(rootKey, "deployer", d.deployer);
        vm.serializeAddress(rootKey, "feeCollector", d.feeCollector);
        vm.serializeString(rootKey, "contracts", contractsJson);
        string memory finalJson = vm.serializeString(rootKey, "config", configJson);

        vm.createDir("./deployments", true);
        string memory outPath = _deploymentFilePath();
        vm.writeJson(finalJson, outPath);
        console2.log("[DeployProtocol] JSON exportado em:", outPath);
    }

    function _logSummary(DeploymentAddresses memory d) private view {
        console2.log("=== DeployProtocol Concluido ===");
        console2.log("Chain ID:         ", block.chainid);
        console2.log("Network:          ", _networkName());
        console2.log("Deployed Block:   ", block.number);
        console2.log("Deployer:         ", d.deployer);
        console2.log("FeeCollector:     ", d.feeCollector);
        console2.log("IdentityRegistry: ", d.identityRegistry);
        console2.log("ComplianceEngine: ", d.complianceEngine);
        console2.log("EURt:             ", d.eurt);
        console2.log("USDt:             ", d.usdt);
        console2.log("GBPt:             ", d.gbpt);
        console2.log("SecondaryMarket:  ", d.secondaryMarket);
        console2.log("ReserveAttest.:   ", d.reserveAttestation);
    }

    function _attachReserveAttestation(
        ReserveAttestation reserveAttestation,
        RegulatedToken token
    ) private {
        reserveAttestation.setAutoPauseEnabled(
            address(token),
            true,
            "Initial reserve auto-pause policy"
        );
        token.grantRole(token.GOVERNANCE_ROLE(), address(reserveAttestation));
        token.setReserveAttestation(
            address(reserveAttestation),
            "Attach Phase 8 ReserveAttestation module"
        );
    }
}
