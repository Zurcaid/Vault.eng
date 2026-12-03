// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessControlDefaultAdminRules} from "@openzeppelin/contracts/access/extensions/AccessControlDefaultAdminRules.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {IIdentityRegistry} from "./interfaces/IIdentityRegistry.sol";

/// @title IdentityRegistry
/// @notice Registro on-chain estritamente técnico de elegibilidade de carteiras (Zero PII / LGPD).
/// @dev Armazena apenas endereços EVM e metadados operacionais (status, jurisdição ISO, carência e validade KYC).
///      Utiliza `AccessControlDefaultAdminRules` (admin em 2 etapas com atraso obrigatório).
///      A implementação técnica deste padrão não equivale a certificação ou autorização regulatória.
contract IdentityRegistry is AccessControlDefaultAdminRules, IIdentityRegistry {
    /// @notice Papel operacional para gerenciar registros técnicos de identidade e jurisdições.
    bytes32 public constant COMPLIANCE_ROLE = keccak256("COMPLIANCE_ROLE");

    /// @dev Metadados técnicos por endereço EVM (Zero PII on-chain).
    mapping(address => IdentityRecord) private _identities;

    /// @dev Política de códigos ISO 3166-1 numéricos habilitados (código 0 é permanentemente proibido).
    mapping(uint16 => bool) private _allowedJurisdictions;

    /// @notice Inicializa papéis RBAC (admin em 2 etapas) e a lista inicial de jurisdições permitidas.
    /// @param initialAdminDelay Atraso em segundos exigido para transferência de `DEFAULT_ADMIN_ROLE`.
    /// @param admin Endereço titular inicial de `DEFAULT_ADMIN_ROLE`.
    /// @param complianceOfficer Endereço titular de `COMPLIANCE_ROLE`.
    /// @param initialAllowedJurisdictions Lista de códigos ISO 3166-1 numéricos habilitados no deploy.
    constructor(
        uint48 initialAdminDelay,
        address admin,
        address complianceOfficer,
        uint16[] memory initialAllowedJurisdictions
    ) AccessControlDefaultAdminRules(initialAdminDelay, admin) {
        if (complianceOfficer == address(0)) {
            revert InvalidWalletAddress();
        }

        _grantRole(COMPLIANCE_ROLE, complianceOfficer);

        uint64 nowTs = SafeCast.toUint64(block.timestamp);
        uint256 len = initialAllowedJurisdictions.length;
        for (uint256 i = 0; i < len; ++i) {
            uint16 jurisdiction = initialAllowedJurisdictions[i];
            if (jurisdiction == 0) {
                // Validação intencional no construtor para impedir jurisdição 0 na lista inicial.
                // forge-lint: disable-next-line(require-revert-in-loop)
                revert InvalidJurisdiction(0);
            }
            _allowedJurisdictions[jurisdiction] = true;
            emit JurisdictionUpdated(jurisdiction, true, msg.sender, nowTs);
        }
    }

    // -------------------------------------------------------------------------
    // Write Functions (COMPLIANCE_ROLE)
    // -------------------------------------------------------------------------

    /// @inheritdoc IIdentityRegistry
    function setIdentity(
        address wallet,
        uint16 jurisdiction,
        uint64 lockupUntil,
        uint64 kycExpiresAt
    ) external override onlyRole(COMPLIANCE_ROLE) {
        if (wallet == address(0)) {
            revert InvalidWalletAddress();
        }
        if (jurisdiction == 0) {
            revert InvalidJurisdiction(0);
        }

        uint64 nowTs = SafeCast.toUint64(block.timestamp);
        if (kycExpiresAt <= nowTs) {
            revert InvalidKycExpiration(kycExpiresAt, nowTs);
        }

        _identities[wallet] = IdentityRecord({
            status: IdentityStatus.APPROVED,
            jurisdiction: jurisdiction,
            lockupUntil: lockupUntil,
            kycExpiresAt: kycExpiresAt,
            updatedAt: nowTs
        });

        emit IdentityUpdated(
            wallet,
            IdentityStatus.APPROVED,
            jurisdiction,
            lockupUntil,
            kycExpiresAt,
            msg.sender,
            nowTs
        );
    }

    /// @inheritdoc IIdentityRegistry
    /// @dev Preserva `status`, `jurisdiction` e `lockupUntil` (não reaprova carteiras `REVOKED`).
    function renewKyc(
        address wallet,
        uint64 newKycExpiresAt
    ) external override onlyRole(COMPLIANCE_ROLE) {
        IdentityRecord storage record = _identities[wallet];
        if (record.status == IdentityStatus.NONE) {
            revert IdentityNotRegistered(wallet);
        }

        uint64 nowTs = SafeCast.toUint64(block.timestamp);
        if (newKycExpiresAt <= nowTs) {
            revert InvalidKycExpiration(newKycExpiresAt, nowTs);
        }

        record.kycExpiresAt = newKycExpiresAt;
        record.updatedAt = nowTs;

        emit IdentityUpdated(
            wallet,
            record.status,
            record.jurisdiction,
            record.lockupUntil,
            newKycExpiresAt,
            msg.sender,
            nowTs
        );
    }

    /// @inheritdoc IIdentityRegistry
    function setLockup(
        address wallet,
        uint64 newLockupUntil
    ) external override onlyRole(COMPLIANCE_ROLE) {
        IdentityRecord storage record = _identities[wallet];
        if (record.status == IdentityStatus.NONE) {
            revert IdentityNotRegistered(wallet);
        }

        uint64 nowTs = SafeCast.toUint64(block.timestamp);
        record.lockupUntil = newLockupUntil;
        record.updatedAt = nowTs;

        emit IdentityUpdated(
            wallet,
            record.status,
            record.jurisdiction,
            newLockupUntil,
            record.kycExpiresAt,
            msg.sender,
            nowTs
        );
    }

    /// @inheritdoc IIdentityRegistry
    function revokeIdentity(
        address wallet,
        string calldata reason
    ) external override onlyRole(COMPLIANCE_ROLE) {
        if (wallet == address(0)) {
            revert InvalidWalletAddress();
        }
        IdentityRecord storage record = _identities[wallet];
        if (record.status == IdentityStatus.NONE) {
            revert IdentityNotRegistered(wallet);
        }
        if (bytes(reason).length == 0) {
            revert EmptyReason();
        }

        uint64 nowTs = SafeCast.toUint64(block.timestamp);
        record.status = IdentityStatus.REVOKED;
        record.updatedAt = nowTs;

        emit IdentityRevoked(wallet, reason, msg.sender, nowTs);
    }

    /// @inheritdoc IIdentityRegistry
    function setJurisdictionAllowed(
        uint16 jurisdiction,
        bool allowed
    ) external override onlyRole(COMPLIANCE_ROLE) {
        if (jurisdiction == 0) {
            revert InvalidJurisdiction(0);
        }

        _allowedJurisdictions[jurisdiction] = allowed;
        emit JurisdictionUpdated(
            jurisdiction,
            allowed,
            msg.sender,
            SafeCast.toUint64(block.timestamp)
        );
    }

    // -------------------------------------------------------------------------
    // View Functions
    // -------------------------------------------------------------------------

    /// @inheritdoc IIdentityRegistry
    function getIdentity(address wallet) external view override returns (IdentityRecord memory record) {
        return _identities[wallet];
    }

    /// @inheritdoc IIdentityRegistry
    function isEffectiveApproved(address wallet) external view override returns (bool) {
        IdentityRecord storage record = _identities[wallet];
        // Expiração automática de KYC utiliza janelas de dias/meses, tolerante a drift de segundos.
        // forge-lint: disable-next-line(block-timestamp)
        return record.status == IdentityStatus.APPROVED && block.timestamp < record.kycExpiresAt;
    }

    /// @inheritdoc IIdentityRegistry
    function isKycExpired(address wallet) external view override returns (bool) {
        IdentityRecord storage record = _identities[wallet];
        // Expiração automática de KYC utiliza janelas de dias/meses, tolerante a drift de segundos.
        // forge-lint: disable-next-line(block-timestamp)
        return record.status == IdentityStatus.APPROVED && block.timestamp >= record.kycExpiresAt;
    }

    /// @inheritdoc IIdentityRegistry
    function isJurisdictionAllowed(uint16 jurisdiction) external view override returns (bool) {
        return jurisdiction != 0 && _allowedJurisdictions[jurisdiction];
    }
}
