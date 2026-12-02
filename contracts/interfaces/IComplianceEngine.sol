// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IIdentityRegistry} from "./IIdentityRegistry.sol";

/// @title IComplianceEngine
/// @notice Motor determinístico de conformidade on-chain com execução estrita (`validateTransfer`),
///         pré-voo acionável multi-falha (`simulateTransfer`) e trilha auditável de bloqueios (`auditTransferAttempt`).
/// @dev Códigos canônicos (alinhados 1:1 com docs/02-matriz-decisoes.md e shared/errorCatalog.ts):
///      0  = OK                            (mask 0x0000)
///      1  = TOKEN_PAUSED                  (bit 0  / 0x0001)
///      2  = ZERO_AMOUNT                   (bit 1  / 0x0002)
///      3  = SENDER_NOT_REGISTERED         (bit 2  / 0x0004)
///      4  = SENDER_REVOKED                (bit 3  / 0x0008)
///      5  = SENDER_KYC_EXPIRED            (bit 4  / 0x0010)
///      6  = RECIPIENT_NOT_REGISTERED      (bit 5  / 0x0020)
///      7  = RECIPIENT_REVOKED             (bit 6  / 0x0040)
///      8  = RECIPIENT_KYC_EXPIRED         (bit 7  / 0x0080)
///      9  = SENDER_JURISDICTION_BLOCKED   (bit 8  / 0x0100)
///      10 = RECIPIENT_JURISDICTION_BLOCKED (bit 9  / 0x0200)
///      11 = SENDER_LOCKUP_ACTIVE          (bit 10 / 0x0400)
///      12 = CONCENTRATION_LIMIT_EXCEEDED  (bit 11 / 0x0800)
///      13 = RESERVE_ATTESTATION_INVALID   (bit 12 / 0x1000)
interface IComplianceEngine {
    /// @notice Resultado completo da simulação pré-voo sem reversão.
    struct ComplianceDiagnosis {
        bool allowed;                           // true se e somente se failureMask == 0
        uint8 primaryCode;                      // Código de maior prioridade (0 se permitido, 1..13 se bloqueado)
        uint16 failureMask;                     // Bitmask de todas as regras violadas: bit (code - 1)
        uint256 maxAllowedAmount;               // Máximo adicional que `to` pode receber hoje sem violar concentração
        uint64 lockupRemainingSeconds;          // Segundos restantes de carência do remetente (0 se liberado)
        uint64 kycExpiredSinceSeconds;          // Segundos desde a expiração do KYC (prioriza remetente; senão destinatário)
        uint64 recipientKycExpiredSinceSeconds; // Segundos desde a expiração do KYC do destinatário (para falhas simultâneas)
        uint16 senderJurisdiction;              // Código ISO do remetente (para formatação amigável)
        uint16 recipientJurisdiction;           // Código ISO do destinatário (para formatação amigável)
    }

    // -------------------------------------------------------------------------
    // Custom Errors (Alinhados 1:1 com primaryCode 1..13)
    // -------------------------------------------------------------------------

    /// @notice Código 1 (0x0001) — Token pausado globalmente.
    error TokenPaused(address token);

    /// @notice Código 2 (0x0002) — Quantidade da operação igual a zero.
    error ZeroTransferAmount();

    /// @notice Código 3 (0x0004) — Remetente com status NONE.
    error SenderNotRegistered(address sender);

    /// @notice Código 4 (0x0008) — Remetente com status REVOKED.
    error SenderRevoked(address sender);

    /// @notice Código 5 (0x0010) — Remetente APPROVED porém block.timestamp >= kycExpiresAt.
    error SenderKycExpired(address sender, uint64 kycExpiresAt, uint64 expiredSinceSeconds);

    /// @notice Código 6 (0x0020) — Destinatário com status NONE.
    error RecipientNotRegistered(address recipient);

    /// @notice Código 7 (0x0040) — Destinatário com status REVOKED.
    error RecipientRevoked(address recipient);

    /// @notice Código 8 (0x0080) — Destinatário APPROVED porém block.timestamp >= kycExpiresAt.
    error RecipientKycExpired(address recipient, uint64 kycExpiresAt, uint64 expiredSinceSeconds);

    /// @notice Código 9 (0x0100) — Jurisdição do remetente não permitida.
    error SenderJurisdictionBlocked(address sender, uint16 jurisdiction);

    /// @notice Código 10 (0x0200) — Jurisdição do destinatário não permitida.
    error RecipientJurisdictionBlocked(address recipient, uint16 jurisdiction);

    /// @notice Código 11 (0x0400) — Remetente em período de carência (block.timestamp < lockupUntil).
    error SenderLockupActive(address sender, uint64 lockupUntil, uint64 remainingSeconds);

    /// @notice Código 12 (0x0800) — Destinatário excederia o teto de concentração sobre totalSupply.
    error ConcentrationLimitExceeded(
        address recipient,
        uint256 projectedBalance,
        uint256 maxBalance,
        uint256 maxAllowedAmount
    );

    /// @notice Código 13 (0x1000) — Atestação de lastro inválida, expirada ou insuficiente para mint.
    error ReserveAttestationInvalid(
        address token,
        uint256 requestedSupply,
        uint256 attestedReserve,
        uint64 expiresAt
    );

    /// @notice Erros administrativos do motor.
    error InvalidConcentrationBps(uint16 bps);
    error InvalidAddress();
    error EmptyReason();

    // -------------------------------------------------------------------------
    // Events (Governança e Trilha de Auditoria de Bloqueios)
    // -------------------------------------------------------------------------

