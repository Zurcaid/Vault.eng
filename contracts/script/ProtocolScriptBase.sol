// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script} from "forge-std/Script.sol";
import {TestWallets} from "./TestWallets.sol";

/// @title ProtocolScriptBase
/// @notice Utilitários compartilhados pelos scripts da Fase 6 (`DeployProtocol`, `SeedProtocol`, `GenerateProofs`).
/// @dev Garante que nenhuma chave privada real seja versionada:
///      - Fallback para o mnemônico público padrão do Anvil é permitido **exclusivamente** quando `block.chainid == 31337`.
///      - Em redes públicas (`block.chainid != 31337`), exige explicitamente `DEPLOYER_PRIVATE_KEY` e `DEMO_MNEMONIC`.
abstract contract ProtocolScriptBase is Script {
    uint256 internal constant ANVIL_CHAIN_ID = 31337;
    uint256 internal constant BASE_SEPOLIA_CHAIN_ID = 84532;
    uint256 internal constant ETH_SEPOLIA_CHAIN_ID = 11155111;

    /// @dev Mnemônico padrão público do Anvil (utilizado EXCLUSIVAMENTE quando `block.chainid == 31337`).
    string internal constant ANVIL_DEFAULT_MNEMONIC =
        "test test test test test test test test test test test junk";

    /// @dev Índice HD reservado para a conta dedicada de tesouraria/coletor de taxas (distinta de ADMIN #0 e W1..W9 #1..#9).
    uint32 internal constant FEE_COLLECTOR_DERIVATION_INDEX = 10;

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
    /// @dev Aceita string hexadecimal com ou sem prefixo `0x`. Faz fallback para Anvil #0 somente em `chainId == 31337`.
    function _resolveDeployerPrivateKey() internal view returns (uint256 pk) {
        string memory raw = vm.envOr("DEPLOYER_PRIVATE_KEY", string(""));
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

    /// @notice Resolve o mnemônico de demonstração para derivar `W1..W9` (e conta coletora opcional).
    /// @dev Fallback para o mnemônico público do Anvil é restrito estritamente a `chainId == 31337`.
    function _resolveDemoMnemonic() internal view returns (string memory mnemonic) {
        mnemonic = vm.envOr("DEMO_MNEMONIC", string(""));
        if (bytes(mnemonic).length > 0) {
            return mnemonic;
        }

        require(
            block.chainid == ANVIL_CHAIN_ID,
            "ProtocolScriptBase: DEMO_MNEMONIC required on non-local chain"
        );
        return ANVIL_DEFAULT_MNEMONIC;
    }

    /// @notice Resolve o endereço do coletor de taxas (`feeCollector`).
    /// @dev Ordem de precedência:
    ///      1. `FEE_COLLECTOR_ADDRESS` (se configurado e diferente de zero);
    ///      2. Conta dedicada no índice HD #10 de `DEMO_MNEMONIC` (ou Anvil #10 em `chainId == 31337`),
    ///         mantendo saldo contábil isolado exclusivamente para receitas de spread;
    ///      3. Fallback seguro para o próprio `deployer` caso nenhuma das opções anteriores esteja definida.
    function _resolveFeeCollector(address deployer) internal view returns (address) {
        address envCollector = vm.envOr("FEE_COLLECTOR_ADDRESS", address(0));
        if (envCollector != address(0)) {
            return envCollector;
        }

        string memory demoMnemonic = vm.envOr("DEMO_MNEMONIC", string(""));
        if (bytes(demoMnemonic).length > 0) {
            return vm.addr(vm.deriveKey(demoMnemonic, FEE_COLLECTOR_DERIVATION_INDEX));
        }

        if (block.chainid == ANVIL_CHAIN_ID) {
            return vm.addr(vm.deriveKey(ANVIL_DEFAULT_MNEMONIC, FEE_COLLECTOR_DERIVATION_INDEX));
        }

        return deployer;
    }

    /// @notice Deriva os 9 endereços sintéticos `W1..W9` (índices HD 1..9).
    /// @dev Em `chainId == 31337` sem `DEMO_MNEMONIC` customizado, coincide 1:1 com `TestWallets.W1..W9`.
    function _resolveDemoWallets() internal view returns (DemoWallets memory w) {
        string memory envMnemonic = vm.envOr("DEMO_MNEMONIC", string(""));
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

    /// @notice Deriva a chave privada de uma carteira sintética (`index` em `1..9`).
    function _resolveDemoWalletKey(uint32 index) internal view returns (uint256) {
        require(index >= 1 && index <= 9, "ProtocolScriptBase: invalid demo wallet index");
        string memory mnemonic = _resolveDemoMnemonic();
        return vm.deriveKey(mnemonic, index);
    }

    /// @notice Nome canônico da rede conforme `block.chainid`.
    function _networkName() internal view returns (string memory) {
        if (block.chainid == BASE_SEPOLIA_CHAIN_ID) return "base-sepolia";
        if (block.chainid == ETH_SEPOLIA_CHAIN_ID) return "sepolia";
        if (block.chainid == ANVIL_CHAIN_ID) return "anvil";
        return string.concat("chain-", vm.toString(block.chainid));
    }

    /// @notice Caminho padrão do arquivo de deploy: `./deployments/<chainId>.json`.
    function _deploymentFilePath() internal view returns (string memory) {
        return string.concat("./deployments/", vm.toString(block.chainid), ".json");
    }

    /// @notice Caminho padrão do arquivo de carteiras sintéticas públicas: `./deployments/<chainId>.wallets.json`.
    function _walletsFilePath() internal view returns (string memory) {
        return string.concat("./deployments/", vm.toString(block.chainid), ".wallets.json");
    }

    /// @notice Caminho padrão do arquivo de provas on-chain: `./deployments/<chainId>.proofs.json`.
    function _proofsFilePath() internal view returns (string memory) {
        return string.concat("./deployments/", vm.toString(block.chainid), ".proofs.json");
    }

    /// @notice Carrega os endereços implantados a partir de `./deployments/<chainId>.json`.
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

        require(d.identityRegistry != address(0), "ProtocolScriptBase: zero identityRegistry");
        require(d.complianceEngine != address(0), "ProtocolScriptBase: zero complianceEngine");
        require(d.eurt != address(0) && d.usdt != address(0) && d.gbpt != address(0), "ProtocolScriptBase: zero token");
        require(d.secondaryMarket != address(0), "ProtocolScriptBase: zero secondaryMarket");
        require(d.reserveAttestation != address(0), "ProtocolScriptBase: zero reserveAttestation");
    }

    /// @notice Interpreta `FUND_DEMO_WALLETS_ETH` (em ETH decimal, ex.: `"0.001"`, `"0.001 eth"`, `"0.001 ether"` -> wei).
    /// @dev Retorna `0` no Anvil (`chainId == 31337`), pois as contas locais já iniciam com 10.000 ETH.
    function _resolveFundDemoWalletsWei() internal view returns (uint256) {
        if (block.chainid == ANVIL_CHAIN_ID) {
            return 0;
        }

        string memory raw = vm.envOr("FUND_DEMO_WALLETS_ETH", string(""));
        if (bytes(raw).length == 0) {
            return 0;
        }

        return _parseEthDecimalToWei(raw);
    }

    /// @notice Resolve o TTL curto (em segundos) para expiração natural de `W5` e `W9` sem backdoors.
    /// @dev Configurável via `DEMO_KYC_SHORT_TTL_SECONDS`. Padrão: 60s no Anvil (`31337`), 180s em testnets públicas.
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

    /// @dev Converte string hexadecimal (com ou sem `0x`) em `uint256`.
    function _parsePrivateKey(string memory raw) private pure returns (uint256) {
        bytes memory b = bytes(raw);
        if (b.length >= 2 && b[0] == "0" && (b[1] == "x" || b[1] == "X")) {
            return vm.parseUint(raw);
        }
        return vm.parseUint(string.concat("0x", raw));
    }

    /// @dev Converte string decimal em ETH (ex.: `"0.001"`, `"0.001 eth"`, `"0.001 ether"`, `"0"`) para wei (`1e18`).
    function _parseEthDecimalToWei(string memory raw) private pure returns (uint256) {
        bytes memory b = bytes(raw);
        uint256 start = 0;
        uint256 end = b.length;

        // Trim espaços iniciais
        while (start < end && b[start] == " ") {
            ++start;
        }
        // Trim espaços finais
        while (end > start && b[end - 1] == " ") {
            --end;
        }
        // Remove sufixo opcional "ether" (5 bytes) ou "eth" (3 bytes)
        if (end - start >= 5) {
            bool isEtherSuffix =
                (b[end - 5] == "e" || b[end - 5] == "E") &&
                (b[end - 4] == "t" || b[end - 4] == "T") &&
                (b[end - 3] == "h" || b[end - 3] == "H") &&
                (b[end - 2] == "e" || b[end - 2] == "E") &&
                (b[end - 1] == "r" || b[end - 1] == "R");
            if (isEtherSuffix) {
                end -= 5;
                while (end > start && b[end - 1] == " ") {
                    --end;
                }
            }
        } else if (end - start >= 3) {
            bool isShortEthSuffix =
                (b[end - 3] == "e" || b[end - 3] == "E") &&
                (b[end - 2] == "t" || b[end - 2] == "T") &&
                (b[end - 1] == "h" || b[end - 1] == "H");
            if (isShortEthSuffix) {
                end -= 3;
                while (end > start && b[end - 1] == " ") {
                    --end;
                }
            }
        }
        // Também trata casos como "0.001 eth" (comprimento total >= 5 terminando em "eth")
        if (end - start >= 3) {
            bool isTrailingEth =
                (b[end - 3] == "e" || b[end - 3] == "E") &&
                (b[end - 2] == "t" || b[end - 2] == "T") &&
                (b[end - 1] == "h" || b[end - 1] == "H");
            if (isTrailingEth) {
                end -= 3;
                while (end > start && b[end - 1] == " ") {
                    --end;
                }
            }
        }

        if (start == end) {
            return 0;
        }

        uint256 whole = 0;
        uint256 frac = 0;
        uint256 fracDigits = 0;
        bool seenDot = false;

        for (uint256 i = start; i < end; ++i) {
            bytes1 ch = b[i];
            if (ch == ".") {
                require(!seenDot, "ProtocolScriptBase: invalid FUND_DEMO_WALLETS_ETH format");
                seenDot = true;
                continue;
            }
            require(ch >= "0" && ch <= "9", "ProtocolScriptBase: invalid FUND_DEMO_WALLETS_ETH digit");
            uint256 digit = uint8(ch) - 48;
            if (!seenDot) {
                whole = whole * 10 + digit;
            } else {
                require(fracDigits < 18, "ProtocolScriptBase: FUND_DEMO_WALLETS_ETH exceeds 18 decimals");
                frac = frac * 10 + digit;
                ++fracDigits;
            }
        }

        uint256 weiValue = whole * 1e18;
        if (fracDigits > 0) {
            weiValue += frac * (10 ** (18 - fracDigits));
        }

        // Trava de segurança operacional para evitar envio acidental alto em testnet
        require(weiValue <= 0.1 ether, "ProtocolScriptBase: FUND_DEMO_WALLETS_ETH exceeds 0.1 ETH safety cap");
        return weiValue;
    }
}
