// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {SecondaryMarket} from "../../src/SecondaryMarket.sol";
import {ISecondaryMarket} from "../../src/interfaces/ISecondaryMarket.sol";

/// @title EconomicsFuzzTest
/// @notice Testes stateless fuzzing (Fase 5) para o modelo econômico do `SecondaryMarket`:
///         1) Limites e monotonicidade da penalidade proporcional de saída antecipada (`calculateEarlyExitPenaltyBps`);
///         2) Conservação contábil de taxas, consistência do Corredor Ganha-Ganha e precedência de proteção ao vendedor (`evaluateProposalEconomics`).
contract EconomicsFuzzTest is Test {
    address internal admin = makeAddr("admin");
    address internal governance = makeAddr("governance");
    address internal feeCollector = makeAddr("feeCollector");

    SecondaryMarket internal market;

    struct EconomicsFuzzInput {
        uint256 rawBaseAmount;
        uint256 rawRefPrice;
        uint256 rawGrossTotal;
        uint8 priceMode;
        uint64 rawRemainingSeconds;
        uint16 rawSellerFeeBps;
        uint16 rawBuyerFeeBps;
        uint16 rawPrimaryFeeBps;
    }

    function setUp() public {
        market = new SecondaryMarket(1 days, admin, governance, feeCollector, 50, 50, 50);
    }

    // -------------------------------------------------------------------------
    // Fuzz 1: Limites (0..500 bps), clamp em 150 dias e monotonicidade
    // -------------------------------------------------------------------------

    function testFuzz_PenaltyBoundsAndMonotonicity(uint64 rawT1, uint64 rawT2) public view {
        uint64 t1 = uint64(bound(rawT1, 0, 365 days));
        uint64 t2 = uint64(bound(rawT2, 0, 365 days));
        if (t1 > t2) {
            (t1, t2) = (t2, t1);
        }

        uint16 p1 = market.calculateEarlyExitPenaltyBps(t1);
        uint16 p2 = market.calculateEarlyExitPenaltyBps(t2);

        // Limites absolutos
        assertLe(p1, 500, "penalty p1 must never exceed 500 bps");
        assertLe(p2, 500, "penalty p2 must never exceed 500 bps");

        // Fronteiras exatas
        assertEq(market.calculateEarlyExitPenaltyBps(0), 0, "remaining == 0 must yield 0 bps");
        assertEq(market.calculateEarlyExitPenaltyBps(150 days), 500, "remaining == 150d must yield 500 bps");
        assertEq(market.calculateEarlyExitPenaltyBps(type(uint64).max), 500, "max uint64 must clamp at 500 bps");

        if (t1 == 0) {
            assertEq(p1, 0, "t1 == 0 => penalty == 0");
        }
        if (t1 >= 150 days) {
            assertEq(p1, 500, "t1 >= 150 days => penalty == 500");
        }
        if (t2 >= 150 days) {
            assertEq(p2, 500, "t2 >= 150 days => penalty == 500");
        }

        // Monotonicidade não-decrescente: t1 <= t2 => penalty(t1) <= penalty(t2)
        assertLe(p1, p2, "penalty must be monotonically non-decreasing with remainingSeconds");
    }

    // -------------------------------------------------------------------------
    // Fuzz 2: Contabilidade exata, Corredor Ganha-Ganha e precedência do Piso
    // -------------------------------------------------------------------------

    function testFuzz_EconomicsAccountingAndCorridorInvariants(EconomicsFuzzInput calldata input) public {
        uint256 baseAmount = bound(input.rawBaseAmount, 1, 1e15);
        uint256 refPrice = bound(input.rawRefPrice, 1, 1e12);
        uint64 remainingSeconds = uint64(bound(input.rawRemainingSeconds, 0, 365 days));
        uint16 sellerFeeBps = uint16(bound(input.rawSellerFeeBps, 0, 1_000));
        uint16 buyerFeeBps = uint16(bound(input.rawBuyerFeeBps, 0, 1_000));
        uint16 primaryFeeBps = uint16(bound(input.rawPrimaryFeeBps, 0, 1_000));

        // Distribui proposedGrossTotal em 3 regimes (amplo, próximo ao valor de referência e micro-valores)
        // mantendo sempre o domínio [1..1e18] para cobrir todas as 3 faixas de PriceBand.
        uint256 proposedGrossTotal = _chooseGrossTotal(
            baseAmount,
            refPrice,
            input.rawGrossTotal,
            input.priceMode
        );

        vm.prank(governance);
        market.setFeeConfig(sellerFeeBps, buyerFeeBps, primaryFeeBps, feeCollector);

        ISecondaryMarket.ProposalEconomics memory e = market.evaluateProposalEconomics(
            baseAmount,
            refPrice,
            proposedGrossTotal,
            remainingSeconds
        );

        // 1. Conservação contábil exata das taxas e fluxos líquidos
        assertEq(e.sellerNetProceeds + e.sellerFee, proposedGrossTotal, "sellerNet + sellerFee != grossTotal");
        assertEq(e.buyerTotalOutlay - e.buyerFee, proposedGrossTotal, "buyerOutlay - buyerFee != grossTotal");
        assertEq(e.platformTotalFee, e.sellerFee + e.buyerFee, "platformTotalFee != sellerFee + buyerFee");

        // 2. Consistência da penalidade e do flag corridorOpen
        assertLe(e.earlyExitPenaltyBps, 500, "earlyExitPenaltyBps out of bounds");
        assertEq(e.corridorOpen, e.sellerFloorPrice <= e.buyerCeilingPrice, "corridorOpen definition mismatch");

        // 3. Invariante do Selo Verde (CORREDOR_GANHA_GANHA)
        if (e.priceBand == ISecondaryMarket.PriceBand.CORREDOR_GANHA_GANHA) {
            assertTrue(e.corridorOpen, "CORREDOR_GANHA_GANHA requires corridorOpen == true");
            assertGe(e.sellerGainVsDirect, 0, "CORREDOR_GANHA_GANHA requires sellerGainVsDirect >= 0");
            assertGe(e.buyerGainVsPrimary, 0, "CORREDOR_GANHA_GANHA requires buyerGainVsPrimary >= 0");
            assertGe(proposedGrossTotal, e.sellerFloorPrice, "CORREDOR_GANHA_GANHA requires grossTotal >= floor");
            assertLe(proposedGrossTotal, e.buyerCeilingPrice, "CORREDOR_GANHA_GANHA requires grossTotal <= ceiling");
        }

        // 4. Corredor invertido/fechado jamais exibe selo verde
        if (!e.corridorOpen) {
            assertTrue(
                e.priceBand != ISecondaryMarket.PriceBand.CORREDOR_GANHA_GANHA,
                "inverted corridor must never classify as CORREDOR_GANHA_GANHA"
            );
        }

        // 5. Precedência absoluta de proteção ao vendedor
        if (proposedGrossTotal < e.sellerFloorPrice) {
            assertEq(
                uint8(e.priceBand),
                uint8(ISecondaryMarket.PriceBand.ABAIXO_DO_PISO),
                "proposedGrossTotal < sellerFloorPrice must always be ABAIXO_DO_PISO"
            );
        }
    }

    function _chooseGrossTotal(
        uint256 baseAmount,
        uint256 refPrice,
        uint256 rawGrossTotal,
        uint8 priceMode
    ) internal pure returns (uint256) {
        uint8 m = priceMode % 3;
        if (m == 0) {
            return bound(rawGrossTotal, 1, 1e18);
        }
        if (m == 1) {
            uint256 vRef = Math.mulDiv(baseAmount, refPrice, 1e6);
            if (vRef >= 10 && vRef <= 9e17) {
                uint256 lo = (vRef * 85) / 100;
                if (lo == 0) lo = 1;
                uint256 hi = (vRef * 115) / 100;
                if (hi > 1e18) hi = 1e18;
                if (hi < lo) hi = lo;
                return bound(rawGrossTotal, lo, hi);
            }
            return bound(rawGrossTotal, 1, 1e18);
        }
        return bound(rawGrossTotal, 1, 1_000_000);
    }
}
