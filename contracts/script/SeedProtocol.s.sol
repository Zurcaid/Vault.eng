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
/// @notice Provisiona o cenário oficial das 9 carteiras sintéticas (`W1..W9`) de `docs/01-regras-e-compliance.md`
///         respeitando 100% das regras de compliance on-chain, sem qualquer backdoor no `IdentityRegistry`.
/// @dev Executa em 4 etapas ordenadas:
///      - Etapa A: Cadastro temporariamente elegível (incluindo `deployer` como tesouraria e `W5`/`W9` com expiração natural +60s).
///      - Etapa B: Emissão inicial (`mint`) com `enforceConcentrationOnMint == false`, fechando exatamente 10.000 unidades de cada ativo.
///      - Etapa C: Aplicação dos estados restritos finais (`W4` revogada, `W6` em carência 12d4h, `W7` jurisdição 999, `W9` multi-falha).
///      - Etapa D: Abastecimento opcional de ETH de gás em testnet para `W1`, `W2`, `W5` e `W6` via `FUND_DEMO_WALLETS_ETH`.
contract SeedProtocol is ProtocolScriptBase {
    uint256 internal constant SCALE = TestWallets.TOKEN_SCALE; // 1_000_000 (6 casas decimais)

    // Supply alvo exato: 10.000,000000 por ativo (garante fronteira exata de 20% = 2.000 EURt para W8)
    uint256 internal constant TARGET_SUPPLY = 10_000 * SCALE;

    // Alocações EURt (soma = 10.000 EURt)
    uint256 internal constant W1_EURT = 500 * SCALE;
    uint256 internal constant W2_EURT = 100 * SCALE;
    uint256 internal constant W4_EURT = 100 * SCALE;
    uint256 internal constant W5_EURT = 100 * SCALE;
    uint256 internal constant W6_EURT = 200 * SCALE;
    uint256 internal constant W7_EURT = 100 * SCALE;
    uint256 internal constant W8_EURT = 1_680 * SCALE;
    uint256 internal constant W9_EURT = 50 * SCALE;
    uint256 internal constant TREASURY_EURT = 7_170 * SCALE;

    // Alocações USDt (soma = 10.000 USDt)
    uint256 internal constant W1_USDT = 1_000 * SCALE;
    uint256 internal constant W2_USDT = 2_000 * SCALE;
    uint256 internal constant W4_USDT = 500 * SCALE;
    uint256 internal constant W5_USDT = 500 * SCALE;
    uint256 internal constant W6_USDT = 500 * SCALE;
    uint256 internal constant W7_USDT = 500 * SCALE;
    uint256 internal constant W8_USDT = 1_000 * SCALE;
    uint256 internal constant TREASURY_USDT = 4_000 * SCALE;

    // Alocações GBPt (soma = 10.000 GBPt)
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

    function run() external {
        DeploymentAddresses memory d = _loadDeployment();
        uint256 deployerPk = _resolveDeployerPrivateKey();
        address deployer = vm.addr(deployerPk);
        require(deployer == d.deployer, "SeedProtocol: signer does not match deployment deployer");

        DemoWallets memory w = _resolveDemoWallets();

        IdentityRegistry registry = IdentityRegistry(d.identityRegistry);
        RegulatedToken eurt = RegulatedToken(d.eurt);
        RegulatedToken usdt = RegulatedToken(d.usdt);
        RegulatedToken gbpt = RegulatedToken(d.gbpt);
        ReserveAttestation reserveAttestation = ReserveAttestation(d.reserveAttestation);

        require(
            !ComplianceEngine(d.complianceEngine).enforceConcentrationOnMint(),
            "SeedProtocol: enforceConcentrationOnMint must be false"
        );
        require(
            eurt.totalSupply() == 0 && usdt.totalSupply() == 0 && gbpt.totalSupply() == 0,
            "SeedProtocol: protocol tokens already minted"
        );

        // Usa max(block.timestamp, relógio real via vm.unixTime()/1000) para impedir
        // expiração prematura quando o último bloco do nó está defasado (Anvil ocioso ou RPC atrasado)
        uint64 wallClockTs = uint64(vm.unixTime() / 1000);
        uint64 blockTs = uint64(block.timestamp);
        uint64 baseTs = wallClockTs > blockTs ? wallClockTs : blockTs;
        uint64 shortTtl = _resolveShortKycTtlSeconds();
        SeedTimestamps memory ts = SeedTimestamps({
            oneYearExpiry: baseTs + 365 days,
            reserveValidUntil: baseTs + 30 days,
            shortTtl: shortTtl,
            shortExpiry: baseTs + shortTtl,
            w6Lockup: baseTs + 12 days + 4 hours,
            w9Lockup: baseTs + 10 days
        });

        uint256 fundWei = _resolveFundDemoWalletsWei();

        vm.startBroadcast(deployerPk);

        // ---------------------------------------------------------------------
        // Etapa A — Cadastro temporariamente elegível para emissão inicial
        //           (W3 permanece deliberadamente NONE; W5 e W9 iniciam com
        //            oneYearExpiry para tornar toda a Etapa B 100% imune a
        //            latência de RPC/bloco — AUD6-01)
        // ---------------------------------------------------------------------
        registry.setIdentity(deployer, TestWallets.JURISDICTION_BR, 0, ts.oneYearExpiry);
        registry.setIdentity(w.w1, TestWallets.JURISDICTION_BR, 0, ts.oneYearExpiry);
        registry.setIdentity(w.w2, TestWallets.JURISDICTION_PT, 0, ts.oneYearExpiry);
        registry.setIdentity(w.w4, TestWallets.JURISDICTION_BR, 0, ts.oneYearExpiry);
        registry.setIdentity(w.w5, TestWallets.JURISDICTION_DE, 0, ts.oneYearExpiry);
        registry.setIdentity(w.w6, TestWallets.JURISDICTION_BR, 0, ts.oneYearExpiry);
        // W7 e W9 iniciam temporariamente com BR (76) para permitir mint; recebem 999 na Etapa C
        registry.setIdentity(w.w7, TestWallets.JURISDICTION_BR, 0, ts.oneYearExpiry);
        registry.setIdentity(w.w8, TestWallets.JURISDICTION_BR, 0, ts.oneYearExpiry);
        registry.setIdentity(w.w9, TestWallets.JURISDICTION_BR, 0, ts.oneYearExpiry);

        // ---------------------------------------------------------------------
        // Etapa A.5 — Atestação Inicial de Lastro 1:1 (Fase 8 — ANTES da Etapa B)
        //             Comprova que toda a emissão inicial de 10.000 EURt/USDt/GBPt
        //             obedece estritamente à Regra 5 (cobertura exata de 100,00%).
        // ---------------------------------------------------------------------
        reserveAttestation.publishAttestation(
            address(eurt),
            TARGET_SUPPLY,
            ts.reserveValidUntil,
            keccak256("INITIAL_RESERVE_ATTESTATION_V1_EURT")
        );
        reserveAttestation.publishAttestation(
            address(usdt),
            TARGET_SUPPLY,
            ts.reserveValidUntil,
            keccak256("INITIAL_RESERVE_ATTESTATION_V1_USDT")
        );
        reserveAttestation.publishAttestation(
            address(gbpt),
            TARGET_SUPPLY,
            ts.reserveValidUntil,
            keccak256("INITIAL_RESERVE_ATTESTATION_V1_GBPT")
        );

        // ---------------------------------------------------------------------
        // Etapa B — Emissão inicial (`mint`) com enforceConcentrationOnMint == false
        // ---------------------------------------------------------------------
        // EURt (Total exato: 10.000,000000 EURt)
        eurt.mint(w.w1, W1_EURT);
        eurt.mint(w.w2, W2_EURT);
        eurt.mint(w.w4, W4_EURT);
        eurt.mint(w.w5, W5_EURT);
        eurt.mint(w.w6, W6_EURT);
        eurt.mint(w.w7, W7_EURT);
        eurt.mint(w.w8, W8_EURT);
        eurt.mint(w.w9, W9_EURT);
        eurt.mint(deployer, TREASURY_EURT);

        // USDt (Total exato: 10.000,000000 USDt)
        usdt.mint(w.w1, W1_USDT);
        usdt.mint(w.w2, W2_USDT);
        usdt.mint(w.w4, W4_USDT);
        usdt.mint(w.w5, W5_USDT);
        usdt.mint(w.w6, W6_USDT);
        usdt.mint(w.w7, W7_USDT);
        usdt.mint(w.w8, W8_USDT);
        usdt.mint(deployer, TREASURY_USDT);

        // GBPt (Total exato: 10.000,000000 GBPt)
        gbpt.mint(w.w1, W1_GBPT);
        gbpt.mint(w.w2, W2_GBPT);
        gbpt.mint(deployer, TREASURY_GBPT);

        // ---------------------------------------------------------------------
        // Etapa C — Aplicação dos estados restritos finais
        //           (W5 e W9 recebem expiração natural curta somente ao final)
        // ---------------------------------------------------------------------
        registry.revokeIdentity(w.w4, "DEMO_REVOKED_WALLET");
        registry.setLockup(w.w6, ts.w6Lockup);
        registry.setIdentity(w.w7, TestWallets.JURISDICTION_RESTRICTED, 0, ts.oneYearExpiry);
        registry.setIdentity(w.w5, TestWallets.JURISDICTION_DE, 0, ts.shortExpiry);
        registry.setIdentity(w.w9, TestWallets.JURISDICTION_RESTRICTED, ts.w9Lockup, ts.shortExpiry);

        // ---------------------------------------------------------------------
        // Etapa D — Abastecimento mínimo de gás (ETH) em testnet para W1, W2, W5 e W6
        // ---------------------------------------------------------------------
        if (fundWei > 0) {
            _topUpGasIfNeeded(w.w1, fundWei);
            _topUpGasIfNeeded(w.w2, fundWei);
            _topUpGasIfNeeded(w.w5, fundWei);
            _topUpGasIfNeeded(w.w6, fundWei);
        }

        vm.stopBroadcast();

        // Conferência pós-seed
        require(eurt.totalSupply() == TARGET_SUPPLY, "SeedProtocol: EURt totalSupply mismatch");
        require(usdt.totalSupply() == TARGET_SUPPLY, "SeedProtocol: USDt totalSupply mismatch");
        require(gbpt.totalSupply() == TARGET_SUPPLY, "SeedProtocol: GBPt totalSupply mismatch");
        require(eurt.balanceOf(w.w8) == W8_EURT, "SeedProtocol: W8 EURt balance mismatch");
        require(
            reserveAttestation.isReserveValid(address(eurt), TARGET_SUPPLY),
            "SeedProtocol: EURt 1:1 reserve invalid"
        );
        require(
            !reserveAttestation.isReserveValid(address(eurt), TARGET_SUPPLY + 1),
            "SeedProtocol: EURt reserve cap not tight at 100%"
        );
        require(
            reserveAttestation.isReserveValid(address(usdt), TARGET_SUPPLY),
            "SeedProtocol: USDt 1:1 reserve invalid"
        );
        require(
            reserveAttestation.isReserveValid(address(gbpt), TARGET_SUPPLY),
            "SeedProtocol: GBPt 1:1 reserve invalid"
        );

        _writeWalletsJson(d, w, ts);
        _logSummary(d, w, ts.shortTtl, fundWei);
    }

    function _topUpGasIfNeeded(address target, uint256 desiredWei) private {
        if (target.balance >= desiredWei) {
            return;
        }
        uint256 delta = desiredWei - target.balance;
        (bool ok, ) = payable(target).call{value: delta}("");
        require(ok, "SeedProtocol: ETH funding transfer failed");
    }

    function _writeWalletsJson(
        DeploymentAddresses memory d,
        DemoWallets memory w,
        SeedTimestamps memory ts
    ) private {
        // Apenas endereços públicos e timestamps operacionais — ZERO chaves privadas, ZERO PII!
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
        uint256 fundWei
    ) private view {
        console2.log("=== SeedProtocol Concluido ===");
        console2.log("Chain ID:         ", block.chainid);
        console2.log("Deployer/Treasury:", d.deployer);
        console2.log("FeeCollector:     ", d.feeCollector);
        console2.log("W1 (Aprovada):    ", w.w1);
        console2.log("W2 (Aprovada):    ", w.w2);
        console2.log("W3 (NONE):        ", w.w3);
        console2.log("W4 (REVOKED):     ", w.w4);
        console2.log("W5 (Exp TTL s):   ", w.w5, shortTtl);
        console2.log("W6 (Lockup 12d4h):", w.w6);
        console2.log("W7 (Jurisd 999):  ", w.w7);
        console2.log("W8 (1680 EURt):   ", w.w8);
        console2.log("W9 (Multi-falha): ", w.w9);
        console2.log("Gas Fund (wei):   ", fundWei);
    }
}
