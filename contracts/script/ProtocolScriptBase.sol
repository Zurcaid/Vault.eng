// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script} from "forge-std/Script.sol";
import {TestWallets} from "./TestWallets.sol";

/// @title ProtocolScriptBase
/// @notice Utilitários compartilhados pelos scripts (`DeployProtocol`, `SeedProtocol`, `GenerateProofs`).
/// @dev Garante que nenhuma chave privada real seja versionada e deriva contas operacionais segregadas
///      a partir de `DEMO_MNEMONIC` (com override opcional por env):
///      - #0  : `deployer` (`DEPLOYER_PRIVATE_KEY`) -> `DEFAULT_ADMIN_ROLE` (2 etapas) + tesouraria
///      - #1..9: `W1..W9` (carteiras sintéticas de demonstração)
///      - #10 : `COMPLIANCE_ROLE` (`COMPLIANCE_ADDRESS` override)
///      - #11 : `ISSUER_ROLE` (`ISSUER_ADDRESS` override)
///      - #12 : `GOVERNANCE` proposer/executor/canceller do `ProtocolTimelock` + `PAUSER_ROLE` (`GOVERNANCE_ADDRESS` override)
///      - #13 : `ATTESTER_ROLE` (`ATTESTER_ADDRESS` override)
///      - #14 : `feeCollector` (`FEE_COLLECTOR_ADDRESS` override)
abstract contract ProtocolScriptBase is Script {
    uint256 internal constant ANVIL_CHAIN_ID = 31337;
    uint256 internal constant BASE_SEPOLIA_CHAIN_ID = 84532;
    uint256 internal constant ETH_SEPOLIA_CHAIN_ID = 11155111;

    /// @dev Mnemônico padrão público do Anvil (utilizado EXCLUSIVAMENTE quando `block.chainid == 31337`).
    string internal constant ANVIL_DEFAULT_MNEMONIC =
        "test test test test test test test test test test test junk";

    /// @dev Índices HD determinísticos para papéis operacionais segregados e coletor de taxas.
    uint32 internal constant COMPLIANCE_DERIVATION_INDEX = 10;
    uint32 internal constant ISSUER_DERIVATION_INDEX = 11;
    uint32 internal constant GOVERNANCE_DERIVATION_INDEX = 12;
    uint32 internal constant ATTESTER_DERIVATION_INDEX = 13;
    uint32 internal constant FEE_COLLECTOR_DERIVATION_INDEX = 14;

    /// @dev Delay padrão do ProtocolTimelock em testnet (15s para demo ao vivo) e produção (48h = 172.800s).
    uint256 internal constant DEFAULT_TESTNET_TIMELOCK_DELAY = 15;
    uint48 internal constant DEFAULT_ADMIN_TRANSFER_DELAY = 48 hours;

    struct ProtocolRoles {
        address admin;
        address compliance;
        address issuer;
        address governance;
        address attester;
        address timelock;
    }

    struct DeploymentAddresses {
        address deployer;
        address feeCollector;
        address identityRegistry;
        address complianceEngine;
        address eurt;
        address usdt;
        address gbpt;
        address secondaryMarket;
        address reserveAttestation;
        address protocolTimelock;
        ProtocolRoles roles;
    }

    struct DemoWallets {
        address w1;
        address w2;
        address w3;
        address w4;
        address w5;
        address w6;
        address w7;
        address w8;
        address w9;
    }

    /// @notice Resolve a chave privada do deployer a partir de `DEPLOYER_PRIVATE_KEY`.
    /// @dev Aceita string hexadecimal com ou sem prefixo `0x` e remove aspas literais.
    ///      Faz fallback para Anvil #0 somente em `chainId == 31337`.
    function _resolveDeployerPrivateKey() internal view returns (uint256 pk) {
        string memory raw = _stripQuotes(vm.envOr("DEPLOYER_PRIVATE_KEY", string("")));
        if (bytes(raw).length > 0) {
            pk = _parsePrivateKey(raw);
            require(pk != 0, "ProtocolScriptBase: invalid DEPLOYER_PRIVATE_KEY");
            return pk;
        }

        require(
            block.chainid == ANVIL_CHAIN_ID,
            "ProtocolScriptBase: DEPLOYER_PRIVATE_KEY required on non-local chain"
        );
        return vm.deriveKey(ANVIL_DEFAULT_MNEMONIC, 0);
    }

    /// @notice Resolve o mnemônico de demonstração para derivar `W1..W9`, papéis `10..13` e `feeCollector` `#14`.
    /// @dev Fallback para o mnemônico público do Anvil é restrito estritamente a `chainId == 31337`.
    function _resolveDemoMnemonic() internal view returns (string memory mnemonic) {
        mnemonic = _stripQuotes(vm.envOr("DEMO_MNEMONIC", string("")));
        if (bytes(mnemonic).length > 0) {
            return mnemonic;
        }

        require(
            block.chainid == ANVIL_CHAIN_ID,
            "ProtocolScriptBase: DEMO_MNEMONIC required on non-local chain"
        );
        return ANVIL_DEFAULT_MNEMONIC;
    }

    /// @notice Deriva a chave privada de uma conta HD (`1..9` carteiras sintéticas, `10..13` papéis operacionais, `14` feeCollector).
    function _resolveDerivedKey(uint32 index) internal view returns (uint256) {
        require(index >= 1 && index <= 14, "ProtocolScriptBase: invalid derivation index");
        string memory mnemonic = _resolveDemoMnemonic();
        return vm.deriveKey(mnemonic, index);
    }

    /// @notice Deriva a chave privada de uma carteira sintética (`index` em `1..9`).
    function _resolveDemoWalletKey(uint32 index) internal view returns (uint256) {
        require(index >= 1 && index <= 9, "ProtocolScriptBase: invalid demo wallet index");
        return _resolveDerivedKey(index);
    }

    /// @notice Resolve os endereços segregados dos papéis operacionais (com override opcional por env).
    function _resolveOperationalRoles(address deployer) internal view returns (ProtocolRoles memory r) {
        string memory mnemonic = _resolveDemoMnemonic();

        address envAdmin = vm.envOr("ADMIN_ADDRESS", address(0));
        address envCompliance = vm.envOr("COMPLIANCE_ADDRESS", address(0));
        address envIssuer = vm.envOr("ISSUER_ADDRESS", address(0));
        address envGovernance = vm.envOr("GOVERNANCE_ADDRESS", address(0));
        address envAttester = vm.envOr("ATTESTER_ADDRESS", address(0));

        r.admin = envAdmin != address(0) ? envAdmin : deployer;
        r.compliance = envCompliance != address(0)
            ? envCompliance
            : vm.addr(vm.deriveKey(mnemonic, COMPLIANCE_DERIVATION_INDEX));
        r.issuer = envIssuer != address(0)
            ? envIssuer
            : vm.addr(vm.deriveKey(mnemonic, ISSUER_DERIVATION_INDEX));
        r.governance = envGovernance != address(0)
            ? envGovernance
            : vm.addr(vm.deriveKey(mnemonic, GOVERNANCE_DERIVATION_INDEX));
        r.attester = envAttester != address(0)
            ? envAttester
            : vm.addr(vm.deriveKey(mnemonic, ATTESTER_DERIVATION_INDEX));
        r.timelock = address(0); // preenchido após o deploy do ProtocolTimelock
    }

    /// @notice Resolve o delay mínimo do `ProtocolTimelock` em segundos (`TIMELOCK_MIN_DELAY`).
    function _resolveTimelockMinDelay() internal view returns (uint256) {
        string memory raw = _stripQuotes(vm.envOr("TIMELOCK_MIN_DELAY", string("")));
        if (bytes(raw).length > 0) {
            return vm.parseUint(raw);
        }
        return DEFAULT_TESTNET_TIMELOCK_DELAY;
    }

    /// @notice Resolve o delay de transferência em 2 etapas de `DEFAULT_ADMIN_ROLE` (`ADMIN_TRANSFER_DELAY`).
    function _resolveAdminTransferDelay() internal view returns (uint48) {
        string memory raw = _stripQuotes(vm.envOr("ADMIN_TRANSFER_DELAY", string("")));
        if (bytes(raw).length > 0) {
            uint256 val = vm.parseUint(raw);
            require(val <= type(uint48).max, "ProtocolScriptBase: ADMIN_TRANSFER_DELAY overflow");
            return uint48(val);
        }
        return DEFAULT_ADMIN_TRANSFER_DELAY;
    }

    /// @notice Resolve o endereço do coletor de taxas (`feeCollector` no índice HD #14).
    function _resolveFeeCollector(address deployer) internal view returns (address) {
        address envCollector = vm.envOr("FEE_COLLECTOR_ADDRESS", address(0));
        if (envCollector != address(0)) {
            return envCollector;
        }

        string memory demoMnemonic = _stripQuotes(vm.envOr("DEMO_MNEMONIC", string("")));
        if (bytes(demoMnemonic).length > 0) {
            return vm.addr(vm.deriveKey(demoMnemonic, FEE_COLLECTOR_DERIVATION_INDEX));
        }

        if (block.chainid == ANVIL_CHAIN_ID) {
            return vm.addr(vm.deriveKey(ANVIL_DEFAULT_MNEMONIC, FEE_COLLECTOR_DERIVATION_INDEX));
        }

        return deployer;
    }

    /// @notice Deriva os 9 endereços sintéticos `W1..W9` (índices HD 1..9).
    function _resolveDemoWallets() internal view returns (DemoWallets memory w) {
        string memory envMnemonic = _stripQuotes(vm.envOr("DEMO_MNEMONIC", string("")));
        if (block.chainid == ANVIL_CHAIN_ID && bytes(envMnemonic).length == 0) {
            return DemoWallets({
                w1: TestWallets.W1,
                w2: TestWallets.W2,
                w3: TestWallets.W3,
                w4: TestWallets.W4,
                w5: TestWallets.W5,
                w6: TestWallets.W6,
                w7: TestWallets.W7,
                w8: TestWallets.W8,
                w9: TestWallets.W9
            });
        }

        string memory mnemonic = _resolveDemoMnemonic();
        w = DemoWallets({
            w1: vm.addr(vm.deriveKey(mnemonic, 1)),
            w2: vm.addr(vm.deriveKey(mnemonic, 2)),
            w3: vm.addr(vm.deriveKey(mnemonic, 3)),
            w4: vm.addr(vm.deriveKey(mnemonic, 4)),
            w5: vm.addr(vm.deriveKey(mnemonic, 5)),
            w6: vm.addr(vm.deriveKey(mnemonic, 6)),
            w7: vm.addr(vm.deriveKey(mnemonic, 7)),
            w8: vm.addr(vm.deriveKey(mnemonic, 8)),
            w9: vm.addr(vm.deriveKey(mnemonic, 9))
        });
    }

    /// @notice Nome canônico da rede conforme `block.chainid`.
    function _networkName() internal view returns (string memory) {
        if (block.chainid == BASE_SEPOLIA_CHAIN_ID) return "base-sepolia";
        if (block.chainid == ETH_SEPOLIA_CHAIN_ID) return "sepolia";
        if (block.chainid == ANVIL_CHAIN_ID) return "anvil";
        return string.concat("chain-", vm.toString(block.chainid));
    }

    function _deploymentFilePath() internal view returns (string memory) {
        return string.concat("./deployments/", vm.toString(block.chainid), ".json");
    }

    function _walletsFilePath() internal view returns (string memory) {
        return string.concat("./deployments/", vm.toString(block.chainid), ".wallets.json");
    }

    function _proofsFilePath() internal view returns (string memory) {
        return string.concat("./deployments/", vm.toString(block.chainid), ".proofs.json");
    }

    /// @notice Carrega os endereços implantados e o mapa de papéis a partir de `./deployments/<chainId>.json`.
    function _loadDeployment() internal view returns (DeploymentAddresses memory d) {
        string memory path = _deploymentFilePath();
        require(vm.exists(path), string.concat("ProtocolScriptBase: deployment file not found: ", path));

        string memory json = vm.readFile(path);
        d.deployer = vm.parseJsonAddress(json, ".deployer");
        d.feeCollector = vm.parseJsonAddress(json, ".feeCollector");
        d.identityRegistry = vm.parseJsonAddress(json, ".contracts.identityRegistry");
        d.complianceEngine = vm.parseJsonAddress(json, ".contracts.complianceEngine");
        d.eurt = vm.parseJsonAddress(json, ".contracts.eurt");
        d.usdt = vm.parseJsonAddress(json, ".contracts.usdt");
        d.gbpt = vm.parseJsonAddress(json, ".contracts.gbpt");
        d.secondaryMarket = vm.parseJsonAddress(json, ".contracts.secondaryMarket");
        d.reserveAttestation = vm.parseJsonAddress(json, ".contracts.reserveAttestation");
        d.protocolTimelock = vm.parseJsonAddress(json, ".contracts.protocolTimelock");

        d.roles.admin = vm.parseJsonAddress(json, ".roles.admin");
        d.roles.compliance = vm.parseJsonAddress(json, ".roles.compliance");
        d.roles.issuer = vm.parseJsonAddress(json, ".roles.issuer");
        d.roles.governance = vm.parseJsonAddress(json, ".roles.governance");
        d.roles.attester = vm.parseJsonAddress(json, ".roles.attester");
        d.roles.timelock = vm.parseJsonAddress(json, ".roles.timelock");

        require(d.identityRegistry != address(0), "ProtocolScriptBase: zero identityRegistry");
        require(d.complianceEngine != address(0), "ProtocolScriptBase: zero complianceEngine");
        require(d.eurt != address(0) && d.usdt != address(0) && d.gbpt != address(0), "ProtocolScriptBase: zero token");
        require(d.secondaryMarket != address(0), "ProtocolScriptBase: zero secondaryMarket");
        require(d.reserveAttestation != address(0), "ProtocolScriptBase: zero reserveAttestation");
        require(d.protocolTimelock != address(0), "ProtocolScriptBase: zero protocolTimelock");
    }

    /// @notice Resolve o TTL curto (em segundos) para expiração natural de `W5` e `W9` sem backdoors.
    function _resolveShortKycTtlSeconds() internal view returns (uint64) {
        uint256 envTtl = vm.envOr("DEMO_KYC_SHORT_TTL_SECONDS", uint256(0));
        if (envTtl > 0) {
            require(
                envTtl >= 10 && envTtl <= 3600,
                "ProtocolScriptBase: DEMO_KYC_SHORT_TTL_SECONDS out of bounds (10..3600)"
            );
            return uint64(envTtl);
        }

        return block.chainid == ANVIL_CHAIN_ID ? 60 : 180;
    }

    /// @dev Remove aspas simples ou duplas externas e espaços laterais.
    function _stripQuotes(string memory raw) internal pure returns (string memory) {
        bytes memory b = bytes(raw);
        uint256 start = 0;
        uint256 end = b.length;

        while (start < end && (b[start] == " " || b[start] == "\t" || b[start] == "\r" || b[start] == "\n")) {
            ++start;
        }
        while (end > start && (b[end - 1] == " " || b[end - 1] == "\t" || b[end - 1] == "\r" || b[end - 1] == "\n")) {
            --end;
        }
        if (
            end - start >= 2 &&
            ((b[start] == '"' && b[end - 1] == '"') || (b[start] == "'" && b[end - 1] == "'"))
        ) {
            ++start;
            --end;
        }

        bytes memory out = new bytes(end - start);
        for (uint256 i = 0; i < end - start; ++i) {
            out[i] = b[start + i];
        }
        return string(out);
    }

    /// @dev Converte string hexadecimal (com ou sem `0x`) em `uint256`.
    function _parsePrivateKey(string memory raw) private pure returns (uint256) {
        bytes memory b = bytes(raw);
        if (b.length >= 2 && b[0] == "0" && (b[1] == "x" || b[1] == "X")) {
            return vm.parseUint(raw);
        }
        return vm.parseUint(string.concat("0x", raw));
    }
}
