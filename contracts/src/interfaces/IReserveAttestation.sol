// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IReserveAttestation
/// @notice Gancho arquitetural opcional para Prova de Lastro (Proof of Reserve) acoplável ao RegulatedToken
///         sem refatoração do núcleo (previsto na Fase 1, implementação completa na Fase 8).
/// @dev A implementação técnica deste contrato não equivale a auditoria contábil ou autorização regulatória.
interface IReserveAttestation {
    /// @notice Registro da última atestação de lastro em custódia para um token regulado.
    struct ReserveReport {
        uint256 attestedReserve; // Saldo em custódia na mesma escala do token (6 casas decimais)
        uint64 attestedAt;       // Timestamp Unix da emissão da atestação
        uint64 validUntil;       // Timestamp Unix de expiração da atestação
        address auditor;         // Endereço autorizado que publicou a atestação
        bytes32 reportHash;      // Hash do relatório técnico off-chain (sem PII)
    }

    // -------------------------------------------------------------------------
    // Custom Errors
    // -------------------------------------------------------------------------

    error InvalidTokenAddress();
    error InvalidValidityWindow(uint64 validUntil, uint64 currentTimestamp);
    error InvalidReportHash();

    // -------------------------------------------------------------------------
    // Events
    // -------------------------------------------------------------------------

    /// @notice Emitido quando uma nova atestação de lastro é publicada para um token.
    event ReserveAttested(
        address indexed token,
        uint256 attestedReserve,
        uint64 validUntil,
        address indexed auditor,
        bytes32 reportHash,
        uint64 timestamp
    );

    /// @notice Emitido quando uma tentativa de pausa automática falha (mitigação AUD8-01 sem DoS).
    event AutoPauseFailed(
        address indexed token,
        bytes reason,
        uint64 timestamp
    );

    // -------------------------------------------------------------------------
    // Write Functions
    // -------------------------------------------------------------------------

    /// @notice Publica uma nova atestação de saldo em custódia para um token específico.
    /// @param token Endereço do `RegulatedToken`.
    /// @param attestedReserve Valor total lastreado (6 casas decimais).
    /// @param validUntil Timestamp Unix até o qual a atestação permanece válida.
    /// @param reportHash Hash criptográfico do documento técnico de custódia.
    function attestReserve(
        address token,
        uint256 attestedReserve,
        uint64 validUntil,
        bytes32 reportHash
    ) external;

    // -------------------------------------------------------------------------
    // View Functions
    // -------------------------------------------------------------------------

    /// @notice Retorna a atestação mais recente registrada para `token`.
    function getLatestAttestation(address token) external view returns (ReserveReport memory report);

    /// @notice Retorna `true` se a atestação do `token` estiver dentro da validade (`block.timestamp < validUntil`).
    function isAttestationFresh(address token) external view returns (bool);

    /// @notice Verifica se a atestação está vigente e se `attestedReserve >= requiredSupply`.
    /// @param token Endereço do `RegulatedToken`.
    /// @param requiredSupply Oferta total resultante após um `mint` (`totalSupply + amount`).
    function isReserveValid(address token, uint256 requiredSupply) external view returns (bool);
}
