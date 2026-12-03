// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessControlDefaultAdminRules} from "@openzeppelin/contracts/access/extensions/AccessControlDefaultAdminRules.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {IComplianceEngine} from "./interfaces/IComplianceEngine.sol";
import {IIdentityRegistry} from "./interfaces/IIdentityRegistry.sol";
import {IRegulatedToken} from "./interfaces/IRegulatedToken.sol";
import {IReserveAttestation} from "./interfaces/IReserveAttestation.sol";
import {ISecondaryMarket} from "./interfaces/ISecondaryMarket.sol";

/// @title ComplianceEngine
/// @notice Motor determinístico de conformidade on-chain com núcleo único de avaliação (`_evaluate`),
///         execução estrita (`validateTransfer`), simulação pré-voo multi-falha (`simulateTransfer`)
///         e trilha auditável de bloqueios (`auditTransferAttempt`).
/// @dev Alinhado 1:1 com os códigos 0..13 e bitmasks de `docs/01-regras-e-compliance.md`,
///      `docs/02-matriz-decisoes.md` e `shared/errorCatalog.ts`.
contract ComplianceEngine is AccessControlDefaultAdminRules, IComplianceEngine {
    /// @notice Papel de governança responsável pelos parâmetros e isenções técnicas do motor.
    bytes32 public constant GOVERNANCE_ROLE = keccak256("GOVERNANCE_ROLE");

    /// @notice Denominador padrão em basis points (10.000 = 100,00%).
    uint16 public constant BPS_DENOMINATOR = 10_000;

    /// @inheritdoc IComplianceEngine
    IIdentityRegistry public immutable override identityRegistry;

    /// @inheritdoc IComplianceEngine
    uint16 public override maxConcentrationBps;

    /// @inheritdoc IComplianceEngine
    bool public override enforceConcentrationOnMint;

    /// @dev Contratos de sistema isentos de regras de destinatário (ex.: SecondaryMarket, feeCollector).
    mapping(address => bool) private _systemExempt;

    /// @dev Contratos de escrow autorizados como remetente (exclusivamente SecondaryMarket).
    mapping(address => bool) private _escrowContract;

    /// @dev Lista iterável enxuta dos contratos de escrow ativos para contabilização de saldo em custódia.
    address[] private _escrowList;

    /// @dev Índice 1-based em `_escrowList` (0 = ausente) para remoção O(1) via swap-and-pop sem duplicatas.
    mapping(address => uint256) private _escrowIndexPlusOne;

    /// @dev Parâmetros da avaliação agrupados em memória para manter a stack rasa sem depender de via-ir.
    struct EvalRequest {
        address token;
        address from;
        address to;
        uint256 amount;
        uint64 nowTs;
        bool isMint;
        bool isBurn;
        bool isSelfTransfer;
    }

    /// @dev Contexto interno completo retornado por `_evaluate` para manter paridade absoluta
    ///      entre `simulateTransfer` e os Custom Errors de `validateTransfer`.
    struct EvaluationContext {
        ComplianceDiagnosis diagnosis;
        uint64 senderKycExpiresAt;
        uint64 recipientKycExpiresAt;
        uint64 senderLockupUntil;
        uint256 projectedBalance;
        uint256 maxBalance;
        uint256 requestedSupply;
        uint256 attestedReserve;
        uint64 attestationValidUntil;
    }

    /// @notice Inicializa o motor de compliance apontando para um `IIdentityRegistry` imutável.
    /// @param initialAdminDelay Atraso em segundos exigido para transferência de `DEFAULT_ADMIN_ROLE`.
    /// @param admin Endereço titular inicial de `DEFAULT_ADMIN_ROLE`.
    /// @param governance Endereço titular de `GOVERNANCE_ROLE` (ex.: `ProtocolTimelock`).
    /// @param registry Endereço do `IIdentityRegistry`.
    /// @param initialMaxConcentrationBps Limite máximo inicial de concentração em bps (1..10_000).
    constructor(
        uint48 initialAdminDelay,
        address admin,
        address governance,
        address registry,
        uint16 initialMaxConcentrationBps
    ) AccessControlDefaultAdminRules(initialAdminDelay, admin) {
        if (governance == address(0) || registry == address(0)) {
            revert InvalidAddress();
        }
        if (initialMaxConcentrationBps == 0 || initialMaxConcentrationBps > BPS_DENOMINATOR) {
            revert InvalidConcentrationBps(initialMaxConcentrationBps);
        }

        _grantRole(GOVERNANCE_ROLE, governance);

        identityRegistry = IIdentityRegistry(registry);
        maxConcentrationBps = initialMaxConcentrationBps;
    }

    // -------------------------------------------------------------------------
    // ERC-165
    // -------------------------------------------------------------------------

    /// @notice Declara suporte explícito a `IComplianceEngine` (além de `IAccessControlDefaultAdminRules`, `IAccessControl` e `IERC165`).
    function supportsInterface(bytes4 interfaceId) public view override(AccessControlDefaultAdminRules) returns (bool) {
        return interfaceId == type(IComplianceEngine).interfaceId || super.supportsInterface(interfaceId);
    }

    // -------------------------------------------------------------------------
    // Core Compliance Evaluation
    // -------------------------------------------------------------------------

    /// @inheritdoc IComplianceEngine
    function validateTransfer(
        address token,
        address from,
        address to,
        uint256 amount
    ) external view override {
        EvaluationContext memory ctx = _evaluate(token, from, to, amount);
        uint8 code = ctx.diagnosis.primaryCode;
        if (code == 0) {
            return;
        }

        if (code == 1) revert TokenPaused(token);
        if (code == 2) revert ZeroTransferAmount();
        if (code == 3) revert SenderNotRegistered(from);
        if (code == 4) revert SenderRevoked(from);
        if (code == 5) {
            revert SenderKycExpired(
                from,
                ctx.senderKycExpiresAt,
                ctx.diagnosis.kycExpiredSinceSeconds
            );
        }
        if (code == 6) revert RecipientNotRegistered(to);
        if (code == 7) revert RecipientRevoked(to);
        if (code == 8) {
            revert RecipientKycExpired(
                to,
                ctx.recipientKycExpiresAt,
                ctx.diagnosis.recipientKycExpiredSinceSeconds
            );
        }
        if (code == 9) revert SenderJurisdictionBlocked(from, ctx.diagnosis.senderJurisdiction);
        if (code == 10) revert RecipientJurisdictionBlocked(to, ctx.diagnosis.recipientJurisdiction);
        if (code == 11) {
            revert SenderLockupActive(
                from,
                ctx.senderLockupUntil,
                ctx.diagnosis.lockupRemainingSeconds
            );
        }
        if (code == 12) {
            revert ConcentrationLimitExceeded(
                to,
                ctx.projectedBalance,
                ctx.maxBalance,
                ctx.diagnosis.maxAllowedAmount
            );
        }
        revert ReserveAttestationInvalid(
            token,
            ctx.requestedSupply,
            ctx.attestedReserve,
            ctx.attestationValidUntil
        );
    }

    /// @inheritdoc IComplianceEngine
    function simulateTransfer(
        address token,
        address from,
        address to,
        uint256 amount
    ) external view override returns (ComplianceDiagnosis memory diagnosis) {
        return _evaluate(token, from, to, amount).diagnosis;
    }

    /// @inheritdoc IComplianceEngine
    function canTransfer(
        address token,
        address from,
        address to,
        uint256 amount
    ) external view override returns (bool allowed, uint8 primaryCode, uint16 failureMask) {
        ComplianceDiagnosis memory d = _evaluate(token, from, to, amount).diagnosis;
        return (d.allowed, d.primaryCode, d.failureMask);
    }

    /// @inheritdoc IComplianceEngine
    function auditTransferAttempt(
        address token,
        address from,
        address to,
        uint256 amount
    ) external override returns (ComplianceDiagnosis memory diagnosis) {
        diagnosis = _evaluate(token, from, to, amount).diagnosis;
        if (!diagnosis.allowed) {
            emit TransferAttemptBlocked(
                msg.sender,
                from,
                to,
                amount,
                diagnosis.primaryCode,
                diagnosis.failureMask,
                SafeCast.toUint64(block.timestamp)
            );
        }
    }

    // -------------------------------------------------------------------------
    // Governance Configuration (GOVERNANCE_ROLE)
    // -------------------------------------------------------------------------

    /// @inheritdoc IComplianceEngine
    function setMaxConcentrationBps(
        uint16 newBps,
        string calldata reason
    ) external override onlyRole(GOVERNANCE_ROLE) {
        if (newBps == 0 || newBps > BPS_DENOMINATOR) {
            revert InvalidConcentrationBps(newBps);
        }
        if (bytes(reason).length == 0) {
            revert EmptyReason();
        }

        uint16 oldBps = maxConcentrationBps;
        maxConcentrationBps = newBps;
        emit ConcentrationLimitUpdated(oldBps, newBps, reason, msg.sender, SafeCast.toUint64(block.timestamp));
    }

    /// @inheritdoc IComplianceEngine
    function setEnforceConcentrationOnMint(bool enforced) external override onlyRole(GOVERNANCE_ROLE) {
        enforceConcentrationOnMint = enforced;
        emit MintConcentrationPolicyUpdated(enforced, msg.sender, SafeCast.toUint64(block.timestamp));
    }

    /// @inheritdoc IComplianceEngine
    function setSystemExempt(
        address account,
        bool exempt,
        string calldata reason
    ) external override onlyRole(GOVERNANCE_ROLE) {
        if (account == address(0)) {
            revert InvalidAddress();
        }
        if (bytes(reason).length == 0) {
            revert EmptyReason();
        }

        _systemExempt[account] = exempt;
        emit SystemExemptionUpdated(account, exempt, reason, msg.sender, SafeCast.toUint64(block.timestamp));
    }

    /// @inheritdoc IComplianceEngine
    function setEscrowContract(
        address account,
        bool isEscrow,
        string calldata reason
    ) external override onlyRole(GOVERNANCE_ROLE) {
        if (account == address(0)) {
            revert InvalidAddress();
        }
        if (bytes(reason).length == 0) {
            revert EmptyReason();
        }

        bool prev = _escrowContract[account];
        _escrowContract[account] = isEscrow;
        if (isEscrow && !prev) {
            _escrowList.push(account);
            _escrowIndexPlusOne[account] = _escrowList.length;
        } else if (!isEscrow && prev) {
            uint256 idx = _escrowIndexPlusOne[account] - 1;
            uint256 lastIdx = _escrowList.length - 1;
            if (idx != lastIdx) {
                address moved = _escrowList[lastIdx];
                _escrowList[idx] = moved;
                _escrowIndexPlusOne[moved] = idx + 1;
            }
            _escrowList.pop();
            delete _escrowIndexPlusOne[account];
        }
        emit EscrowContractUpdated(account, isEscrow, reason, msg.sender, SafeCast.toUint64(block.timestamp));
    }

    // -------------------------------------------------------------------------
    // View Helpers
    // -------------------------------------------------------------------------

    /// @inheritdoc IComplianceEngine
    function isSystemExempt(address account) external view override returns (bool) {
        return _systemExempt[account];
    }

    /// @inheritdoc IComplianceEngine
    function isEscrowContract(address account) external view override returns (bool) {
        return _escrowContract[account];
    }

    // -------------------------------------------------------------------------
    // Internal Deterministic Core
    // -------------------------------------------------------------------------

    /// @dev Avalia todas as regras aplicáveis (0A..5) sem curto-circuito, populando `failureMask`,
    ///      `primaryCode` e todos os campos de diagnóstico e argumentos de Custom Errors.
    function _evaluate(
        address token,
        address from,
        address to,
        uint256 amount
    ) internal view returns (EvaluationContext memory ctx) {
        if (token == address(0)) {
            revert InvalidAddress();
        }

        bool isMint = (from == address(0));
        bool isBurn = (to == address(0));

        EvalRequest memory req = EvalRequest({
            token: token,
            from: from,
            to: to,
            amount: amount,
            nowTs: SafeCast.toUint64(block.timestamp),
            isMint: isMint,
            isBurn: isBurn,
            isSelfTransfer: (!isMint && !isBurn && from == to)
        });

        // Pré-regra 0A (Código 1 / 0x0001): Pausa Global
        if (IRegulatedToken(token).paused()) {
            ctx.diagnosis.failureMask |= uint16(1 << 0);
        }

        // Pré-regra 0B (Código 2 / 0x0002): Valor Nulo
        if (amount == 0) {
            ctx.diagnosis.failureMask |= uint16(1 << 1);
        }

        // Classificação da operação (isSystemExempt[to] estritamente separado de isEscrowContract[from])
        bool fromIsEscrow = (!isMint && _escrowContract[from]);
        bool toIsSystemExempt = (!isBurn && _systemExempt[to]);

        // Regras de Remetente (1A, 1B, 1C, 2A, 3)
        if (!isMint && !fromIsEscrow) {
            _evaluateSender(req, ctx);
        }

        // Regras de Destinatário (1D, 1E, 1F, 2B, 4)
        if (!isBurn && !toIsSystemExempt && !fromIsEscrow) {
            _evaluateRecipient(req, ctx);
        }

        // Regra 5 (Código 13 / 0x1000): Gancho de Prova de Lastro (somente em mint)
        if (isMint) {
            _evaluateReserveAttestation(req, ctx);
        }

        if (ctx.diagnosis.failureMask == 0) {
            ctx.diagnosis.allowed = true;
            ctx.diagnosis.primaryCode = 0;
        } else {
            ctx.diagnosis.allowed = false;
            ctx.diagnosis.primaryCode = _lowestCode(ctx.diagnosis.failureMask);
        }
    }

    function _evaluateSender(
        EvalRequest memory req,
        EvaluationContext memory ctx
    ) private view {
        IIdentityRegistry.IdentityRecord memory fromRec = identityRegistry.getIdentity(req.from);

        if (fromRec.status == IIdentityRegistry.IdentityStatus.NONE) {
            // 1A (Código 3 / 0x0004) — sem falso positivo de jurisdição 0
            ctx.diagnosis.failureMask |= uint16(1 << 2);
            return;
        }

        ctx.diagnosis.senderJurisdiction = fromRec.jurisdiction;

        if (fromRec.status == IIdentityRegistry.IdentityStatus.REVOKED) {
            // 1B (Código 4 / 0x0008)
            ctx.diagnosis.failureMask |= uint16(1 << 3);
        } else if (req.nowTs >= fromRec.kycExpiresAt) {
            // 1C (Código 5 / 0x0010)
            ctx.diagnosis.failureMask |= uint16(1 << 4);
            ctx.senderKycExpiresAt = fromRec.kycExpiresAt;
            ctx.diagnosis.kycExpiredSinceSeconds = req.nowTs - fromRec.kycExpiresAt;
        }

        // 2A (Código 9 / 0x0100)
        if (!identityRegistry.isJurisdictionAllowed(fromRec.jurisdiction)) {
            ctx.diagnosis.failureMask |= uint16(1 << 8);
        }

        // 3 (Código 11 / 0x0400)
        if (req.nowTs < fromRec.lockupUntil) {
            ctx.diagnosis.failureMask |= uint16(1 << 10);
            ctx.senderLockupUntil = fromRec.lockupUntil;
            ctx.diagnosis.lockupRemainingSeconds = fromRec.lockupUntil - req.nowTs;
        }
    }

    function _evaluateRecipient(
        EvalRequest memory req,
        EvaluationContext memory ctx
    ) private view {
        IIdentityRegistry.IdentityRecord memory toRec = identityRegistry.getIdentity(req.to);

        if (toRec.status == IIdentityRegistry.IdentityStatus.NONE) {
            // 1D (Código 6 / 0x0020) — sem falso positivo de jurisdição 0
            ctx.diagnosis.failureMask |= uint16(1 << 5);
        } else {
            ctx.diagnosis.recipientJurisdiction = toRec.jurisdiction;

            if (toRec.status == IIdentityRegistry.IdentityStatus.REVOKED) {
                // 1E (Código 7 / 0x0040)
                ctx.diagnosis.failureMask |= uint16(1 << 6);
            } else if (req.nowTs >= toRec.kycExpiresAt) {
                // 1F (Código 8 / 0x0080)
                ctx.diagnosis.failureMask |= uint16(1 << 7);
                ctx.recipientKycExpiresAt = toRec.kycExpiresAt;
                uint64 recipientExpiredSince = req.nowTs - toRec.kycExpiresAt;
                ctx.diagnosis.recipientKycExpiredSinceSeconds = recipientExpiredSince;
                // Preenche kycExpiredSinceSeconds com o do destinatário apenas se o remetente não expirou
                if ((ctx.diagnosis.failureMask & uint16(1 << 4)) == 0) {
                    ctx.diagnosis.kycExpiredSinceSeconds = recipientExpiredSince;
                }
            }

            // 2B (Código 10 / 0x0200)
            if (!identityRegistry.isJurisdictionAllowed(toRec.jurisdiction)) {
                ctx.diagnosis.failureMask |= uint16(1 << 9);
            }
        }

        // 4 (Código 12 / 0x0800): Limite de Concentração por Carteira (inclui saldo em escrow)
        if (!req.isSelfTransfer && (!req.isMint || enforceConcentrationOnMint)) {
            _evaluateConcentration(req, ctx);
        }
    }

    function _evaluateConcentration(
        EvalRequest memory req,
        EvaluationContext memory ctx
    ) private view {
        IRegulatedToken regToken = IRegulatedToken(req.token);
        uint256 currentSupply = regToken.totalSupply();
        uint256 currentBalance = regToken.balanceOf(req.to);
        uint256 escrowedBalance = _escrowedBalanceOf(req.token, req.to);
        uint256 effectiveBalance = currentBalance <= type(uint256).max - escrowedBalance
            ? (currentBalance + escrowedBalance)
            : type(uint256).max;

        uint256 maxBal;
        uint256 maxAllowed;

        if (req.isMint) {
            uint256 saturatedSupply = req.amount <= type(uint256).max - currentSupply
                ? (currentSupply + req.amount)
                : type(uint256).max;
            maxBal = Math.mulDiv(saturatedSupply, maxConcentrationBps, BPS_DENOMINATOR);
            maxAllowed = _computeMintMaxAllowed(currentSupply, effectiveBalance, maxConcentrationBps);
        } else {
            maxBal = Math.mulDiv(currentSupply, maxConcentrationBps, BPS_DENOMINATOR);
            maxAllowed = effectiveBalance < maxBal ? (maxBal - effectiveBalance) : 0;
        }

        uint256 projected = req.amount <= type(uint256).max - effectiveBalance
            ? (effectiveBalance + req.amount)
            : type(uint256).max;

        ctx.maxBalance = maxBal;
        ctx.projectedBalance = projected;
        ctx.diagnosis.maxAllowedAmount = maxAllowed;

        if (req.amount > maxAllowed) {
            ctx.diagnosis.failureMask |= uint16(1 << 11);
        }
    }

    function _escrowedBalanceOf(address token, address account) internal view returns (uint256 total) {
        uint256 len = _escrowList.length;
        for (uint256 i = 0; i < len; ++i) {
            address escrow = _escrowList[i];
            if (escrow.code.length == 0) {
                continue;
            }
            // Lista enxuta gerenciada por GOVERNANCE_ROLE (tipicamente 1 contrato SecondaryMarket) com try/catch seguro.
            // forge-lint: disable-next-line(calls-loop)
            try ISecondaryMarket(escrow).escrowedBalanceOf(token, account) returns (uint256 bal) {
                total = bal <= type(uint256).max - total ? (total + bal) : type(uint256).max;
            } catch {}
        }
    }

    /// @dev Resolve exatamente `B + x <= floor((S + x) * bps / D)` para `mint` com concentração ativa, sem overflow.
    function _computeMintMaxAllowed(
        uint256 currentSupply,
        uint256 effectiveBalance,
        uint16 bps
    ) private pure returns (uint256) {
        if (bps == BPS_DENOMINATOR) {
            return type(uint256).max;
        }

        uint256 denom = uint256(BPS_DENOMINATOR) - uint256(bps);
        if (
            currentSupply <= type(uint256).max / BPS_DENOMINATOR &&
            effectiveBalance <= type(uint256).max / BPS_DENOMINATOR
        ) {
            uint256 rhs = currentSupply * uint256(bps);
            uint256 lhs = effectiveBalance * uint256(BPS_DENOMINATOR);
            if (rhs <= lhs) {
                return 0;
            }
            return (rhs - lhs) / denom;
        }

        uint256 m0 = Math.mulDiv(currentSupply, bps, BPS_DENOMINATOR);
        if (effectiveBalance > m0) {
            return 0;
        }
        uint256 delta = m0 - effectiveBalance;
        uint256 r = mulmod(currentSupply, bps, BPS_DENOMINATOR);
        if (delta > Math.mulDiv(type(uint256).max, denom, BPS_DENOMINATOR)) {
            return type(uint256).max;
        }
        uint256 q = Math.mulDiv(delta, BPS_DENOMINATOR, denom);
        uint256 rem = mulmod(delta, BPS_DENOMINATOR, denom);
        uint256 carry = (rem + r) / denom;
        return q <= type(uint256).max - carry ? (q + carry) : type(uint256).max;
    }

    function _evaluateReserveAttestation(
        EvalRequest memory req,
        EvaluationContext memory ctx
    ) private view {
        IRegulatedToken regToken = IRegulatedToken(req.token);
        IReserveAttestation att = regToken.reserveAttestation();
        if (address(att) == address(0)) {
            return;
        }

        uint256 currentSupply = regToken.totalSupply();
        bool supplyOverflow = req.amount > type(uint256).max - currentSupply;
        uint256 requestedSupply = supplyOverflow ? type(uint256).max : (currentSupply + req.amount);
        if (supplyOverflow || !att.isReserveValid(req.token, requestedSupply)) {
            IReserveAttestation.ReserveReport memory report = att.getLatestAttestation(req.token);
            ctx.diagnosis.failureMask |= uint16(1 << 12);
            ctx.requestedSupply = requestedSupply;
            ctx.attestedReserve = report.attestedReserve;
            ctx.attestationValidUntil = report.validUntil;
        }
    }

    function _lowestCode(uint16 mask) private pure returns (uint8) {
        for (uint8 code = 1; code <= 13; ++code) {
            if ((mask & uint16(1 << (code - 1))) != 0) {
                return code;
            }
        }
        return 0;
    }
}
