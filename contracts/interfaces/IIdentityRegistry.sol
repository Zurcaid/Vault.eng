// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IIdentityRegistry
/// @notice Registro on-chain estritamente técnico de elegibilidade de carteiras (Zero PII / LGPD).
/// @dev Armazena apenas endereços EVM e metadados operacionais (status, jurisdição ISO, carência e validade KYC).
///      A implementação técnica deste padrão não equivale a certificação ou autorização regulatória.
interface IIdentityRegistry {
    /// @notice Estado técnico de cadastro de uma carteira.
    /// @dev Uma carteira APPROVED com `block.timestamp >= kycExpiresAt` é tratada automaticamente como expirada.
    enum IdentityStatus {
        NONE,     // 0: Carteira nunca cadastrada
        APPROVED, // 1: Carteira aprovada (sujeita à verificação dinâmica de kycExpiresAt)
        REVOKED   // 2: Carteira explicitamente revogada por compliance
    }

    /// @notice Registro técnico por endereço EVM (nenhum dado pessoal sensível é armazenado).
    struct IdentityRecord {
        IdentityStatus status;
        uint16 jurisdiction; // Código numérico ISO 3166-1 (ex.: 76 BR, 620 PT, 276 DE, 999 restrita fictícia)
        uint64 lockupUntil;  // Timestamp Unix do término da carência (0 = sem carência)
        uint64 kycExpiresAt; // Timestamp Unix de expiração automática da credencial KYC
        uint64 updatedAt;    // Timestamp Unix da última atualização
    }

    // -------------------------------------------------------------------------
    // Custom Errors
    // -------------------------------------------------------------------------

    error InvalidWalletAddress();
    error InvalidJurisdiction(uint16 jurisdiction);
    error InvalidKycExpiration(uint64 kycExpiresAt, uint64 currentTimestamp);
    error EmptyReason();
    error IdentityNotRegistered(address wallet);

    // -------------------------------------------------------------------------
    // Events (Trilha de Auditoria sem PII)
    // -------------------------------------------------------------------------

    /// @notice Emitido quando uma identidade técnica é criada, atualizada ou renovada.
    event IdentityUpdated(
        address indexed wallet,
        IdentityStatus status,
        uint16 jurisdiction,
        uint64 lockupUntil,
        uint64 kycExpiresAt,
        address indexed updatedBy,
        uint64 timestamp
    );

    /// @notice Emitido quando uma carteira é explicitamente revogada.
    /// @dev `reason` deve conter apenas código/categoria técnica genérica (nunca dados pessoais).
    event IdentityRevoked(
        address indexed wallet,
        string reason,
        address indexed revokedBy,
        uint64 timestamp
    );

    /// @notice Emitido quando a permissão de uma jurisdição ISO é alterada.
    event JurisdictionUpdated(
        uint16 indexed jurisdiction,
        bool allowed,
        address indexed updatedBy,
        uint64 timestamp
    );

    // -------------------------------------------------------------------------
    // Write Functions (COMPLIANCE_ROLE)
    // -------------------------------------------------------------------------

    /// @notice Cadastra ou atualiza os metadados técnicos de uma carteira aprovada.
    /// @param wallet Endereço EVM da carteira.
    /// @param jurisdiction Código numérico ISO 3166-1 (deve ser != 0).
    /// @param lockupUntil Timestamp Unix do fim do período de carência (0 se não houver).
    /// @param kycExpiresAt Timestamp Unix de validade da credencial KYC (deve ser > block.timestamp).
    function setIdentity(
        address wallet,
        uint16 jurisdiction,
        uint64 lockupUntil,
        uint64 kycExpiresAt
    ) external;

    /// @notice Renova a validade do KYC de uma carteira já cadastrada, mantendo jurisdição e carência atuais.
    /// @param wallet Endereço EVM da carteira.
    /// @param newKycExpiresAt Novo timestamp Unix de validade (deve ser > block.timestamp).
    function renewKyc(address wallet, uint64 newKycExpiresAt) external;

    /// @notice Atualiza o timestamp de carência (`lockupUntil`) de uma carteira cadastrada.
    /// @param wallet Endereço EVM da carteira.
    /// @param newLockupUntil Novo timestamp Unix de término da carência.
    function setLockup(address wallet, uint64 newLockupUntil) external;

    /// @notice Revoga imediatamente a elegibilidade de uma carteira.
    /// @param wallet Endereço EVM da carteira.
    /// @param reason Motivo técnico não-pessoal para trilha de auditoria.
    function revokeIdentity(address wallet, string calldata reason) external;

    /// @notice Habilita ou desabilita um código numérico ISO 3166-1 na política de jurisdições.
    /// @param jurisdiction Código ISO (0 é permanentemente proibido).
    /// @param allowed `true` para permitir, `false` para restringir.
    function setJurisdictionAllowed(uint16 jurisdiction, bool allowed) external;

    // -------------------------------------------------------------------------
    // View Functions
    // -------------------------------------------------------------------------

    /// @notice Retorna o registro técnico completo de uma carteira.
    function getIdentity(address wallet) external view returns (IdentityRecord memory record);

    /// @notice Retorna `true` se e somente se `status == APPROVED` e `block.timestamp < kycExpiresAt`.
    function isEffectiveApproved(address wallet) external view returns (bool);

    /// @notice Retorna `true` se `status == APPROVED` e `block.timestamp >= kycExpiresAt`.
    function isKycExpired(address wallet) external view returns (bool);

    /// @notice Retorna `true` se a jurisdição (`!= 0`) estiver habilitada.
    function isJurisdictionAllowed(uint16 jurisdiction) external view returns (bool);
}
