// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IIdentityRegistry} from "../src/interfaces/IIdentityRegistry.sol";

/// @title TestWallets
/// @notice Mapeamento determinístico das 10 contas padrão do Anvil (endereços públicos exclusivamente)
///         para ADMIN/DEPLOYER e as carteiras sintéticas W1..W9 especificadas em `docs/01-regras-e-compliance.md`.
/// @dev Nenhuma chave privada é armazenada ou versionada neste arquivo.
///      Para ambiente local (Anvil, chainId 31337), estes endereços correspondem aos índices 0..9
///      da derivação padrão `m/44'/60'/0'/0/i`. Em testnets públicas (Base Sepolia / Ethereum Sepolia),
///      scripts de deploy/seed podem sobrescrever os destinatários via variáveis de ambiente.
library TestWallets {
    // -------------------------------------------------------------------------
    // Endereços Públicos Determinísticos (Anvil #0 .. #9 — Sem Chaves Privadas)
    // -------------------------------------------------------------------------

    /// @notice Anvil #0 — Deployer / Admin inicial (recebe papéis iniciais em ambiente local).
    address internal constant ADMIN = 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266;
    address internal constant DEPLOYER = ADMIN;

    /// @notice Anvil #1 — W1: Aprovada (Vendedora), Brasil (76), liberada, 500 EURt / 1.000 USDt.
    address internal constant W1 = 0x70997970C51812dc3A010C7d01b50e0d17dc79C8;

    /// @notice Anvil #2 — W2: Aprovada (Compradora), Portugal (620), sem carência, 100 EURt / 2.000 USDt.
    address internal constant W2 = 0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC;

    /// @notice Anvil #3 — W3: Não Cadastrada (`NONE`), sem saldo inicial.
    address internal constant W3 = 0x90F79bf6EB2c4f870365E785982E1f101E93b906;

    /// @notice Anvil #4 — W4: Revogada (`REVOKED`), Brasil (76), 100 EURt / 500 USDt.
    address internal constant W4 = 0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65;

    /// @notice Anvil #5 — W5: Cadastro Expirado (`APPROVED` com `kycExpiresAt = T0 - 3d`), Alemanha (276).
    address internal constant W5 = 0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc;

    /// @notice Anvil #6 — W6: Em Carência (`lockupUntil = T0 + 12d 4h`), Brasil (76), 200 EURt / 500 USDt.
    address internal constant W6 = 0x976EA74026E726554dB657fA54763abd0C3a0aa9;

    /// @notice Anvil #7 — W7: Jurisdição Restrita (`999`), `APPROVED`, 100 EURt / 500 USDt.
    address internal constant W7 = 0x14dC79964da2C08b23698B3D3cc7Ca32193d9955;

    /// @notice Anvil #8 — W8: Próxima ao Teto de Concentração (1.680 EURt em supply de 10.000 EURt / 1.000 USDt), Brasil (76).
    address internal constant W8 = 0x23618e81E3f5cdF7f54C3d65f7FBc0aBf5B21E8f;

    /// @notice Anvil #9 — W9: Multi-falha (KYC expirado -5d + Carência +10d + Jurisdição 999), 50 EURt / 0 USDt.
    address internal constant W9 = 0xa0Ee7A142d267C1f36714E4a8F75612F20a79720;

    // -------------------------------------------------------------------------
    // Constantes de Jurisdição (ISO 3166-1 Numérico) e Escala de Tokens (6 dec)
    // -------------------------------------------------------------------------

    uint16 internal constant JURISDICTION_NONE = 0;
    uint16 internal constant JURISDICTION_BR = 76;
    uint16 internal constant JURISDICTION_PT = 620;
    uint16 internal constant JURISDICTION_DE = 276;
    uint16 internal constant JURISDICTION_US = 840;
    uint16 internal constant JURISDICTION_GB = 826;
    uint16 internal constant JURISDICTION_RESTRICTED = 999;

    uint256 internal constant TOKEN_SCALE = 1_000_000;

    // Saldos iniciais sugeridos em docs/01-regras-e-compliance.md (unidades atômicas, 6 casas)
    uint256 internal constant W1_INIT_EURT = 500 * TOKEN_SCALE;
    uint256 internal constant W1_INIT_USDT = 1_000 * TOKEN_SCALE;

    uint256 internal constant W2_INIT_EURT = 100 * TOKEN_SCALE;
    uint256 internal constant W2_INIT_USDT = 2_000 * TOKEN_SCALE;

    uint256 internal constant W4_INIT_EURT = 100 * TOKEN_SCALE;
    uint256 internal constant W4_INIT_USDT = 500 * TOKEN_SCALE;

    uint256 internal constant W5_INIT_EURT = 100 * TOKEN_SCALE;
    uint256 internal constant W5_INIT_USDT = 500 * TOKEN_SCALE;

    uint256 internal constant W6_INIT_EURT = 200 * TOKEN_SCALE;
    uint256 internal constant W6_INIT_USDT = 500 * TOKEN_SCALE;

    uint256 internal constant W7_INIT_EURT = 100 * TOKEN_SCALE;
    uint256 internal constant W7_INIT_USDT = 500 * TOKEN_SCALE;

    uint256 internal constant W8_INIT_EURT = 1_680 * TOKEN_SCALE;
    uint256 internal constant W8_INIT_USDT = 1_000 * TOKEN_SCALE;

    uint256 internal constant W9_INIT_EURT = 50 * TOKEN_SCALE;
    uint256 internal constant W9_INIT_USDT = 0;

    /// @notice Metadados determinísticos para provisionamento de cada carteira sintética em relação a `t0`.
    struct SyntheticProfile {
        string label;
        address wallet;
        IIdentityRegistry.IdentityStatus targetStatus;
        uint16 jurisdiction;
        int64 lockupOffsetSeconds; // Relativo a t0 (0 = sem carência)
        int64 kycOffsetSeconds;    // Relativo a t0 (0 = não cadastrada)
        uint256 initialEurt;
        uint256 initialUsdt;
    }

    /// @notice Retorna os 10 endereços determinísticos (ADMIN + W1..W9).
    function allAddresses() internal pure returns (address[10] memory addrs) {
        addrs[0] = ADMIN;
        addrs[1] = W1;
        addrs[2] = W2;
        addrs[3] = W3;
        addrs[4] = W4;
        addrs[5] = W5;
        addrs[6] = W6;
        addrs[7] = W7;
        addrs[8] = W8;
        addrs[9] = W9;
    }

    /// @notice Retorna o perfil completo das 9 carteiras sintéticas (W1..W9) conforme `docs/01-regras-e-compliance.md`.
    function syntheticProfiles() internal pure returns (SyntheticProfile[9] memory profiles) {
        profiles[0] = SyntheticProfile({
            label: "W1 - Aprovada (Vendedora)",
            wallet: W1,
            targetStatus: IIdentityRegistry.IdentityStatus.APPROVED,
            jurisdiction: JURISDICTION_BR,
            lockupOffsetSeconds: -1 days,
            kycOffsetSeconds: 365 days,
            initialEurt: W1_INIT_EURT,
            initialUsdt: W1_INIT_USDT
        });
        profiles[1] = SyntheticProfile({
            label: "W2 - Aprovada (Compradora)",
            wallet: W2,
            targetStatus: IIdentityRegistry.IdentityStatus.APPROVED,
            jurisdiction: JURISDICTION_PT,
            lockupOffsetSeconds: 0,
            kycOffsetSeconds: 365 days,
            initialEurt: W2_INIT_EURT,
            initialUsdt: W2_INIT_USDT
        });
        profiles[2] = SyntheticProfile({
            label: "W3 - Nao Cadastrada",
            wallet: W3,
            targetStatus: IIdentityRegistry.IdentityStatus.NONE,
            jurisdiction: JURISDICTION_NONE,
            lockupOffsetSeconds: 0,
            kycOffsetSeconds: 0,
            initialEurt: 0,
            initialUsdt: 0
        });
        profiles[3] = SyntheticProfile({
            label: "W4 - Revogada",
            wallet: W4,
            targetStatus: IIdentityRegistry.IdentityStatus.REVOKED,
            jurisdiction: JURISDICTION_BR,
            lockupOffsetSeconds: 0,
            kycOffsetSeconds: 180 days,
            initialEurt: W4_INIT_EURT,
            initialUsdt: W4_INIT_USDT
        });
        profiles[4] = SyntheticProfile({
            label: "W5 - Cadastro Expirado",
            wallet: W5,
            targetStatus: IIdentityRegistry.IdentityStatus.APPROVED,
            jurisdiction: JURISDICTION_DE,
            lockupOffsetSeconds: 0,
            kycOffsetSeconds: -3 days,
            initialEurt: W5_INIT_EURT,
            initialUsdt: W5_INIT_USDT
        });
        profiles[5] = SyntheticProfile({
            label: "W6 - Em Carencia",
            wallet: W6,
            targetStatus: IIdentityRegistry.IdentityStatus.APPROVED,
            jurisdiction: JURISDICTION_BR,
            lockupOffsetSeconds: 12 days + 4 hours,
            kycOffsetSeconds: 365 days,
            initialEurt: W6_INIT_EURT,
            initialUsdt: W6_INIT_USDT
        });
        profiles[6] = SyntheticProfile({
            label: "W7 - Jurisdicao Restrita",
            wallet: W7,
            targetStatus: IIdentityRegistry.IdentityStatus.APPROVED,
            jurisdiction: JURISDICTION_RESTRICTED,
            lockupOffsetSeconds: 0,
            kycOffsetSeconds: 365 days,
            initialEurt: W7_INIT_EURT,
            initialUsdt: W7_INIT_USDT
        });
        profiles[7] = SyntheticProfile({
            label: "W8 - Proxima ao Teto de Concentracao",
            wallet: W8,
            targetStatus: IIdentityRegistry.IdentityStatus.APPROVED,
            jurisdiction: JURISDICTION_BR,
            lockupOffsetSeconds: 0,
            kycOffsetSeconds: 365 days,
            initialEurt: W8_INIT_EURT,
            initialUsdt: W8_INIT_USDT
        });
        profiles[8] = SyntheticProfile({
            label: "W9 - Multi-falha (Expirada + Carencia + 999)",
            wallet: W9,
            targetStatus: IIdentityRegistry.IdentityStatus.APPROVED,
            jurisdiction: JURISDICTION_RESTRICTED,
            lockupOffsetSeconds: 10 days,
            kycOffsetSeconds: -5 days,
            initialEurt: W9_INIT_EURT,
            initialUsdt: W9_INIT_USDT
        });
    }
}
