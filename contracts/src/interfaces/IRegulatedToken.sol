// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {IComplianceEngine} from "./IComplianceEngine.sol";
import {IReserveAttestation} from "./IReserveAttestation.sol";

/// @title IRegulatedToken
/// @notice Interface do ativo tokenizado regulado (`EURt`, `USDt`, `GBPt`, 6 casas decimais) com
///         enforcement obrigatório em `_update()`, motor de compliance versionável, `Pausable` e
///         gancho arquitetural opcional para `IReserveAttestation`.
/// @dev Herda `IERC20Metadata` (OpenZeppelin Contracts v5) para evitar redeclarações redundantes na Fase 3.
///      A implementação técnica baseada em ERC-20 / inspiração ERC-3643 não equivale a certificação regulatória.
interface IRegulatedToken is IERC20Metadata {
    // -------------------------------------------------------------------------
    // Custom Errors (Governança)
    // -------------------------------------------------------------------------

    error InvalidComplianceEngine(address candidate);
    error SameComplianceEngine(address engine);
    error InvalidReserveAttestation(address candidate);
    error EmptyReason();

    // -------------------------------------------------------------------------
    // Events (Governança Versionável e Gancho de Lastro)
    // -------------------------------------------------------------------------

    /// @notice Emitido quando GOVERNANCE_ROLE atualiza o motor de compliance do token.
    /// @dev EVM LOG4 suporta no máximo 3 parâmetros `indexed` além de topic0;
    ///      `version`, `oldEngine` e `newEngine` são indexados; `reason`, `updatedBy` e `timestamp` vão no data.
    event ComplianceEngineUpgraded(
        uint256 indexed version,
        address indexed oldEngine,
        address indexed newEngine,
        string reason,
        address updatedBy,
        uint64 timestamp
    );

    /// @notice Emitido quando GOVERNANCE_ROLE acopla, atualiza ou desacopla o módulo de Prova de Lastro.
    event ReserveAttestationUpdated(
        address indexed oldAttestation,
        address indexed newAttestation,
        string reason,
        address updatedBy,
        uint64 timestamp
    );

    // -------------------------------------------------------------------------
    // Pausable Surface
    // -------------------------------------------------------------------------

    /// @notice Retorna `true` se as movimentações do token estiverem pausadas.
    function paused() external view returns (bool);

    // -------------------------------------------------------------------------
    // Regulated Issuance & Governance
    // -------------------------------------------------------------------------

    /// @notice Emite novos tokens para uma carteira aprovada (valida compliance e ReserveAttestation). Requer ISSUER_ROLE.
    function mint(address to, uint256 amount) external;

    /// @notice Queima tokens no resgate (valida compliance e carência do detentor). Requer ISSUER_ROLE.
    function burn(address from, uint256 amount) external;

    /// @notice Pausa todas as movimentações do token em emergência. Requer PAUSER_ROLE ou GOVERNANCE_ROLE.
    function pause() external;

    /// @notice Retoma as movimentações do token. Requer GOVERNANCE_ROLE (governança / timelock).
    function unpause() external;

    /// @notice Retorna o motor de compliance ativo.
    function complianceEngine() external view returns (IComplianceEngine);

    /// @notice Retorna a versão incremental do motor de compliance (inicia em 1).
    function engineVersion() external view returns (uint256);

    /// @notice Retorna o contrato opcional de Prova de Lastro (`address(0)` quando inativo).
    function reserveAttestation() external view returns (IReserveAttestation);

    /// @notice Atualiza o motor de compliance, valida ERC-165, incrementa `engineVersion` e emite evento auditável.
    /// @dev Requer GOVERNANCE_ROLE.
    function setComplianceEngine(address newEngine, string calldata reason) external;

    /// @notice Conecta ou desconecta (`address(0)`) o módulo de Prova de Lastro sem refatorar o token.
    /// @dev Requer GOVERNANCE_ROLE.
    function setReserveAttestation(address newAttestation, string calldata reason) external;
}