    /// @notice Emitido pela função não-destrutiva `auditTransferAttempt` quando uma tentativa falha no compliance.
    /// @dev Solução de camada 2 para registrar histórico indexável de bloqueios sem comprometer o `revert` do ERC-20.
    event TransferAttemptBlocked(
        address indexed caller,
        address indexed from,
        address indexed to,
        uint256 amount,
        uint8 primaryCode,
        uint16 failureMask,
        uint64 timestamp
    );

    /// @notice Emitido quando o teto de concentração (`maxConcentrationBps`) é alterado por GOVERNANCE_ROLE.
    event ConcentrationLimitUpdated(
        uint16 oldBps,
        uint16 newBps,
        string reason,
        address indexed updatedBy,
        uint64 timestamp
    );

    /// @notice Emitido quando a política de concentração em `mint` é alterada por GOVERNANCE_ROLE.
    event MintConcentrationPolicyUpdated(
        bool enforced,
        address indexed updatedBy,
        uint64 timestamp
    );

    /// @notice Emitido quando um contrato de sistema (ex.: SecondaryMarket / feeCollector) tem isenção de destinatário atualizada.
    event SystemExemptionUpdated(
        address indexed account,
        bool exempt,
        string reason,
        address indexed updatedBy,
        uint64 timestamp
    );

    /// @notice Emitido quando um contrato de escrow autorizado (exclusivamente SecondaryMarket) é habilitado/desabilitado.
    event EscrowContractUpdated(
        address indexed account,
        bool isEscrow,
        string reason,
        address indexed updatedBy,
        uint64 timestamp
    );

    // -------------------------------------------------------------------------
    // Core Compliance Evaluation
    // -------------------------------------------------------------------------

    /// @notice Execução estrita chamada pelo `RegulatedToken._update()`.
    /// @dev Reverte com o Custom Error tipado de maior prioridade se qualquer regra falhar.
    function validateTransfer(address token, address from, address to, uint256 amount) external view;

    /// @notice Simulação pré-voo que avalia TODAS as regras sem reverter por violações de compliance.
    /// @return diagnosis Estrutura completa com primaryCode, failureMask e métricas acionáveis.
    function simulateTransfer(
        address token,
        address from,
        address to,
        uint256 amount
    ) external view returns (ComplianceDiagnosis memory diagnosis);

    /// @notice Atalho leve de compatibilidade para consulta rápida de elegibilidade.
    function canTransfer(
        address token,
        address from,
        address to,
        uint256 amount
    ) external view returns (bool allowed, uint8 primaryCode, uint16 failureMask);

    /// @notice Camada 2 de auditoria: executa `simulateTransfer` sem mover fundos e emite
    ///         `TransferAttemptBlocked` caso `!diagnosis.allowed`.
    function auditTransferAttempt(
        address token,
        address from,
        address to,
        uint256 amount
    ) external returns (ComplianceDiagnosis memory diagnosis);

    // -------------------------------------------------------------------------
    // Configuration & View Helpers
    // -------------------------------------------------------------------------

    /// @notice Retorna o endereço do `IIdentityRegistry` consultado por este motor.
    function identityRegistry() external view returns (IIdentityRegistry);

    /// @notice Percentual máximo de concentração por carteira em basis points (ex.: 2000 = 20,00%).
    function maxConcentrationBps() external view returns (uint16);

    /// @notice Indica se o limite de concentração também é aplicado em operações de `mint`.
    function enforceConcentrationOnMint() external view returns (bool);

    /// @notice Indica se um contrato de sistema (ex.: SecondaryMarket, feeCollector) é isento das regras de
    ///         destinatário (KYC/expiração, jurisdição e concentração) ao receber tokens em `_update()`.
    /// @dev As regras aplicáveis ao remetente (`from`) continuam sendo integralmente exigidas.
    function isSystemExempt(address account) external view returns (bool);

    /// @notice Indica se um contrato de escrow autorizado (exclusivamente SecondaryMarket — nunca feeCollector)
    ///         pode movimentar ativos sob custódia delegando a checagem de usuário ao próprio escrow:
    ///         (1) em `acceptBid`, o escrow invoca obrigatoriamente `validateTransfer` bilateral (vendedor e comprador);
    ///         (2) em devoluções de principal (`cancelOffer`, `expireOffer`, `cancelBid`, `refundBid`), o escrow
    ///         devolve ao titular depositante original sem travar fundos caso este tenha sido revogado ou expirado.
    function isEscrowContract(address account) external view returns (bool);

    /// @notice Atualiza o limite máximo de concentração (1..10_000 bps). Requer GOVERNANCE_ROLE.
    function setMaxConcentrationBps(uint16 newBps, string calldata reason) external;

    /// @notice Habilita ou desabilita a validação de concentração durante `mint`. Requer GOVERNANCE_ROLE.
    function setEnforceConcentrationOnMint(bool enforced) external;

    /// @notice Define isenção técnica de destinatário para contratos de sistema (ex.: SecondaryMarket, feeCollector).
    /// @dev Requer GOVERNANCE_ROLE.
    function setSystemExempt(address account, bool exempt, string calldata reason) external;

    /// @notice Define se um contrato é um escrow autorizado (exclusivamente SecondaryMarket).
    /// @dev Requer GOVERNANCE_ROLE. Jamais atribuir a `feeCollector` ou carteiras EOA.
    function setEscrowContract(address account, bool isEscrow, string calldata reason) external;
}
