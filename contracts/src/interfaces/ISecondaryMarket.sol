// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title ISecondaryMarket
/// @notice Mercado secundário fechado de câmbio fictício (ex.: EURt / USDt, 6 casas decimais) com
///         escrow, liquidação atômica (DvP), revalidação obrigatória de compliance no aceite e
///         cálculo auxiliar de penalidade proporcional e Alerta de Proteção ao Vendedor.
interface ISecondaryMarket {
    /// @notice Estados da máquina de estados de uma oferta de venda.
    enum OfferStatus {
        OPEN,      // 0: Aberta, ativos-base em escrow
        SETTLED,   // 1: Liquidada atomicamente (terminal)
        CANCELLED, // 2: Cancelada pelo vendedor (terminal)
        EXPIRED    // 3: Expirada por prazo (terminal)
    }

    /// @notice Estados de uma proposta de compra (Bid).
    enum BidStatus {
        OPEN,      // 0: Ativa, moeda de cotação + taxa do comprador em escrow
        ACCEPTED,  // 1: Vencedora e liquidada (terminal)
        CANCELLED, // 2: Cancelada pelo comprador (terminal)
        REJECTED,  // 3: Rejeitada pelo vendedor ou superada por outra proposta (terminal)
        EXPIRED    // 4: Expirada por prazo (terminal)
    }

    /// @notice Faixas do Alerta de Proteção ao Vendedor e Corredor Ganha-Ganha.
    enum PriceBand {
        ABAIXO_DO_PISO,       // 0: Alerta vermelho — resgatar direto com a estrutura rende mais
        CORREDOR_GANHA_GANHA, // 1: Selo verde — vendedor e comprador ganham simultaneamente
        ACIMA_DO_TETO         // 2: Aviso âmbar — emissão no mercado primário sai mais barata ao comprador
    }

    /// @notice Estrutura de uma oferta de venda no mercado secundário.
    struct Offer {
        uint256 offerId;
        address seller;
        address baseToken;  // ex.: EURt
        address quoteToken; // ex.: USDt
        uint256 baseAmount; // Quantidade em unidades atômicas (6 casas)
        uint256 minPrice;   // Preço bruto mínimo total em quoteToken (6 casas)
        uint64 createdAt;
        uint64 expiresAt;
        OfferStatus status;
    }

    /// @notice Estrutura de uma proposta de compra vinculada a uma oferta.
    struct Bid {
        uint256 bidId;
        uint256 offerId;
        address buyer;
        uint256 grossPrice;    // Preço bruto ofertado em quoteToken (6 casas)
        uint256 buyerFee;      // Taxa do comprador (0,50% = 50 bps) retida no escrow
        uint256 totalEscrowed; // grossPrice + buyerFee depositados pelo comprador
        uint64 createdAt;
        uint64 expiresAt;
        BidStatus status;
    }

    /// @notice Memória de cálculo econômica para exibição na UI e Alerta de Proteção ao Vendedor.
    struct ProposalEconomics {
        uint256 referenceValue;     // V_ref = (baseAmount * referencePricePerUnit) / 1e6
        uint16 earlyExitPenaltyBps; // Penalidade proporcional atual (0..500 bps)
        uint256 directRedemptionNet;// R_liq = V_ref - penalidade
        uint256 primaryTotalCost;   // C_primario = V_ref + 0,50%
        uint256 sellerFloorPrice;   // P_min = ceil(R_liq * 10_000 / (10_000 - sellerFeeBps))
        uint256 buyerCeilingPrice;  // P_max = floor(primaryTotalCost * 10_000 / (10_000 + buyerFeeBps)) (== V_ref quando buyerFeeBps == primaryFeeBps)
        uint256 sellerFee;          // Taxa do vendedor sobre proposedGrossTotal
        uint256 buyerFee;           // Taxa do comprador sobre proposedGrossTotal
        uint256 platformTotalFee;   // sellerFee + buyerFee
        uint256 sellerNetProceeds;  // proposedGrossTotal - sellerFee
        uint256 buyerTotalOutlay;   // proposedGrossTotal + buyerFee
        int256 sellerGainVsDirect;  // sellerNetProceeds - directRedemptionNet (negativo se abaixo do piso)
        int256 buyerGainVsPrimary;  // primaryTotalCost - buyerTotalOutlay (negativo se acima do teto)
        PriceBand priceBand;        // Classificação nas 3 faixas de proteção
        bool corridorOpen;          // true se sellerFloorPrice <= buyerCeilingPrice
    }

    // -------------------------------------------------------------------------
    // Custom Errors (Alinhados 1:1 com docs/02-matriz-decisoes.md e errorCatalog.ts)
    // -------------------------------------------------------------------------

    error OfferNotFound(uint256 offerId);
    error OfferNotOpen(uint256 offerId, OfferStatus currentStatus);
    error OfferExpired(uint256 offerId, uint64 expiresAt);
    error OfferNotYetExpired(uint256 offerId, uint64 expiresAt);
    error BidNotFound(uint256 bidId);
    error BidNotOpen(uint256 bidId, BidStatus currentStatus);
    error BidExpired(uint256 bidId, uint64 expiresAt);
    error BidMismatchOffer(uint256 bidId, uint256 expectedOfferId, uint256 actualOfferId);
    error SelfTradeNotAllowed(address account);
    error UnauthorizedMarketAction(address caller, address expected);
    error InvalidExpiration(uint64 expiresAt);
    error UnsupportedTokenPair(address baseToken, address quoteToken);
    error BidBelowMinPrice(uint256 bidPrice, uint256 minPrice);
    error InvalidFeeConfiguration(uint16 sellerFeeBps, uint16 buyerFeeBps, uint16 primaryFeeBps);
    error InvalidAddress();
    error ZeroAmount();

