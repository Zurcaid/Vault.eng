// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessControlDefaultAdminRules} from "@openzeppelin/contracts/access/extensions/AccessControlDefaultAdminRules.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";

import {IRegulatedToken} from "./interfaces/IRegulatedToken.sol";
import {ISecondaryMarket} from "./interfaces/ISecondaryMarket.sol";

/// @title SecondaryMarket
/// @notice Mercado secundário fechado de câmbio fictício (ex.: EURt / USDt, 6 casas decimais) com
///         escrow, liquidação atômica (DvP), revalidação bilateral dinâmica de compliance no aceite,
///         prevenção de saque/liquidação duplos e cálculo auxiliar de penalidade proporcional e
///         Alerta de Proteção ao Vendedor.
/// @dev Alinhado 1:1 com `ISecondaryMarket.sol`, `docs/03-modelo-economico.md` e `shared/errorCatalog.ts`.
contract SecondaryMarket is AccessControlDefaultAdminRules, ReentrancyGuard, ISecondaryMarket {
    using SafeERC20 for IERC20;

    /// @notice Papel de governança responsável por taxas, coletor de taxas e pares autorizados.
    bytes32 public constant GOVERNANCE_ROLE = keccak256("GOVERNANCE_ROLE");

    /// @notice Denominador padrão em basis points (10.000 = 100,00%).
    uint16 public constant BPS_DENOMINATOR = 10_000;

    /// @notice Teto de segurança de 10% por taxa para impedir divisão por zero em `10_000 - sellerFeeBps`.
    uint16 public constant MAX_FEE_BPS = 1_000;

    /// @notice Penalidade máxima de resgate antecipado direto no Dia 30 (5,00% = 500 bps).
    uint16 public constant MAX_PENALTY_BPS = 500;

    /// @notice Janela total de saída antecipada entre o Dia 30 e o Dia 180 (150 dias = 12.960.000 s).
    uint64 public constant EARLY_EXIT_WINDOW = 150 days;

    /// @notice Escala decimal dos tokens regulados (6 casas decimais = 1e6).
    uint256 public constant TOKEN_SCALE = 1e6;

    uint16 private _sellerFeeBps;
    uint16 private _buyerFeeBps;
    uint16 private _primaryFeeBps;
    address private _feeCollector;

    uint256 private _nextOfferId = 1;
    uint256 private _nextBidId = 1;

    mapping(uint256 => Offer) private _offers;
    mapping(uint256 => Bid) private _bids;
    mapping(uint256 => bool) private _bidRefunded;
    mapping(address => mapping(address => bool)) private _allowedPairs;
    mapping(address => mapping(address => uint256)) private _escrowedBalance;

    /// @notice Inicializa o mercado secundário com papéis segregados, admin em 2 etapas e parâmetros iniciais de spread.
    /// @param initialAdminDelay Atraso em segundos exigido para transferência de `DEFAULT_ADMIN_ROLE`.
    /// @param admin Titular inicial de `DEFAULT_ADMIN_ROLE`.
    /// @param governance Titular de `GOVERNANCE_ROLE` (ex.: `ProtocolTimelock`).
    /// @param initialFeeCollector Endereço receptor das taxas de spread (ex.: tesouraria).
    /// @param initialSellerFeeBps Taxa do vendedor em bps (padrão: 50 = 0,50%).
    /// @param initialBuyerFeeBps Taxa do comprador em bps (padrão: 50 = 0,50%).
    /// @param initialPrimaryFeeBps Taxa de referência do mercado primário em bps (padrão: 50 = 0,50%).
    constructor(
        uint48 initialAdminDelay,
        address admin,
        address governance,
        address initialFeeCollector,
        uint16 initialSellerFeeBps,
        uint16 initialBuyerFeeBps,
        uint16 initialPrimaryFeeBps
    ) AccessControlDefaultAdminRules(initialAdminDelay, admin) {
        if (governance == address(0) || initialFeeCollector == address(0)) {
            revert InvalidAddress();
        }
        if (
            initialSellerFeeBps > MAX_FEE_BPS ||
            initialBuyerFeeBps > MAX_FEE_BPS ||
            initialPrimaryFeeBps > MAX_FEE_BPS
        ) {
            revert InvalidFeeConfiguration(
                initialSellerFeeBps,
                initialBuyerFeeBps,
                initialPrimaryFeeBps
            );
        }

        _grantRole(GOVERNANCE_ROLE, governance);

        _sellerFeeBps = initialSellerFeeBps;
        _buyerFeeBps = initialBuyerFeeBps;
        _primaryFeeBps = initialPrimaryFeeBps;
        _feeCollector = initialFeeCollector;

        emit FeeConfigUpdated(
            initialSellerFeeBps,
            initialBuyerFeeBps,
            initialPrimaryFeeBps,
            initialFeeCollector,
            msg.sender,
            SafeCast.toUint64(block.timestamp)
        );
    }

    // -------------------------------------------------------------------------
    // Offer Lifecycle
    // -------------------------------------------------------------------------

    /// @inheritdoc ISecondaryMarket
    function createOffer(
        address baseToken,
        address quoteToken,
        uint256 baseAmount,
        uint256 minPrice,
        uint64 expiresAt
    ) external override nonReentrant returns (uint256 offerId) {
        if (baseToken == quoteToken || !_allowedPairs[baseToken][quoteToken]) {
            revert UnsupportedTokenPair(baseToken, quoteToken);
        }
        if (baseAmount == 0) {
            revert ZeroAmount();
        }
        uint64 nowTs = SafeCast.toUint64(block.timestamp);
        if (expiresAt <= nowTs) {
            revert InvalidExpiration(expiresAt);
        }

        offerId = _nextOfferId++;
        _offers[offerId] = Offer({
            offerId: offerId,
            seller: msg.sender,
            baseToken: baseToken,
            quoteToken: quoteToken,
            baseAmount: baseAmount,
            minPrice: minPrice,
            createdAt: nowTs,
            expiresAt: expiresAt,
            status: OfferStatus.OPEN
        });
        _escrowedBalance[baseToken][msg.sender] += baseAmount;

        IERC20(baseToken).safeTransferFrom(msg.sender, address(this), baseAmount);

        emit OfferCreated(offerId, msg.sender, baseToken, quoteToken, baseAmount, minPrice, expiresAt);
    }

    /// @inheritdoc ISecondaryMarket
    function cancelOffer(uint256 offerId) external override nonReentrant {
        Offer storage offer = _offers[offerId];
        if (offer.offerId == 0) {
            revert OfferNotFound(offerId);
        }
        if (offer.status != OfferStatus.OPEN) {
            revert OfferNotOpen(offerId, offer.status);
        }
        if (msg.sender != offer.seller) {
            revert UnauthorizedMarketAction(msg.sender, offer.seller);
        }

        offer.status = OfferStatus.CANCELLED;
        _escrowedBalance[offer.baseToken][offer.seller] -= offer.baseAmount;

        IERC20(offer.baseToken).safeTransfer(offer.seller, offer.baseAmount);

        emit OfferCancelled(offerId, offer.seller, SafeCast.toUint64(block.timestamp));
    }

    /// @inheritdoc ISecondaryMarket
    function expireOffer(uint256 offerId) external override nonReentrant {
        Offer storage offer = _offers[offerId];
        if (offer.offerId == 0) {
            revert OfferNotFound(offerId);
        }
        if (offer.status != OfferStatus.OPEN) {
            revert OfferNotOpen(offerId, offer.status);
        }
        uint64 nowTs = SafeCast.toUint64(block.timestamp);
        if (nowTs < offer.expiresAt) {
            revert OfferNotYetExpired(offerId, offer.expiresAt);
        }

        offer.status = OfferStatus.EXPIRED;
        _escrowedBalance[offer.baseToken][offer.seller] -= offer.baseAmount;

        IERC20(offer.baseToken).safeTransfer(offer.seller, offer.baseAmount);

        emit OfferExpiredEvent(offerId, offer.seller, nowTs);
    }

    // -------------------------------------------------------------------------
    // Bid Lifecycle & Double-Refund Prevention
    // -------------------------------------------------------------------------

    /// @inheritdoc ISecondaryMarket
    function submitBid(
        uint256 offerId,
        uint256 grossPrice,
        uint64 expiresAt
    ) external override nonReentrant returns (uint256 bidId) {
        Offer storage offer = _offers[offerId];
        if (offer.offerId == 0) {
            revert OfferNotFound(offerId);
        }
        if (offer.status != OfferStatus.OPEN) {
            revert OfferNotOpen(offerId, offer.status);
        }
        if (!_allowedPairs[offer.baseToken][offer.quoteToken]) {
            revert UnsupportedTokenPair(offer.baseToken, offer.quoteToken);
        }
        uint64 nowTs = SafeCast.toUint64(block.timestamp);
        if (nowTs >= offer.expiresAt) {
            revert OfferExpired(offerId, offer.expiresAt);
        }
        if (msg.sender == offer.seller) {
            revert SelfTradeNotAllowed(msg.sender);
        }
        if (grossPrice == 0) {
            revert ZeroAmount();
        }
        if (grossPrice < offer.minPrice) {
            revert BidBelowMinPrice(grossPrice, offer.minPrice);
        }
        if (expiresAt <= nowTs) {
            revert InvalidExpiration(expiresAt);
        }

        uint256 buyerFee = (grossPrice * _buyerFeeBps) / BPS_DENOMINATOR;
        uint256 totalEscrowed = grossPrice + buyerFee;

        bidId = _nextBidId++;
        _bids[bidId] = Bid({
            bidId: bidId,
            offerId: offerId,
            buyer: msg.sender,
            grossPrice: grossPrice,
            buyerFee: buyerFee,
            totalEscrowed: totalEscrowed,
            createdAt: nowTs,
            expiresAt: expiresAt,
            status: BidStatus.OPEN
        });
        _escrowedBalance[offer.quoteToken][msg.sender] += totalEscrowed;

        IERC20(offer.quoteToken).safeTransferFrom(msg.sender, address(this), totalEscrowed);

        emit BidSubmitted(bidId, offerId, msg.sender, grossPrice, buyerFee, expiresAt);
    }

    /// @inheritdoc ISecondaryMarket
    function cancelBid(uint256 bidId) external override nonReentrant {
        Bid storage bid = _bids[bidId];
        if (bid.bidId == 0) {
            revert BidNotFound(bidId);
        }
        if (bid.status != BidStatus.OPEN || _bidRefunded[bidId]) {
            revert BidNotOpen(bidId, bid.status);
        }
        if (msg.sender != bid.buyer) {
            revert UnauthorizedMarketAction(msg.sender, bid.buyer);
        }

        Offer storage offer = _offers[bid.offerId];
        bid.status = BidStatus.CANCELLED;
        _bidRefunded[bidId] = true;
        _escrowedBalance[offer.quoteToken][bid.buyer] -= bid.totalEscrowed;

        IERC20(offer.quoteToken).safeTransfer(bid.buyer, bid.totalEscrowed);

        uint64 nowTs = SafeCast.toUint64(block.timestamp);
        emit BidCancelled(bidId, bid.offerId, bid.buyer, nowTs);
        emit BidRefunded(bidId, bid.offerId, bid.buyer, bid.totalEscrowed, nowTs);
    }

    /// @inheritdoc ISecondaryMarket
    function rejectBid(uint256 bidId) external override nonReentrant {
        Bid storage bid = _bids[bidId];
        if (bid.bidId == 0) {
            revert BidNotFound(bidId);
        }
        if (bid.status != BidStatus.OPEN) {
            revert BidNotOpen(bidId, bid.status);
        }

        Offer storage offer = _offers[bid.offerId];
        if (msg.sender != offer.seller) {
            revert UnauthorizedMarketAction(msg.sender, offer.seller);
        }

        bid.status = BidStatus.REJECTED;

        emit BidRejected(bidId, bid.offerId, bid.buyer, SafeCast.toUint64(block.timestamp));
    }

    /// @inheritdoc ISecondaryMarket
    function refundBid(uint256 bidId) external override nonReentrant {
        Bid storage bid = _bids[bidId];
        if (bid.bidId == 0) {
            revert BidNotFound(bidId);
        }
        if (_bidRefunded[bidId] || bid.status == BidStatus.ACCEPTED || bid.status == BidStatus.CANCELLED) {
            revert BidNotOpen(bidId, bid.status);
        }

        Offer storage offer = _offers[bid.offerId];
        uint64 nowTs = SafeCast.toUint64(block.timestamp);

        if (bid.status == BidStatus.OPEN) {
            if (nowTs >= bid.expiresAt) {
                bid.status = BidStatus.EXPIRED;
            } else if (offer.status != OfferStatus.OPEN || nowTs >= offer.expiresAt) {
                bid.status = BidStatus.REJECTED;
            } else {
                revert BidNotOpen(bidId, bid.status);
            }
        }
        // Caso bid.status == BidStatus.REJECTED (ou EXPIRED ainda não reembolsado): mantém o estado atual.

        _bidRefunded[bidId] = true;
        _escrowedBalance[offer.quoteToken][bid.buyer] -= bid.totalEscrowed;

        IERC20(offer.quoteToken).safeTransfer(bid.buyer, bid.totalEscrowed);

        emit BidRefunded(bidId, bid.offerId, bid.buyer, bid.totalEscrowed, nowTs);
    }

    // -------------------------------------------------------------------------
    // Atomic DvP Settlement with Dynamic Bilateral Compliance Revalidation
    // -------------------------------------------------------------------------

    /// @inheritdoc ISecondaryMarket
    function acceptBid(uint256 offerId, uint256 bidId) external override nonReentrant {
        Offer storage offer = _offers[offerId];
        if (offer.offerId == 0) {
            revert OfferNotFound(offerId);
        }
        if (offer.status != OfferStatus.OPEN) {
            revert OfferNotOpen(offerId, offer.status);
        }
        if (!_allowedPairs[offer.baseToken][offer.quoteToken]) {
            revert UnsupportedTokenPair(offer.baseToken, offer.quoteToken);
        }
        uint64 nowTs = SafeCast.toUint64(block.timestamp);
        if (nowTs >= offer.expiresAt) {
            revert OfferExpired(offerId, offer.expiresAt);
        }
        if (msg.sender != offer.seller) {
            revert UnauthorizedMarketAction(msg.sender, offer.seller);
        }

        Bid storage bid = _bids[bidId];
        if (bid.bidId == 0) {
            revert BidNotFound(bidId);
        }
        if (bid.offerId != offerId) {
            revert BidMismatchOffer(bidId, offerId, bid.offerId);
        }
        if (bid.status != BidStatus.OPEN || _bidRefunded[bidId]) {
            revert BidNotOpen(bidId, bid.status);
        }
        if (nowTs >= bid.expiresAt) {
            revert BidExpired(bidId, bid.expiresAt);
        }

        uint256 sellerFee = (bid.grossPrice * _sellerFeeBps) / BPS_DENOMINATOR;
        uint256 sellerNet = bid.grossPrice - sellerFee;
        uint256 buyerFee = bid.buyerFee;
        uint256 platformFee = sellerFee + buyerFee;

        // Revalidação bilateral dinâmica consultando sempre o motor ativo de cada token
        IRegulatedToken(offer.baseToken).complianceEngine().validateTransfer(
            offer.baseToken,
            offer.seller,
            bid.buyer,
            offer.baseAmount
        );
        IRegulatedToken(offer.quoteToken).complianceEngine().validateTransfer(
            offer.quoteToken,
            bid.buyer,
            offer.seller,
            sellerNet
        );

        // Effects (antes de qualquer interação externa — impede liquidação dupla e reentrância)
        offer.status = OfferStatus.SETTLED;
        bid.status = BidStatus.ACCEPTED;
        _bidRefunded[bidId] = true;
        _escrowedBalance[offer.baseToken][offer.seller] -= offer.baseAmount;
        _escrowedBalance[offer.quoteToken][bid.buyer] -= bid.totalEscrowed;

        // Interactions (DvP atômico: sellerNet + platformFee == bid.totalEscrowed)
        IERC20(offer.baseToken).safeTransfer(bid.buyer, offer.baseAmount);
        IERC20(offer.quoteToken).safeTransfer(offer.seller, sellerNet);
        if (platformFee > 0) {
            IERC20(offer.quoteToken).safeTransfer(_feeCollector, platformFee);
        }

        emit OfferSettled(
            offerId,
            bidId,
            offer.seller,
            bid.buyer,
            offer.baseAmount,
            bid.grossPrice,
            sellerFee,
            buyerFee,
            nowTs
        );
    }

    // -------------------------------------------------------------------------
    // Economic Helpers & Views
    // -------------------------------------------------------------------------

    /// @inheritdoc ISecondaryMarket
    function calculateEarlyExitPenaltyBps(
        uint64 remainingSecondsToMaturity
    ) public pure override returns (uint16 penaltyBps) {
        uint64 capped = remainingSecondsToMaturity > EARLY_EXIT_WINDOW
            ? EARLY_EXIT_WINDOW
            : remainingSecondsToMaturity;
        return SafeCast.toUint16(
            (uint256(MAX_PENALTY_BPS) * uint256(capped)) / uint256(EARLY_EXIT_WINDOW)
        );
    }

    /// @inheritdoc ISecondaryMarket
    function evaluateProposalEconomics(
        uint256 baseAmount,
        uint256 referencePricePerUnit,
        uint256 proposedGrossTotal,
        uint64 remainingSecondsToMaturity
    ) external view override returns (ProposalEconomics memory e) {
        if (baseAmount == 0 || referencePricePerUnit == 0 || proposedGrossTotal == 0) {
            revert ZeroAmount();
        }

        e.referenceValue = Math.mulDiv(baseAmount, referencePricePerUnit, TOKEN_SCALE);
        e.earlyExitPenaltyBps = calculateEarlyExitPenaltyBps(remainingSecondsToMaturity);

        uint256 penaltyAmount = Math.mulDiv(e.referenceValue, e.earlyExitPenaltyBps, BPS_DENOMINATOR);
        e.directRedemptionNet = e.referenceValue - penaltyAmount;

        e.primaryTotalCost = e.referenceValue + Math.mulDiv(e.referenceValue, _primaryFeeBps, BPS_DENOMINATOR);

        uint256 denom = uint256(BPS_DENOMINATOR) - uint256(_sellerFeeBps);
        e.sellerFloorPrice = Math.mulDiv(e.directRedemptionNet, BPS_DENOMINATOR, denom, Math.Rounding.Ceil);

        e.buyerCeilingPrice = Math.mulDiv(
            e.primaryTotalCost,
            BPS_DENOMINATOR,
            uint256(BPS_DENOMINATOR) + uint256(_buyerFeeBps),
            Math.Rounding.Floor
        );

        e.sellerFee = Math.mulDiv(proposedGrossTotal, _sellerFeeBps, BPS_DENOMINATOR);
        e.buyerFee = Math.mulDiv(proposedGrossTotal, _buyerFeeBps, BPS_DENOMINATOR);
        e.platformTotalFee = e.sellerFee + e.buyerFee;

        e.sellerNetProceeds = proposedGrossTotal - e.sellerFee;
        e.buyerTotalOutlay = proposedGrossTotal + e.buyerFee;

        e.sellerGainVsDirect =
            SafeCast.toInt256(e.sellerNetProceeds) - SafeCast.toInt256(e.directRedemptionNet);
        e.buyerGainVsPrimary =
            SafeCast.toInt256(e.primaryTotalCost) - SafeCast.toInt256(e.buyerTotalOutlay);

        e.corridorOpen = e.sellerFloorPrice <= e.buyerCeilingPrice;

        if (proposedGrossTotal < e.sellerFloorPrice || e.sellerNetProceeds < e.directRedemptionNet) {
            e.priceBand = PriceBand.ABAIXO_DO_PISO;
        } else if (proposedGrossTotal > e.buyerCeilingPrice || e.buyerTotalOutlay > e.primaryTotalCost) {
            e.priceBand = PriceBand.ACIMA_DO_TETO;
        } else {
            e.priceBand = PriceBand.CORREDOR_GANHA_GANHA;
        }
    }

    /// @inheritdoc ISecondaryMarket
    function getOffer(uint256 offerId) external view override returns (Offer memory) {
        return _offers[offerId];
    }

    /// @inheritdoc ISecondaryMarket
    function getBid(uint256 bidId) external view override returns (Bid memory) {
        return _bids[bidId];
    }

    /// @inheritdoc ISecondaryMarket
    function isPairAllowed(address baseToken, address quoteToken) external view override returns (bool) {
        return _allowedPairs[baseToken][quoteToken];
    }

    /// @inheritdoc ISecondaryMarket
    function escrowedBalanceOf(address token, address account) external view override returns (uint256) {
        return _escrowedBalance[token][account];
    }

    /// @inheritdoc ISecondaryMarket
    function getFeeConfig()
        external
        view
        override
        returns (uint16 sellerFeeBps, uint16 buyerFeeBps, uint16 primaryFeeBps, address feeCollector)
    {
        return (_sellerFeeBps, _buyerFeeBps, _primaryFeeBps, _feeCollector);
    }

    // -------------------------------------------------------------------------
    // Governance Configuration (GOVERNANCE_ROLE)
    // -------------------------------------------------------------------------

    /// @inheritdoc ISecondaryMarket
    function setFeeConfig(
        uint16 sellerFeeBps,
        uint16 buyerFeeBps,
        uint16 primaryFeeBps,
        address feeCollector
    ) external override onlyRole(GOVERNANCE_ROLE) {
        if (feeCollector == address(0)) {
            revert InvalidAddress();
        }
        if (
            sellerFeeBps > MAX_FEE_BPS ||
            buyerFeeBps > MAX_FEE_BPS ||
            primaryFeeBps > MAX_FEE_BPS
        ) {
            revert InvalidFeeConfiguration(sellerFeeBps, buyerFeeBps, primaryFeeBps);
        }

        _sellerFeeBps = sellerFeeBps;
        _buyerFeeBps = buyerFeeBps;
        _primaryFeeBps = primaryFeeBps;
        _feeCollector = feeCollector;

        emit FeeConfigUpdated(
            sellerFeeBps,
            buyerFeeBps,
            primaryFeeBps,
            feeCollector,
            msg.sender,
            SafeCast.toUint64(block.timestamp)
        );
    }

    /// @inheritdoc ISecondaryMarket
    function setPairAllowed(
        address baseToken,
        address quoteToken,
        bool allowed
    ) external override onlyRole(GOVERNANCE_ROLE) {
        if (baseToken == address(0) || quoteToken == address(0)) {
            revert InvalidAddress();
        }
        if (baseToken == quoteToken) {
            revert UnsupportedTokenPair(baseToken, quoteToken);
        }

        _allowedPairs[baseToken][quoteToken] = allowed;

        emit PairAllowedUpdated(baseToken, quoteToken, allowed, msg.sender);
    }
}
