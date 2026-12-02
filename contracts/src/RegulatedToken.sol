// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";

import {IComplianceEngine} from "./interfaces/IComplianceEngine.sol";
import {IRegulatedToken} from "./interfaces/IRegulatedToken.sol";
import {IReserveAttestation} from "./interfaces/IReserveAttestation.sol";

/// @title RegulatedToken
/// @notice Ativo tokenizado regulado (6 casas decimais — ex.: EURt, USDt, GBPt) com enforcement
///         atômico de conformidade em `_update()`, motor de compliance versionável (ERC-165),
///         pausa emergencial (`Pausable`) e gancho opcional para Prova de Lastro (`IReserveAttestation`).
/// @dev Não herda `ERC20Pausable` propositalmente: a pausa é validada pelo `ComplianceEngine`
///      dentro de `_update()` para reverter sempre com o erro canônico `TokenPaused(address(this))`.
contract RegulatedToken is ERC20, Pausable, AccessControl, IRegulatedToken {
    /// @notice Papel operacional exclusivo para emissão primária (`mint`) e resgate (`burn`).
    bytes32 public constant ISSUER_ROLE = keccak256("ISSUER_ROLE");

    /// @notice Papel de governança para pausa emergencial, upgrade do motor e gancho de lastro.
    bytes32 public constant GOVERNANCE_ROLE = keccak256("GOVERNANCE_ROLE");

    /// @notice Erro de inicialização quando algum endereço de papel no construtor é nulo.
    error InvalidRoleAddress();

    /// @inheritdoc IRegulatedToken
    IComplianceEngine public override complianceEngine;

    /// @inheritdoc IRegulatedToken
    uint256 public override engineVersion;

    /// @inheritdoc IRegulatedToken
    IReserveAttestation public override reserveAttestation;

    /// @notice Inicializa o token regulado com papéis segregados e motor de compliance validado por ERC-165.
    /// @param name_ Nome legível do ativo (ex.: "Euro Tokenizado Ficticio").
    /// @param symbol_ Símbolo do ativo (ex.: "EURt").
    /// @param admin Titular de `DEFAULT_ADMIN_ROLE`.
    /// @param issuer Titular de `ISSUER_ROLE`.
    /// @param governance Titular de `GOVERNANCE_ROLE`.
    /// @param initialComplianceEngine Endereço do `ComplianceEngine` v1 (deve suportar `IComplianceEngine` via ERC-165).
    constructor(
        string memory name_,
        string memory symbol_,
        address admin,
        address issuer,
        address governance,
        address initialComplianceEngine
    ) ERC20(name_, symbol_) {
        if (admin == address(0) || issuer == address(0) || governance == address(0)) {
            revert InvalidRoleAddress();
        }
        if (!_isValidComplianceEngine(initialComplianceEngine)) {
            revert InvalidComplianceEngine(initialComplianceEngine);
        }

        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(ISSUER_ROLE, issuer);
        _grantRole(GOVERNANCE_ROLE, governance);

        complianceEngine = IComplianceEngine(initialComplianceEngine);
        engineVersion = 1;
    }

    // -------------------------------------------------------------------------
    // ERC-20 / Pausable Overrides
    // -------------------------------------------------------------------------

    /// @notice Todos os ativos regulados utilizam exatamente 6 casas decimais (`1e6`).
    function decimals() public pure override(ERC20, IERC20Metadata) returns (uint8) {
        return 6;
    }

    /// @inheritdoc IRegulatedToken
    function paused() public view override(Pausable, IRegulatedToken) returns (bool) {
        return super.paused();
    }

    // -------------------------------------------------------------------------
    // Regulated Issuance & Governance
    // -------------------------------------------------------------------------

    /// @inheritdoc IRegulatedToken
    function mint(address to, uint256 amount) external override onlyRole(ISSUER_ROLE) {
        _mint(to, amount);
    }

    /// @inheritdoc IRegulatedToken
    function burn(address from, uint256 amount) external override onlyRole(ISSUER_ROLE) {
        _burn(from, amount);
    }

    /// @inheritdoc IRegulatedToken
    function pause() external override onlyRole(GOVERNANCE_ROLE) {
        _pause();
    }

    /// @inheritdoc IRegulatedToken
    function unpause() external override onlyRole(GOVERNANCE_ROLE) {
        _unpause();
    }

    /// @inheritdoc IRegulatedToken
    function setComplianceEngine(
        address newEngine,
        string calldata reason
    ) external override onlyRole(GOVERNANCE_ROLE) {
        if (newEngine == address(0)) {
            revert InvalidComplianceEngine(address(0));
        }
        address oldEngine = address(complianceEngine);
        if (newEngine == oldEngine) {
            revert SameComplianceEngine(newEngine);
        }
        if (bytes(reason).length == 0) {
            revert EmptyReason();
        }
        if (!_isValidComplianceEngine(newEngine)) {
            revert InvalidComplianceEngine(newEngine);
        }

        uint256 newVersion = ++engineVersion;
        complianceEngine = IComplianceEngine(newEngine);

        emit ComplianceEngineUpgraded(
            newVersion,
            oldEngine,
            newEngine,
            reason,
            msg.sender,
            SafeCast.toUint64(block.timestamp)
        );
    }

    /// @inheritdoc IRegulatedToken
    function setReserveAttestation(
        address newAttestation,
        string calldata reason
    ) external override onlyRole(GOVERNANCE_ROLE) {
        if (bytes(reason).length == 0) {
            revert EmptyReason();
        }
        if (newAttestation != address(0) && newAttestation.code.length == 0) {
            revert InvalidReserveAttestation(newAttestation);
        }

        address oldAttestation = address(reserveAttestation);
        reserveAttestation = IReserveAttestation(newAttestation);

        emit ReserveAttestationUpdated(
            oldAttestation,
            newAttestation,
            reason,
            msg.sender,
            SafeCast.toUint64(block.timestamp)
        );
    }

    // -------------------------------------------------------------------------
    // Internal Compliance Hook
    // -------------------------------------------------------------------------

    /// @dev Enforcement atômico de todas as movimentações (`transfer`, `transferFrom`, `mint`, `burn`).
    function _update(address from, address to, uint256 value) internal override {
        complianceEngine.validateTransfer(address(this), from, to, value);
        super._update(from, to, value);
    }

    /// @dev Valida que o candidato é um contrato que declara suporte ERC-165 a `IComplianceEngine`.
    function _isValidComplianceEngine(address candidate) private view returns (bool) {
        if (candidate == address(0) || candidate.code.length == 0) {
            return false;
        }
        try IERC165(candidate).supportsInterface(type(IComplianceEngine).interfaceId) returns (
            bool supported
        ) {
            return supported;
        } catch {
            return false;
        }
    }
}
