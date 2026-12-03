// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessControlDefaultAdminRules} from "@openzeppelin/contracts/access/extensions/AccessControlDefaultAdminRules.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";

import {IRegulatedToken} from "./interfaces/IRegulatedToken.sol";
import {IReserveAttestation} from "./interfaces/IReserveAttestation.sol";

/// @title ReserveAttestation
/// @notice Módulo plug-in on-chain de Prova de Lastro (Proof of Reserve) da Fase 8 acoplável a
///         qualquer `RegulatedToken` via `setReserveAttestation()` (ERC-165), sem modificar os
///         contratos centrais já auditados (`IdentityRegistry`, `ComplianceEngine`, `RegulatedToken`, `SecondaryMarket`).
/// @dev Princípio de Privilégio Mínimo (Least Privilege) + Mitigação AUD8-01:
///      - Recebe apenas `PAUSER_ROLE` no `RegulatedToken` (e invoca exclusivamente `pause()` dentro de `try/catch`).
///      - Jamais expõe ou chama `unpause()`, `setComplianceEngine()` ou `setReserveAttestation()`.
///      - Se a permissão de pausa for revogada, emite `AutoPauseFailed` sem reverter `publishAttestation()` (sem DoS).
///      - A retomada após déficit ou expiração exige sempre nova atestação válida + `unpause()` pela governança (`ProtocolTimelock`).
///      - Zero PII on-chain: armazena apenas saldo técnico atestado, timestamps, endereço do atestador e `reportHash`.
contract ReserveAttestation is AccessControlDefaultAdminRules, IReserveAttestation {
    /// @notice Papel operacional (oráculo/auditor técnico) autorizado a publicar atestações de lastro.
    bytes32 public constant ATTESTER_ROLE = keccak256("ATTESTER_ROLE");

    /// @notice Papel de governança autorizado a habilitar/desabilitar a política de pausa automática por token.
    bytes32 public constant GOVERNANCE_ROLE = keccak256("GOVERNANCE_ROLE");

    /// @notice Motivo padronizado para diagnóstico de saúde do lastro e acionamento de pausa automática.
    enum AutoPauseReason {
        NONE,
        RESERVE_DEFICIT,
        ATTESTATION_EXPIRED,
        NO_ATTESTATION
    }

    // -------------------------------------------------------------------------
    // Custom Errors Adicionais (complementam IReserveAttestation)
    // -------------------------------------------------------------------------

    error InvalidAddress();
    error EmptyReason();

    // -------------------------------------------------------------------------
    // Events Adicionais (complementam IReserveAttestation.ReserveAttested)
    // -------------------------------------------------------------------------

    /// @notice Emitido quando `GOVERNANCE_ROLE` atualiza a política de pausa automática de um token.
    event AutoPausePolicyUpdated(
        address indexed token,
        bool enabled,
        address indexed governance,
        string reason,
        uint64 timestamp
    );

    /// @notice Emitido quando a pausa emergencial do token é acionada automaticamente por déficit ou expiração.
    event AutoPauseTriggered(
        address indexed token,
        AutoPauseReason indexed reason,
        uint256 currentSupply,
        uint256 attestedReserve,
        uint64 validUntil,
        address indexed triggeredBy,
        uint64 timestamp
    );

    // -------------------------------------------------------------------------
    // Storage
    // -------------------------------------------------------------------------

    /// @dev Último relatório de lastro publicado por token regulado.
    mapping(address => ReserveReport) private _latestReports;

    /// @notice Contador sequencial de atestações publicadas por token para rastreabilidade histórica.
    mapping(address => uint256) public reportCount;

    /// @notice Indica se a política de pausa automática em déficit/expiração está ativa para o token.
    mapping(address => bool) public autoPauseEnabled;

    // -------------------------------------------------------------------------
    // Constructor
    // -------------------------------------------------------------------------

    /// @notice Inicializa o módulo de Prova de Lastro com papéis RBAC segregados e admin em 2 etapas.
    /// @param initialAdminDelay Atraso em segundos exigido para transferência de `DEFAULT_ADMIN_ROLE`.
    /// @param admin Titular inicial de `DEFAULT_ADMIN_ROLE`.
    /// @param attester Titular inicial de `ATTESTER_ROLE`.
    /// @param governance Titular inicial de `GOVERNANCE_ROLE` (ex.: `ProtocolTimelock`).
    constructor(
        uint48 initialAdminDelay,
        address admin,
        address attester,
        address governance
    ) AccessControlDefaultAdminRules(initialAdminDelay, admin) {
        if (attester == address(0) || governance == address(0)) {
            revert InvalidAddress();
        }

        _grantRole(ATTESTER_ROLE, attester);
        _grantRole(GOVERNANCE_ROLE, governance);
    }

    // -------------------------------------------------------------------------
    // ERC-165
    // -------------------------------------------------------------------------

    /// @notice Declara suporte explícito a `IReserveAttestation` (validado via `ERC165Checker` em `RegulatedToken`).
    function supportsInterface(bytes4 interfaceId) public view override(AccessControlDefaultAdminRules) returns (bool) {
        return interfaceId == type(IReserveAttestation).interfaceId || super.supportsInterface(interfaceId);
    }

    // -------------------------------------------------------------------------
    // Governance Configuration
    // -------------------------------------------------------------------------

    /// @notice Habilita ou desabilita a pausa automática para um token regulado.
    /// @param token Endereço do `RegulatedToken`.
    /// @param enabled `true` para habilitar pausa automática em déficit/expiração; `false` para manter apenas bloqueio de `mint`.
    /// @param reason Justificativa técnica sem PII gravada no log de auditoria.
    function setAutoPauseEnabled(
        address token,
        bool enabled,
        string calldata reason
    ) external onlyRole(GOVERNANCE_ROLE) {
        if (token == address(0)) {
            revert InvalidTokenAddress();
        }
        if (bytes(reason).length == 0) {
            revert EmptyReason();
        }

        autoPauseEnabled[token] = enabled;

        emit AutoPausePolicyUpdated(
            token,
            enabled,
            msg.sender,
            reason,
            SafeCast.toUint64(block.timestamp)
        );
    }

    // -------------------------------------------------------------------------
    // Attestation Publishing (ATTESTER_ROLE)
    // -------------------------------------------------------------------------

    /// @inheritdoc IReserveAttestation
    function attestReserve(
        address token,
        uint256 attestedReserve,
        uint64 validUntil,
        bytes32 reportHash
    ) external override onlyRole(ATTESTER_ROLE) {
        _publishAttestation(token, attestedReserve, validUntil, reportHash);
    }

    /// @notice Alias semântico de `attestReserve` para publicação de atestação de lastro (Fase 8).
    /// @dev Executa exatamente a mesma lógica e emite `ReserveAttested` (e `AutoPauseTriggered` em déficit).
    function publishAttestation(
        address token,
        uint256 attestedReserve,
        uint64 validUntil,
        bytes32 reportHash
    ) external onlyRole(ATTESTER_ROLE) {
        _publishAttestation(token, attestedReserve, validUntil, reportHash);
    }

    // -------------------------------------------------------------------------
    // Permissionless Watchdog
    // -------------------------------------------------------------------------

    /// @notice Watchdog permissionless: verifica o lastro e a vigência da atestação do `token`
    ///         e aciona `pause()` automaticamente em caso de déficit, expiração ou ausência de lastro.
    /// @dev Idempotente: retorna `false` sem reverter quando `autoPauseEnabled[token] == false`,
    ///      quando o lastro está íntegro, quando não há supply em circulação sem atestação ou quando o token já está pausado.
    ///      Jamais chama `unpause()`.
    /// @param token Endereço do `RegulatedToken` monitorado.
    /// @return autoPaused `true` se esta chamada pausou o token; `false` caso contrário.
    function checkAndEnforceReserve(address token) external returns (bool autoPaused) {
        if (token == address(0)) {
            revert InvalidTokenAddress();
        }
        if (!autoPauseEnabled[token]) {
            return false;
        }

        (
            bool healthy,
            AutoPauseReason reason,
            uint256 currentSupply,
            uint256 attestedReserve,
            uint64 validUntil,
            bool tokenPaused
        ) = _computeReserveHealth(token);

        // Sem oferta circulante e sem atestação ainda publicada (ex.: pré-seed): não aciona pausa espúria
        if (reason == AutoPauseReason.NO_ATTESTATION && currentSupply == 0) {
            return false;
        }

        if (healthy || tokenPaused) {
            return false;
        }

        uint64 nowTs = SafeCast.toUint64(block.timestamp);
        try IRegulatedToken(token).pause() {
            emit AutoPauseTriggered(
                token,
                reason,
                currentSupply,
                attestedReserve,
                validUntil,
                msg.sender,
                nowTs
            );
            return true;
        } catch (bytes memory errReason) {
            emit AutoPauseFailed(token, errReason, nowTs);
            return false;
        }
    }

    // -------------------------------------------------------------------------
    // View Functions (IReserveAttestation + Frontend Health Helper)
    // -------------------------------------------------------------------------

    /// @inheritdoc IReserveAttestation
    function getLatestAttestation(
        address token
    ) external view override returns (ReserveReport memory report) {
        return _latestReports[token];
    }

    /// @inheritdoc IReserveAttestation
    function isAttestationFresh(address token) public view override returns (bool) {
        ReserveReport storage report = _latestReports[token];
        uint64 nowTs = SafeCast.toUint64(block.timestamp);
        return report.attestedAt != 0 && nowTs < report.validUntil;
    }

    /// @inheritdoc IReserveAttestation
    function isReserveValid(
        address token,
        uint256 requiredSupply
    ) public view override returns (bool) {
        ReserveReport storage report = _latestReports[token];
        uint64 nowTs = SafeCast.toUint64(block.timestamp);
        return
            report.attestedAt != 0 &&
            nowTs < report.validUntil &&
            report.attestedReserve >= requiredSupply;
    }

    /// @notice Retorna diagnóstico consolidado de saúde do lastro em chamada RPC única para auditoria e UI.
    function getReserveHealth(
        address token
    )
        external
        view
        returns (
            bool healthy,
            AutoPauseReason reason,
            uint256 currentSupply,
            uint256 attestedReserve,
            uint64 validUntil,
            bool tokenPaused
        )
    {
        if (token == address(0)) {
            revert InvalidTokenAddress();
        }
        return _computeReserveHealth(token);
    }

    // -------------------------------------------------------------------------
    // Internal Helpers
    // -------------------------------------------------------------------------

    function _publishAttestation(
        address token,
        uint256 attestedReserve,
        uint64 validUntil,
        bytes32 reportHash
    ) private {
        if (token == address(0)) {
            revert InvalidTokenAddress();
        }
        if (reportHash == bytes32(0)) {
            revert InvalidReportHash();
        }

        uint64 nowTs = SafeCast.toUint64(block.timestamp);
        if (validUntil <= nowTs) {
            revert InvalidValidityWindow(validUntil, nowTs);
        }

        _latestReports[token] = ReserveReport({
            attestedReserve: attestedReserve,
            attestedAt: nowTs,
            validUntil: validUntil,
            auditor: msg.sender,
            reportHash: reportHash
        });

        unchecked {
            ++reportCount[token];
        }

        emit ReserveAttested(
            token,
            attestedReserve,
            validUntil,
            msg.sender,
            reportHash,
            nowTs
        );

        // Pausa automática imediata caso a política esteja ativa e a reserva publicada esteja em déficit
        // Mitigação AUD8-01: try/catch garante que revogação da permissão de pausa jamais cause DoS na atestação.
        if (autoPauseEnabled[token]) {
            IRegulatedToken regToken = IRegulatedToken(token);
            uint256 currentSupply = regToken.totalSupply();
            if (attestedReserve < currentSupply && !regToken.paused()) {
                try regToken.pause() {
                    emit AutoPauseTriggered(
                        token,
                        AutoPauseReason.RESERVE_DEFICIT,
                        currentSupply,
                        attestedReserve,
                        validUntil,
                        msg.sender,
                        nowTs
                    );
                } catch (bytes memory errReason) {
                    emit AutoPauseFailed(token, errReason, nowTs);
                }
            }
        }
    }

    function _computeReserveHealth(
        address token
    )
        private
        view
        returns (
            bool healthy,
            AutoPauseReason reason,
            uint256 currentSupply,
            uint256 attestedReserve,
            uint64 validUntil,
            bool tokenPaused
        )
    {
        IRegulatedToken regToken = IRegulatedToken(token);
        currentSupply = regToken.totalSupply();
        tokenPaused = regToken.paused();

        ReserveReport storage report = _latestReports[token];
        attestedReserve = report.attestedReserve;
        validUntil = report.validUntil;

        if (report.attestedAt == 0) {
            return (false, AutoPauseReason.NO_ATTESTATION, currentSupply, 0, 0, tokenPaused);
        }

        if (isReserveValid(token, currentSupply)) {
            return (true, AutoPauseReason.NONE, currentSupply, attestedReserve, validUntil, tokenPaused);
        }

        if (attestedReserve < currentSupply) {
            return (
                false,
                AutoPauseReason.RESERVE_DEFICIT,
                currentSupply,
                attestedReserve,
                validUntil,
                tokenPaused
            );
        }

        return (
            false,
            AutoPauseReason.ATTESTATION_EXPIRED,
            currentSupply,
            attestedReserve,
            validUntil,
            tokenPaused
        );
    }
}