    // -------------------------------------------------------------------------
    // Events (Trilha Completa do Mercado Secundário)
    // -------------------------------------------------------------------------

    event OfferCreated(
        uint256 indexed offerId,
        address indexed seller,
        address baseToken,
        address quoteToken,
        uint256 baseAmount,
        uint256 minPrice,
        uint64 expiresAt
    );

    event OfferCancelled(uint256 indexed offerId, address indexed seller, uint64 timestamp);

    event OfferExpiredEvent(uint256 indexed offerId, address indexed seller, uint64 timestamp);

    event BidSubmitted(
        uint256 indexed bidId,
        uint256 indexed offerId,
        address indexed buyer,
        uint256 grossPrice,
        uint256 buyerFee,
        uint64 expiresAt
    );

    event BidCancelled(uint256 indexed bidId, uint256 indexed offerId, address indexed buyer, uint64 timestamp);

    event BidRejected(uint256 indexed bidId, uint256 indexed offerId, address indexed buyer, uint64 timestamp);

    event BidRefunded(
        uint256 indexed bidId,
        uint256 indexed offerId,
        address indexed buyer,
        uint256 amountRefunded,
        uint64 timestamp
    );

    event OfferSettled(
        uint256 indexed offerId,
        uint256 indexed bidId,
        address indexed seller,
        address buyer,
        uint256 baseAmount,
        uint256 grossPrice,
        uint256 sellerFee,
        uint256 buyerFee,
        uint64 timestamp
    );

    event FeeConfigUpdated(
        uint16 sellerFeeBps,
        uint16 buyerFeeBps,
        uint16 primaryFeeBps,
        address indexed feeCollector,
        address indexed updatedBy,
        uint64 timestamp
    );

    event PairAllowedUpdated(
        address indexed baseToken,
        address indexed quoteToken,
        bool allowed,
        address indexed updatedBy
    );

    // -------------------------------------------------------------------------
    // Offer & Bid Lifecycle
    // -------------------------------------------------------------------------

    /// @notice Cria uma oferta de venda e bloqueia `baseAmount` de `baseToken` em escrow.
    function createOffer(
        address baseToken,
        address quoteToken,
        uint256 baseAmount,
        uint256 minPrice,
        uint64 expiresAt
    ) external returns (uint256 offerId);

    /// @notice Cancela uma oferta aberta e devolve `baseAmount` ao vendedor.
    function cancelOffer(uint256 offerId) external;

    /// @notice Marca uma oferta vencida como EXPIRED e devolve `baseAmount` ao vendedor.
    function expireOffer(uint256 offerId) external;

    /// @notice Envia uma proposta de compra e bloqueia `grossPrice + buyerFee` em escrow.
    function submitBid(uint256 offerId, uint256 grossPrice, uint64 expiresAt) external returns (uint256 bidId);

    /// @notice Cancela uma proposta aberta do comprador e devolve `totalEscrowed`.
    function cancelBid(uint256 bidId) external;

    /// @notice Permite ao vendedor rejeitar explicitamente uma proposta aberta.
    function rejectBid(uint256 bidId) external;

    /// @notice Devolve `totalEscrowed` de uma proposta vencida, rejeitada ou vinculada a oferta já encerrada.
    function refundBid(uint256 bidId) external;

    /// @notice Aceita uma proposta e executa liquidação atômica (DvP) com revalidação obrigatória de compliance
    ///         de vendedor e comprador no instante do aceite. Protegida contra reentrância e liquidação dupla.
    function acceptBid(uint256 offerId, uint256 bidId) external;

    // -------------------------------------------------------------------------
    // Economic Helpers & Views
    // -------------------------------------------------------------------------

    /// @notice Calcula a penalidade proporcional linear em bps (500 bps com 150d restantes até 0 bps no vencimento).
    function calculateEarlyExitPenaltyBps(uint64 remainingSecondsToMaturity) external pure returns (uint16 penaltyBps);

    /// @notice Calcula toda a memória econômica e classifica a proposta nas 3 faixas de proteção ao vendedor.
    function evaluateProposalEconomics(
        uint256 baseAmount,
        uint256 referencePricePerUnit,
        uint256 proposedGrossTotal,
        uint64 remainingSecondsToMaturity
    ) external view returns (ProposalEconomics memory economics);

    function getOffer(uint256 offerId) external view returns (Offer memory);
    function getBid(uint256 bidId) external view returns (Bid memory);
    function isPairAllowed(address baseToken, address quoteToken) external view returns (bool);

    /// @notice Retorna o saldo total de `token` atualmente retido em escrow em nome de `account`.
    function escrowedBalanceOf(address token, address account) external view returns (uint256);

    function getFeeConfig()
        external
        view
        returns (uint16 sellerFeeBps, uint16 buyerFeeBps, uint16 primaryFeeBps, address feeCollector);

    // -------------------------------------------------------------------------
    // Governance Configuration (GOVERNANCE_ROLE)
    // -------------------------------------------------------------------------

    function setFeeConfig(
        uint16 sellerFeeBps,
        uint16 buyerFeeBps,
        uint16 primaryFeeBps,
        address feeCollector
    ) external;

    function setPairAllowed(address baseToken, address quoteToken, bool allowed) external;
}
