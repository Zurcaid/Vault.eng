// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IComplianceEngine} from "./IComplianceEngine.sol";
import {IReserveAttestation} from "./IReserveAttestation.sol";

/// @title IRegulatedToken
/// @notice Interface do ativo tokenizado regulado (`EURt`, `USDt`, `GBPt`, 6 casas decimais) com
///         enforcement obrigatório em `_update()`, motor de compliance versionável, `Pausable` e
///         gancho arquitetural opcional para `IReserveAttestation`.
/// @dev A implementação técnica baseada em ERC-20 / inspiração ERC-3643 não equivale a certificação regulatória.
interface IRegulatedToken {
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
    // Standard ERC-20 & Pausable Surface
    // -------------------------------------------------------------------------
    /// @dev Nota para Fase 2 (Setup Foundry + OpenZeppelin v5):
    ///      Assim que `@openzeppelin/contracts` v5 for instalado, esta interface deverá herdar
    ///      `IERC20Metadata` (`import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";`)
    ///      e remover as 9 redeclarações manuais abaixo (`name`, `symbol`, `decimals`, `totalSupply`,
    ///      `balanceOf`, `allowance`, `approve`, `transfer`, `transferFrom`), evitando redundância de
    ///      `override(ERC20, IRegulatedToken)` na implementação da Fase 3.

    function name() external view returns (string memory);
    function symbol() external view returns (string memory);
    function decimals() external view returns (uint8);
    function totalSupply() external view returns (uint256);
    function balanceOf(address account) external view returns (uint256);
    function allowance(address owner, address spender) external view returns (uint256);
    function approve(address spender, uint256 value) external returns (bool);
    function transfer(address to, uint256 value) external returns (bool);
    function transferFrom(address from, address to, uint256 value) external returns (bool);
    function paused() external view returns (bool);

    // -------------------------------------------------------------------------
    // Regulated Issuance & Governance
    // -------------------------------------------------------------------------

    /// @notice Emite novos tokens para uma carteira aprovada (valida compliance e ReserveAttestation). Requer ISSUER_ROLE.
    function mint(address to, uint256 amount) external;

    /// @notice Queima tokens no resgate (valida compliance e carência do detentor). Requer ISSUER_ROLE.
    function burn(address from, uint256 amount) external;

    /// @notice Pausa todas as movimentações do token em emergência. Requer GOVERNANCE_ROLE.
    function pause() external;

    /// @notice Retoma as movimentações do token. Requer GOVERNANCE_ROLE.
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
