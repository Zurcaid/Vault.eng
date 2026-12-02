// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console2} from "forge-std/console2.sol";
import {IComplianceEngine} from "../src/interfaces/IComplianceEngine.sol";
import {ISecondaryMarket} from "../src/interfaces/ISecondaryMarket.sol";
import {ComplianceEngine} from "../src/ComplianceEngine.sol";
import {RegulatedToken} from "../src/RegulatedToken.sol";
import {SecondaryMarket} from "../src/SecondaryMarket.sol";
import {ProtocolScriptBase} from "./ProtocolScriptBase.sol";
import {TestWallets} from "./TestWallets.sol";

/// @title GenerateProofs
/// @notice Executa na rede alvo (Anvil, Base Sepolia ou Ethereum Sepolia) as 4 provas on-chain
///         bem-sucedidas e auditáveis da Fase 6:
///         - Prova 1: Transferência P2P aprovada (`W1 -> W2`, `10,000000 EURt`).
///         - Prova 2: Trilha de auditoria persistente (`auditTransferAttempt` cenário M1 `W6 -> W8`, `500 EURt`,
///           `primaryCode = 11`, `failureMask = 0x0C00`), emitindo `TransferAttemptBlocked`.
///         - Prova 3: Liquidação completa DvP no `SecondaryMarket` (`30,000000 EURt` @ `32,340000 USDt`,
///           `sellerNet = 32,178300 USDt`, `platformFee = 0,323400 USDt`).
///         - Prova 4: Oferta aberta (`20,000000 EURt`) + proposta aberta (`21,500000 USDt`) para demo na UI.
/// @dev Grava evidências estruturadas em `contracts/deployments/<chainId>.proofs.json`.
contract GenerateProofs is ProtocolScriptBase {
    uint256 internal constant SCALE = TestWallets.TOKEN_SCALE; // 1_000_000

    // Prova 1: P2P aprovado
    uint256 internal constant P2P_AMOUNT = 10 * SCALE; // 10,000000 EURt

    // Prova 2: Auditoria M1 (W6 em carência -> W8 teto de concentração)
    uint256 internal constant AUDIT_M1_AMOUNT = 500 * SCALE; // 500,000000 EURt
    uint8 internal constant EXPECTED_M1_PRIMARY_CODE = 11; // SENDER_LOCKUP_ACTIVE
    uint16 internal constant EXPECTED_M1_FAILURE_MASK = 0x0C00; // bits 10 (carência) + 11 (concentração)

    // Prova 3: Liquidação DvP oficial (docs/03-modelo-economico.md)
    uint256 internal constant DVP_BASE_AMOUNT = 30 * SCALE; // 30,000000 EURt
    uint256 internal constant DVP_MIN_PRICE = 31_500_000; // 31,500000 USDt
    uint256 internal constant DVP_GROSS_PRICE = 32_340_000; // 32,340000 USDt
    uint256 internal constant DVP_SELLER_FEE = 161_700; // 0,161700 USDt (50 bps)
    uint256 internal constant DVP_BUYER_FEE = 161_700; // 0,161700 USDt (50 bps)
    uint256 internal constant DVP_SELLER_NET = 32_178_300; // 32,178300 USDt
    uint256 internal constant DVP_PLATFORM_FEE = 323_400; // 0,323400 USDt (100 bps)
    uint256 internal constant DVP_BUYER_TOTAL = 32_501_700; // 32,501700 USDt

    // Prova 4: Oferta e proposta abertas para demonstração na UI (Vercel)
    uint256 internal constant DEMO_BASE_AMOUNT = 20 * SCALE; // 20,000000 EURt
    uint256 internal constant DEMO_MIN_PRICE = 21_000_000; // 21,000000 USDt
    uint256 internal constant DEMO_GROSS_PRICE = 21_500_000; // 21,500000 USDt
    uint256 internal constant DEMO_BUYER_FEE = 107_500; // 0,107500 USDt (50 bps)
    uint256 internal constant DEMO_BUYER_TOTAL = 21_607_500; // 21,607500 USDt

    struct Signers {
        uint256 deployerPk;
        uint256 w1Pk;
        uint256 w2Pk;
    }

    struct ProofResult {
        IComplianceEngine.ComplianceDiagnosis auditDiag;
        uint256 dvpOfferId;
        uint256 dvpBidId;
        uint256 demoOfferId;
        uint256 demoBidId;
        uint256 feeCollectorUsdtDelta;
    }

    function run() external {
        DeploymentAddresses memory d = _loadDeployment();
        DemoWallets memory w = _resolveDemoWallets();

        Signers memory s = Signers({
            deployerPk: _resolveDeployerPrivateKey(),
            w1Pk: _resolveDemoWalletKey(1),
            w2Pk: _resolveDemoWalletKey(2)
        });

        require(vm.addr(s.w1Pk) == w.w1, "GenerateProofs: W1 key mismatch");
        require(vm.addr(s.w2Pk) == w.w2, "GenerateProofs: W2 key mismatch");

        // Verificação prévia de saldo de ETH para gás (AUD6-02)
        uint256 minGasBalance = (block.chainid == ETH_SEPOLIA_CHAIN_ID) ? 0.005 ether : 0.0002 ether;
        require(
            w.w1.balance >= minGasBalance,
            "GenerateProofs: W1 ETH balance insufficient for gas (adjust FUND_DEMO_WALLETS_ETH)"
        );
        require(
            w.w2.balance >= minGasBalance,
            "GenerateProofs: W2 ETH balance insufficient for gas (adjust FUND_DEMO_WALLETS_ETH)"
        );

        ProofResult memory res;

        // Prova 1: Transferência P2P aprovada (W1 -> W2, 10 EURt)
        _runProof1P2P(d.eurt, w.w2, s.w1Pk);

        // Prova 2: Trilha de auditoria persistente (auditTransferAttempt M1: W6 -> W8, 500 EURt)
        res.auditDiag = _runProof2AuditM1(d.complianceEngine, d.eurt, w.w6, w.w8, s.deployerPk);

        // Prova 3: Liquidação completa DvP (30 EURt @ 32,340000 USDt)
        (res.dvpOfferId, res.dvpBidId, res.feeCollectorUsdtDelta) = _runProof3DvP(d, w, s);

        // Prova 4: Oferta + proposta abertas prontas para demonstração no frontend
        (res.demoOfferId, res.demoBidId) = _runProof4OpenDemo(d, s);

        _writeProofsJson(d, w, res);
        _logSummary(d, w, res);
    }

    function _runProof1P2P(address eurtAddr, address w2, uint256 w1Pk) private {
        vm.startBroadcast(w1Pk);
        bool ok = RegulatedToken(eurtAddr).transfer(w2, P2P_AMOUNT);
        require(ok, "GenerateProofs: Proof 1 P2P transfer failed");
        vm.stopBroadcast();
    }

    function _runProof2AuditM1(
        address engineAddr,
        address eurtAddr,
        address w6,
        address w8,
        uint256 deployerPk
    ) private returns (IComplianceEngine.ComplianceDiagnosis memory diag) {
        vm.startBroadcast(deployerPk);
        diag = ComplianceEngine(engineAddr).auditTransferAttempt(eurtAddr, w6, w8, AUDIT_M1_AMOUNT);
        vm.stopBroadcast();

        require(!diag.allowed, "GenerateProofs: M1 audit should be blocked");
        require(diag.primaryCode == EXPECTED_M1_PRIMARY_CODE, "GenerateProofs: unexpected M1 primaryCode");
        require(diag.failureMask == EXPECTED_M1_FAILURE_MASK, "GenerateProofs: unexpected M1 failureMask");
    }

    function _runProof3DvP(
        DeploymentAddresses memory d,
        DemoWallets memory w,
        Signers memory s
    ) private returns (uint256 offerId, uint256 bidId, uint256 feeDelta) {
        RegulatedToken eurt = RegulatedToken(d.eurt);
        RegulatedToken usdt = RegulatedToken(d.usdt);
        SecondaryMarket market = SecondaryMarket(d.secondaryMarket);

        uint64 nowTs = uint64(block.timestamp);
        uint256 feeBefore = usdt.balanceOf(d.feeCollector);
        uint256 w1UsdtBefore = usdt.balanceOf(w.w1);
        uint256 w2EurtBefore = eurt.balanceOf(w.w2);

        vm.startBroadcast(s.w1Pk);
        eurt.approve(address(market), DVP_BASE_AMOUNT);
        offerId = market.createOffer(
            address(eurt),
            address(usdt),
            DVP_BASE_AMOUNT,
            DVP_MIN_PRICE,
            nowTs + 7 days
        );
        vm.stopBroadcast();

        vm.startBroadcast(s.w2Pk);
        usdt.approve(address(market), DVP_BUYER_TOTAL);
        bidId = market.submitBid(offerId, DVP_GROSS_PRICE, nowTs + 3 days);
        vm.stopBroadcast();

        vm.startBroadcast(s.w1Pk);
        market.acceptBid(offerId, bidId);
        vm.stopBroadcast();

        feeDelta = usdt.balanceOf(d.feeCollector) - feeBefore;
        require(feeDelta == DVP_PLATFORM_FEE, "GenerateProofs: DvP platformFee mismatch");
        require(usdt.balanceOf(w.w1) - w1UsdtBefore == DVP_SELLER_NET, "GenerateProofs: DvP sellerNet mismatch");
        require(eurt.balanceOf(w.w2) - w2EurtBefore == DVP_BASE_AMOUNT, "GenerateProofs: DvP buyer EURt mismatch");

        ISecondaryMarket.Offer memory settledOffer = market.getOffer(offerId);
        require(settledOffer.status == ISecondaryMarket.OfferStatus.SETTLED, "GenerateProofs: offer not SETTLED");
    }

    function _runProof4OpenDemo(
        DeploymentAddresses memory d,
        Signers memory s
    ) private returns (uint256 offerId, uint256 bidId) {
        RegulatedToken eurt = RegulatedToken(d.eurt);
        RegulatedToken usdt = RegulatedToken(d.usdt);
        SecondaryMarket market = SecondaryMarket(d.secondaryMarket);
        uint64 expiry = uint64(block.timestamp) + 30 days;

        vm.startBroadcast(s.w1Pk);
        eurt.approve(address(market), DEMO_BASE_AMOUNT);
        offerId = market.createOffer(
            address(eurt),
            address(usdt),
            DEMO_BASE_AMOUNT,
            DEMO_MIN_PRICE,
            expiry
        );
        vm.stopBroadcast();

        vm.startBroadcast(s.w2Pk);
        usdt.approve(address(market), DEMO_BUYER_TOTAL);
        bidId = market.submitBid(offerId, DEMO_GROSS_PRICE, expiry);
        vm.stopBroadcast();
    }

    function _writeProofsJson(
        DeploymentAddresses memory d,
        DemoWallets memory w,
        ProofResult memory res
    ) private {
        string memory p1Json = _serializeProof1(d.eurt, w.w1, w.w2);
        string memory p2Json = _serializeProof2(d.eurt, w.w6, w.w8, res.auditDiag);
        string memory p3Json = _serializeProof3(w.w1, w.w2, res.dvpOfferId, res.dvpBidId);
        string memory p4Json = _serializeProof4(w.w1, w.w2, res.demoOfferId, res.demoBidId);
        string memory balJson = _serializePostBalances(d, w);

        string memory rootKey = "proofsRoot";
        vm.serializeUint(rootKey, "chainId", block.chainid);
        vm.serializeString(rootKey, "networkName", _networkName());
        vm.serializeUint(rootKey, "generatedAt", block.timestamp);
        vm.serializeString(rootKey, "proof1P2P", p1Json);
        vm.serializeString(rootKey, "proof2AuditM1", p2Json);
        vm.serializeString(rootKey, "proof3DvP", p3Json);
        vm.serializeString(rootKey, "proof4OpenDemo", p4Json);
        string memory finalJson = vm.serializeString(rootKey, "postBalances", balJson);

        vm.createDir("./deployments", true);
        string memory outPath = _proofsFilePath();
        vm.writeJson(finalJson, outPath);
        console2.log("[GenerateProofs] Evidencias exportadas em:", outPath);
    }

    function _serializeProof1(address eurt, address w1, address w2) private returns (string memory) {
        string memory k = "proof1P2P";
        vm.serializeAddress(k, "token", eurt);
        vm.serializeAddress(k, "from", w1);
        vm.serializeAddress(k, "to", w2);
        return vm.serializeUint(k, "amount", P2P_AMOUNT);
    }

    function _serializeProof2(
        address eurt,
        address w6,
        address w8,
        IComplianceEngine.ComplianceDiagnosis memory diag
    ) private returns (string memory) {
        string memory k = "proof2AuditM1";
        vm.serializeAddress(k, "token", eurt);
        vm.serializeAddress(k, "from", w6);
        vm.serializeAddress(k, "to", w8);
        vm.serializeUint(k, "amount", AUDIT_M1_AMOUNT);
        vm.serializeUint(k, "primaryCode", diag.primaryCode);
        vm.serializeUint(k, "failureMask", diag.failureMask);
        vm.serializeString(k, "failureMaskHex", "0x0C00");
        vm.serializeUint(k, "lockupRemainingSeconds", diag.lockupRemainingSeconds);
        return vm.serializeUint(k, "maxAllowedAmount", diag.maxAllowedAmount);
    }

    function _serializeProof3(
        address w1,
        address w2,
        uint256 offerId,
        uint256 bidId
    ) private returns (string memory) {
        string memory k = "proof3DvP";
        vm.serializeUint(k, "offerId", offerId);
        vm.serializeUint(k, "bidId", bidId);
        vm.serializeAddress(k, "seller", w1);
        vm.serializeAddress(k, "buyer", w2);
        vm.serializeUint(k, "baseAmountEurt", DVP_BASE_AMOUNT);
        vm.serializeUint(k, "grossPriceUsdt", DVP_GROSS_PRICE);
        vm.serializeUint(k, "sellerFeeUsdt", DVP_SELLER_FEE);
        vm.serializeUint(k, "buyerFeeUsdt", DVP_BUYER_FEE);
        vm.serializeUint(k, "sellerNetUsdt", DVP_SELLER_NET);
        vm.serializeUint(k, "platformFeeUsdt", DVP_PLATFORM_FEE);
        return vm.serializeUint(k, "buyerTotalOutlayUsdt", DVP_BUYER_TOTAL);
    }

    function _serializeProof4(
        address w1,
        address w2,
        uint256 offerId,
        uint256 bidId
    ) private returns (string memory) {
        string memory k = "proof4OpenDemo";
        vm.serializeUint(k, "offerId", offerId);
        vm.serializeUint(k, "bidId", bidId);
        vm.serializeAddress(k, "seller", w1);
        vm.serializeAddress(k, "buyer", w2);
        vm.serializeUint(k, "baseAmountEurt", DEMO_BASE_AMOUNT);
        vm.serializeUint(k, "minPriceUsdt", DEMO_MIN_PRICE);
        vm.serializeUint(k, "grossPriceUsdt", DEMO_GROSS_PRICE);
        vm.serializeUint(k, "buyerFeeUsdt", DEMO_BUYER_FEE);
        return vm.serializeUint(k, "totalEscrowedUsdt", DEMO_BUYER_TOTAL);
    }

    function _serializePostBalances(
        DeploymentAddresses memory d,
        DemoWallets memory w
    ) private returns (string memory) {
        RegulatedToken eurt = RegulatedToken(d.eurt);
        RegulatedToken usdt = RegulatedToken(d.usdt);

        string memory k = "postBalances";
        vm.serializeUint(k, "eurtTotalSupply", eurt.totalSupply());
        vm.serializeUint(k, "usdtTotalSupply", usdt.totalSupply());
        vm.serializeUint(k, "w1Eurt", eurt.balanceOf(w.w1));
        vm.serializeUint(k, "w1Usdt", usdt.balanceOf(w.w1));
        vm.serializeUint(k, "w2Eurt", eurt.balanceOf(w.w2));
        vm.serializeUint(k, "w2Usdt", usdt.balanceOf(w.w2));
        vm.serializeUint(k, "w8Eurt", eurt.balanceOf(w.w8));
        vm.serializeUint(k, "feeCollectorUsdt", usdt.balanceOf(d.feeCollector));
        vm.serializeUint(k, "marketEscrowEurt", eurt.balanceOf(d.secondaryMarket));
        return vm.serializeUint(k, "marketEscrowUsdt", usdt.balanceOf(d.secondaryMarket));
    }

    function _logSummary(
        DeploymentAddresses memory d,
        DemoWallets memory w,
        ProofResult memory res
    ) private view {
        RegulatedToken eurt = RegulatedToken(d.eurt);
        RegulatedToken usdt = RegulatedToken(d.usdt);

        console2.log("=== GenerateProofs Concluido ===");
        console2.log("Prova 1 (P2P W1->W2):       10,000000 EURt OK");
        console2.log("Prova 2 (Audit M1 W6->W8):  primaryCode=", res.auditDiag.primaryCode, "failureMask=", res.auditDiag.failureMask);
        console2.log("Prova 3 (DvP 30 EURt):      offerId=", res.dvpOfferId, "bidId=", res.dvpBidId);
        console2.log("Prova 4 (Demo Aberta):      offerId=", res.demoOfferId, "bidId=", res.demoBidId);
        console2.log("Saldo final W1 EURt:       ", eurt.balanceOf(w.w1));
        console2.log("Saldo final W1 USDt:       ", usdt.balanceOf(w.w1));
        console2.log("Saldo final W2 EURt:       ", eurt.balanceOf(w.w2));
        console2.log("Saldo final W2 USDt:       ", usdt.balanceOf(w.w2));
        console2.log("Saldo final FeeCollector:  ", usdt.balanceOf(d.feeCollector));
        console2.log("Escrow Market EURt:        ", eurt.balanceOf(d.secondaryMarket));
        console2.log("Escrow Market USDt:        ", usdt.balanceOf(d.secondaryMarket));
    }
}
