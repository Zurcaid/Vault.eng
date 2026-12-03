// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console2} from "forge-std/console2.sol";
import {IdentityRegistry} from "../src/IdentityRegistry.sol";
import {ComplianceEngine} from "../src/ComplianceEngine.sol";
import {RegulatedToken} from "../src/RegulatedToken.sol";
import {SecondaryMarket} from "../src/SecondaryMarket.sol";
import {ReserveAttestation} from "../src/ReserveAttestation.sol";
import {ProtocolTimelock} from "../src/ProtocolTimelock.sol";
import {ProtocolScriptBase} from "./ProtocolScriptBase.sol";
import {TestWallets} from "./TestWallets.sol";

/// @title DeployProtocol
/// @notice Script oficial para deploy completo com governança hardening:
///         - `AccessControlDefaultAdminRules` (admin em 2 etapas) nos 5 módulos centrais;
///         - `ProtocolTimelock` como titular exclusivo de `GOVERNANCE_ROLE` pós-bootstrap;
///         - Papéis operacionais segregados (`COMPLIANCE_ROLE` #10, `ISSUER_ROLE` #11,
///           `GOVERNANCE` proposer/executor/pauser #12, `ATTESTER_ROLE` #13, `feeCollector` #14);
///         - `ReserveAttestation` acoplado com privilégio mínimo (`PAUSER_ROLE` apenas) + mitigação AUD8-01.
contract DeployProtocol is ProtocolScriptBase {
    uint16 internal constant MAX_CONCENTRATION_BPS = 2_000; // 20,00%
    uint16 internal constant SELLER_FEE_BPS = 50; // 0,50%
    uint16 internal constant BUYER_FEE_BPS = 50; // 0,50%
    uint16 internal constant PRIMARY_FEE_BPS = 50; // 0,50%

    function run() external returns (DeploymentAddresses memory d) {
        uint256 deployerPk = _resolveDeployerPrivateKey();
        d.deployer = vm.addr(deployerPk);
        d.feeCollector = _resolveFeeCollector(d.deployer);
        d.roles = _resolveOperationalRoles(d.deployer);

        uint256 timelockMinDelay = _resolveTimelockMinDelay();
        uint48 adminDelay = _resolveAdminTransferDelay();
        uint16[] memory allowedJurisdictions = _defaultJurisdictions();

        vm.startBroadcast(deployerPk);

        _deployAllContracts(d, allowedJurisdictions, timelockMinDelay, adminDelay);
        _configureBootstrapAndHandover(d);

        vm.stopBroadcast();

        _assertRoleSegregation(d);
        _writeDeploymentJson(d, allowedJurisdictions, timelockMinDelay, adminDelay);
        _logSummary(d, timelockMinDelay, adminDelay);
    }

    function _defaultJurisdictions() private pure returns (uint16[] memory arr) {
        arr = new uint16[](5);
        arr[0] = TestWallets.JURISDICTION_BR; // 76
        arr[1] = TestWallets.JURISDICTION_PT; // 620
        arr[2] = TestWallets.JURISDICTION_DE; // 276
        arr[3] = TestWallets.JURISDICTION_US; // 840
        arr[4] = TestWallets.JURISDICTION_GB; // 826
    }

    function _deployAllContracts(
        DeploymentAddresses memory d,
        uint16[] memory allowedJurisdictions,
        uint256 timelockMinDelay,
        uint48 adminDelay
    ) private {
        address[] memory proposers = new address[](1);
        proposers[0] = d.roles.governance;
        address[] memory executors = new address[](1);
        executors[0] = d.roles.governance;

        // 1. ProtocolTimelock (autogovernado: admin == address(0))
        ProtocolTimelock timelock = new ProtocolTimelock(
            timelockMinDelay,
            proposers,
            executors,
            address(0)
        );
        d.protocolTimelock = address(timelock);
        d.roles.timelock = address(timelock);

        // 2. Contratos centrais com admin em 2 etapas e papéis operacionais segregados
        d.identityRegistry = address(
            new IdentityRegistry(adminDelay, d.deployer, d.roles.compliance, allowedJurisdictions)
        );

        d.complianceEngine = address(
            new ComplianceEngine(adminDelay, d.deployer, d.deployer, d.identityRegistry, MAX_CONCENTRATION_BPS)
        );

        d.eurt = address(
            new RegulatedToken(
                "Euro Tokenizado",
                "EURt",
                adminDelay,
                d.deployer,
                d.roles.issuer,
                d.deployer,
                d.roles.governance,
                d.complianceEngine
            )
        );

        d.usdt = address(
            new RegulatedToken(
                "Dolar Tokenizado",
                "USDt",
                adminDelay,
                d.deployer,
                d.roles.issuer,
                d.deployer,
                d.roles.governance,
                d.complianceEngine
            )
        );

        d.gbpt = address(
            new RegulatedToken(
                "Libra Tokenizada",
                "GBPt",
                adminDelay,
                d.deployer,
                d.roles.issuer,
                d.deployer,
                d.roles.governance,
                d.complianceEngine
            )
        );

        d.secondaryMarket = address(
            new SecondaryMarket(
                adminDelay,
                d.deployer,
                d.deployer,
                d.feeCollector,
                SELLER_FEE_BPS,
                BUYER_FEE_BPS,
                PRIMARY_FEE_BPS
            )
        );

        d.reserveAttestation = address(
            new ReserveAttestation(adminDelay, d.deployer, d.roles.attester, d.deployer)
        );
    }

    function _configureBootstrapAndHandover(DeploymentAddresses memory d) private {
        ComplianceEngine engine = ComplianceEngine(d.complianceEngine);
        SecondaryMarket market = SecondaryMarket(d.secondaryMarket);
        ReserveAttestation reserveAttestation = ReserveAttestation(d.reserveAttestation);
        RegulatedToken eurt = RegulatedToken(d.eurt);
        RegulatedToken usdt = RegulatedToken(d.usdt);
        RegulatedToken gbpt = RegulatedToken(d.gbpt);

        // 3. Bootstrap inicial de isenções, pares e Prova de Lastro
        engine.setSystemExempt(address(market), true, "SecondaryMarket escrow contract");
        engine.setSystemExempt(d.feeCollector, true, "Protocol fee collector");
        engine.setEscrowContract(address(market), true, "SecondaryMarket DvP escrow");

        market.setPairAllowed(address(eurt), address(usdt), true);
        market.setPairAllowed(address(gbpt), address(usdt), true);
        market.setPairAllowed(address(eurt), address(gbpt), true);

        _attachReserveAttestation(reserveAttestation, eurt);
        _attachReserveAttestation(reserveAttestation, usdt);
        _attachReserveAttestation(reserveAttestation, gbpt);

        // 4. Handover definitivo de GOVERNANCE_ROLE para o ProtocolTimelock + renúncia do deployer
        address tl = d.protocolTimelock;
        address dep = d.deployer;

        engine.grantRole(engine.GOVERNANCE_ROLE(), tl);
        engine.renounceRole(engine.GOVERNANCE_ROLE(), dep);

        eurt.grantRole(eurt.GOVERNANCE_ROLE(), tl);
        eurt.renounceRole(eurt.GOVERNANCE_ROLE(), dep);

        usdt.grantRole(usdt.GOVERNANCE_ROLE(), tl);
        usdt.renounceRole(usdt.GOVERNANCE_ROLE(), dep);

        gbpt.grantRole(gbpt.GOVERNANCE_ROLE(), tl);
        gbpt.renounceRole(gbpt.GOVERNANCE_ROLE(), dep);

        market.grantRole(market.GOVERNANCE_ROLE(), tl);
        market.renounceRole(market.GOVERNANCE_ROLE(), dep);

        reserveAttestation.grantRole(reserveAttestation.GOVERNANCE_ROLE(), tl);
        reserveAttestation.renounceRole(reserveAttestation.GOVERNANCE_ROLE(), dep);

        if (d.roles.admin != dep) {
            IdentityRegistry(d.identityRegistry).beginDefaultAdminTransfer(d.roles.admin);
            engine.beginDefaultAdminTransfer(d.roles.admin);
            eurt.beginDefaultAdminTransfer(d.roles.admin);
            usdt.beginDefaultAdminTransfer(d.roles.admin);
            gbpt.beginDefaultAdminTransfer(d.roles.admin);
            market.beginDefaultAdminTransfer(d.roles.admin);
            reserveAttestation.beginDefaultAdminTransfer(d.roles.admin);
        }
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
        // Privilégio mínimo: ReserveAttestation recebe EXCLUSIVAMENTE PAUSER_ROLE (jamais GOVERNANCE_ROLE)
        token.grantRole(token.PAUSER_ROLE(), address(reserveAttestation));
        token.setReserveAttestation(
            address(reserveAttestation),
            "Attach ReserveAttestation module with PAUSER_ROLE least privilege"
        );
    }

    function _assertRoleSegregation(DeploymentAddresses memory d) private view {
        IdentityRegistry reg = IdentityRegistry(d.identityRegistry);
        ComplianceEngine eng = ComplianceEngine(d.complianceEngine);
        RegulatedToken eurt = RegulatedToken(d.eurt);
        RegulatedToken usdt = RegulatedToken(d.usdt);
        RegulatedToken gbpt = RegulatedToken(d.gbpt);
        SecondaryMarket mkt = SecondaryMarket(d.secondaryMarket);
        ReserveAttestation att = ReserveAttestation(d.reserveAttestation);

        require(reg.hasRole(reg.COMPLIANCE_ROLE(), d.roles.compliance), "Deploy: missing COMPLIANCE_ROLE");
        require(!reg.hasRole(reg.COMPLIANCE_ROLE(), d.deployer) || d.roles.compliance == d.deployer, "Deploy: deployer holds COMPLIANCE_ROLE");

        require(eng.hasRole(eng.GOVERNANCE_ROLE(), d.protocolTimelock), "Deploy: timelock missing engine GOVERNANCE_ROLE");
        require(!eng.hasRole(eng.GOVERNANCE_ROLE(), d.deployer), "Deploy: deployer still holds engine GOVERNANCE_ROLE");

        require(eurt.hasRole(eurt.ISSUER_ROLE(), d.roles.issuer), "Deploy: issuer missing EURt ISSUER_ROLE");
        require(eurt.hasRole(eurt.GOVERNANCE_ROLE(), d.protocolTimelock), "Deploy: timelock missing EURt GOVERNANCE_ROLE");
        require(!eurt.hasRole(eurt.GOVERNANCE_ROLE(), d.deployer), "Deploy: deployer holds EURt GOVERNANCE_ROLE");
        require(eurt.hasRole(eurt.PAUSER_ROLE(), address(att)), "Deploy: ReserveAttestation missing EURt PAUSER_ROLE");
        require(!eurt.hasRole(eurt.GOVERNANCE_ROLE(), address(att)), "Deploy: ReserveAttestation must not hold GOVERNANCE_ROLE");

        require(usdt.hasRole(usdt.GOVERNANCE_ROLE(), d.protocolTimelock) && !usdt.hasRole(usdt.GOVERNANCE_ROLE(), d.deployer), "Deploy: USDt handover failed");
        require(gbpt.hasRole(gbpt.GOVERNANCE_ROLE(), d.protocolTimelock) && !gbpt.hasRole(gbpt.GOVERNANCE_ROLE(), d.deployer), "Deploy: GBPt handover failed");
        require(mkt.hasRole(mkt.GOVERNANCE_ROLE(), d.protocolTimelock) && !mkt.hasRole(mkt.GOVERNANCE_ROLE(), d.deployer), "Deploy: Market handover failed");
        require(att.hasRole(att.GOVERNANCE_ROLE(), d.protocolTimelock) && !att.hasRole(att.GOVERNANCE_ROLE(), d.deployer), "Deploy: ReserveAttestation handover failed");
        require(att.hasRole(att.ATTESTER_ROLE(), d.roles.attester), "Deploy: missing ATTESTER_ROLE");
    }

    function _writeDeploymentJson(
        DeploymentAddresses memory d,
        uint16[] memory allowedJurisdictions,
        uint256 timelockMinDelay,
        uint48 adminDelay
    ) private {
        string memory contractsKey = "contracts";
        vm.serializeAddress(contractsKey, "identityRegistry", d.identityRegistry);
        vm.serializeAddress(contractsKey, "complianceEngine", d.complianceEngine);
        vm.serializeAddress(contractsKey, "eurt", d.eurt);
        vm.serializeAddress(contractsKey, "usdt", d.usdt);
        vm.serializeAddress(contractsKey, "gbpt", d.gbpt);
        vm.serializeAddress(contractsKey, "secondaryMarket", d.secondaryMarket);
        vm.serializeAddress(contractsKey, "reserveAttestation", d.reserveAttestation);
        string memory contractsJson = vm.serializeAddress(
            contractsKey,
            "protocolTimelock",
            d.protocolTimelock
        );

        string memory rolesKey = "roles";
        vm.serializeAddress(rolesKey, "admin", d.roles.admin);
        vm.serializeAddress(rolesKey, "compliance", d.roles.compliance);
        vm.serializeAddress(rolesKey, "issuer", d.roles.issuer);
        vm.serializeAddress(rolesKey, "governance", d.roles.governance);
        vm.serializeAddress(rolesKey, "attester", d.roles.attester);
        string memory rolesJson = vm.serializeAddress(rolesKey, "timelock", d.roles.timelock);

        uint256[] memory jurisdictionsUint = new uint256[](allowedJurisdictions.length);
        for (uint256 i = 0; i < allowedJurisdictions.length; ++i) {
            jurisdictionsUint[i] = allowedJurisdictions[i];
        }

        string memory configKey = "config";
        vm.serializeUint(configKey, "maxConcentrationBps", MAX_CONCENTRATION_BPS);
        vm.serializeUint(configKey, "sellerFeeBps", SELLER_FEE_BPS);
        vm.serializeUint(configKey, "buyerFeeBps", BUYER_FEE_BPS);
        vm.serializeUint(configKey, "primaryFeeBps", PRIMARY_FEE_BPS);
        vm.serializeUint(configKey, "timelockMinDelay", timelockMinDelay);
        vm.serializeUint(configKey, "adminTransferDelay", adminDelay);
        string memory configJson = vm.serializeUint(configKey, "allowedJurisdictions", jurisdictionsUint);

        string memory rootKey = "deployment";
        vm.serializeUint(rootKey, "chainId", block.chainid);
        vm.serializeString(rootKey, "networkName", _networkName());
        vm.serializeUint(rootKey, "deployedAt", block.timestamp);
        vm.serializeUint(rootKey, "deployedBlock", block.number);
        vm.serializeAddress(rootKey, "deployer", d.deployer);
        vm.serializeAddress(rootKey, "feeCollector", d.feeCollector);
        vm.serializeString(rootKey, "contracts", contractsJson);
        vm.serializeString(rootKey, "roles", rolesJson);
        string memory finalJson = vm.serializeString(rootKey, "config", configJson);

        vm.createDir("./deployments", true);
        string memory outPath = _deploymentFilePath();
        vm.writeJson(finalJson, outPath);
        console2.log("[DeployProtocol] JSON exportado em:", outPath);
    }

    function _logSummary(
        DeploymentAddresses memory d,
        uint256 timelockMinDelay,
        uint48 adminDelay
    ) private view {
        console2.log("=== DeployProtocol Concluido (Timelock + Papeis Segregados) ===");
        console2.log("Chain ID:         ", block.chainid);
        console2.log("Network:          ", _networkName());
        console2.log("Deployed Block:   ", block.number);
        console2.log("Timelock Delay(s):", timelockMinDelay);
        console2.log("Admin Delay(s):   ", adminDelay);
        console2.log("Deployer/Admin:   ", d.deployer);
        console2.log("Compliance (#10): ", d.roles.compliance);
        console2.log("Issuer (#11):     ", d.roles.issuer);
        console2.log("Governance (#12): ", d.roles.governance);
        console2.log("Attester (#13):   ", d.roles.attester);
        console2.log("FeeCollector(#14):", d.feeCollector);
        console2.log("ProtocolTimelock: ", d.protocolTimelock);
        console2.log("IdentityRegistry: ", d.identityRegistry);
        console2.log("ComplianceEngine: ", d.complianceEngine);
        console2.log("EURt:             ", d.eurt);
        console2.log("USDt:             ", d.usdt);
        console2.log("GBPt:             ", d.gbpt);
        console2.log("SecondaryMarket:  ", d.secondaryMarket);
        console2.log("ReserveAttest.:   ", d.reserveAttestation);
    }
}
