# 05 — Catálogo Formal de Invariantes, Fuzzing e Evidências de Testes

> [!IMPORTANT]
> **Escopo de Verificação:** Este documento formaliza as propriedades de segurança (*stateless fuzzing* e *stateful invariants*) comprovadas sobre os contratos `IdentityRegistry`, `ComplianceEngine`, `RegulatedToken` (`EURt` / `USDt` / `GBPt`), `SecondaryMarket`, `ReserveAttestation` e `ProtocolTimelock` (com `AccessControlDefaultAdminRules` e mitigação `AUD8-01`).

---

## 1. Estratégia de Verificação — Pirâmide de Testes

A suíte automatizada em Foundry (`solc 0.8.24` / `cancun`) é estruturada em **4 camadas complementares**, combinando provas determinísticas de regra de negócio com exploração aleatória de sequências adversas:

```mermaid
flowchart TB
    L4["Camada 4 — Stateful Invariants com Handlers<br/>ProtocolInvariants.t.sol + ReserveAttestationInvariants.t.sol<br/>2 campanhas x 128 runs x 50 depth = 12.800 chamadas | INV-01..INV-08"]
    L3["Camada 3 — Stateless Fuzzing (Entradas Bounded)<br/>ComplianceFuzz + EconomicsFuzz + ReserveAttestationFuzz<br/>7 propriedades x 256 runs = 1.792 execuções"]
    L2["Camada 2 — Unitários, Fronteiras, Multi-falha e Regressão<br/>IdentityRegistry, ComplianceEngine, RegulatedToken, SecondaryMarket, ReserveAttestation<br/>103 testes (códigos 0..13, M1..M6, DvP, PoR + auto-pausa, AUD-01..AUD-06)"]
    L1["Camada 1 — Smoke Tests & Integridade de Ambiente<br/>SetupSmoke.t.sol — 4 testes (ERC-165, OZ v5, TestWallets W1..W9)"]

    L4 --> L3 --> L2 --> L1
```

| Camada | Diretório / Arquivos | Objetivo Principal | Cobertura Atual |
|---|---|---|---:|
| **1. Smoke** | `contracts/test/SetupSmoke.t.sol` | Validar OpenZeppelin v5, ERC-165 e determinismo de `W1..W9` | 4 testes |
| **2. Unitários e Regressão** | `contracts/test/unit/*.t.sol` | Provar cada regra isolada (`0..13`), cenários multi-falha (`M1..M6`), fronteiras exatas, ciclo DvP, concorrência, Prova de Lastro + Pausa Automática, `ProtocolTimelock` 48h, admin 2-step e regressões (`AUD-01..AUD-06`, `AUD8-01`) | 110 testes |
| **3. Stateless Fuzzing** | `contracts/test/fuzz/*.t.sol` | Submeter funções críticas (compliance, economia e prova de lastro/auto-pausa) a entradas aleatórias *bounded* | 7 testes × 256 runs (1.792 runs) |
| **4. Stateful Invariants** | `contracts/test/invariant/*.t.sol` | Executar sequências arbitrárias combinando compliance, tempo, pausa, taxas, mercado secundário e prova de lastro, verificando invariantes após cada transição | 8 invariantes formais (`INV-01..INV-08`) + telemetria (12.800 chamadas) |

---

## 2. Catálogo Formal de Invariantes ("O que nunca pode acontecer")

### 2.1 Invariantes *Stateful* do Protocolo (`INV-01` .. `INV-08`)

| ID | O que nunca pode acontecer (linguagem clara para banca) | Expressão / Propriedade Formal | Ameaça Mitigada | Teste Foundry que Prova | Resultado Real |
|---|---|---|---|---|---|
| **INV-01** | **Nenhum token pode ser criado ou destruído do nada, nem desaparecer entre carteiras, escrow e tesouraria.** | Para $T \in \{\text{EURt}, \text{USDt}\}$: $\text{totalSupply}(T) = \text{minted}(T) - \text{burned}(T) = \sum_{a \in \text{actors}} \text{bal}_T(a) + \text{bal}_T(\text{market}) + \text{bal}_T(\text{feeCollector})$ | Inflação silenciosa, vazamento de arredondamento, erro contábil em liquidação ou reembolso | `ProtocolInvariantsTest::invariant_INV01_SupplyConservation` | **PASS** (128 runs / 6.400 calls) |
| **INV-02** | **O saldo custodiado no `SecondaryMarket` nunca pode divergir da soma exata das ofertas abertas e das propostas ainda não reembolsadas.** | $\text{bal}_{\text{EURt}}(\text{market}) = \sum_{o \in \text{OPEN}} o.\text{baseAmount} = \sum_a \text{escrow}_{\text{EURt}}(a)$ e $\text{bal}_{\text{USDt}}(\text{market}) = \sum_{b \notin \{\text{ACCEPTED}, \text{CANCELLED}, \text{refunded}\}} b.\text{totalEscrowed} = \sum_a \text{escrow}_{\text{USDt}}(a)$ | Insolvência do escrow, resíduo retido em taxa de comprador, saque descoberto | `ProtocolInvariantsTest::invariant_INV02_ExactEscrowSolvency` | **PASS** (128 runs / 6.400 calls) |
| **INV-03** | **Nenhuma carteira comum pode ultrapassar o limite máximo de concentração (`20%`), nem usando o escrow do mercado secundário como "estacionamento" de saldo.** | Após todo `transfer`, `transferFrom` (`from != to`) ou `acceptBid` bem-sucedido para destinatário não-isento $u$: $\text{bal}_T(u) + \text{escrow}_T(u) \le \lfloor \text{totalSupply}(T) \cdot \text{maxConcentrationBps} / 10\,000 \rfloor$ | Contorno da Regra 4 via *escrow parking* (**AUD-01**) ou fragmentação de transferências | `ProtocolInvariantsTest::invariant_INV03_ConcentrationLimitInviolableIncludingEscrow` | **PASS** (128 runs / 6.400 calls) |
| **INV-04** | **Nenhuma carteira não cadastrada, revogada, com KYC expirado ou em jurisdição proibida pode adquirir ou enviar ativos; nenhuma carteira em carência pode mover ativos; e nada se move com o token pausado.** | `ghostViolationWhilePaused == false` $\land$ `ghostViolationIneligibleAcquisition == false` $\land$ `ghostViolationIneligibleSender == false` $\land$ `ghostViolationDuringLockup == false` (medindo aumento de saldo efetivo $\text{bal} + \text{escrow}$ e elegibilidade do remetente em `transfer`, `transferFrom`, `burn`, `createOffer` e `submitBid`) | Transferência/mint/burn/escrow/liquidação por ou para inelegíveis, quebra de carência rígida (Regra 3), contorno de pausa emergencial (0A) | `ProtocolInvariantsTest::invariant_INV04_NoIneligibleAcquisitionAndLockupAndPauseRespected` | **PASS** (128 runs / 6.400 calls) |
| **INV-05** | **Nenhuma oferta pode ser liquidada duas vezes, nenhuma proposta pode ser paga ou reembolsada duas vezes, nenhum estado terminal pode reabrir e toda liquidação DvP conserva cada unidade atômica.** | $\forall o: \text{settledCount}[o] \le 1$; $\forall b: \text{outflowCount}[b] \le 1$; estados terminais imutáveis; e em todo `acceptBid`: $\text{sellerNet} + \text{sellerFee} + \text{buyerFee} = b.\text{totalEscrowed}$ com deltas exatos de saldos | Liquidação dupla, reembolso duplo, reentrância, reabertura de ordem, divergência de taxas DvP | `ProtocolInvariantsTest::invariant_INV05_OfferAndBidTerminalUniquenessAndDvPConservation` | **PASS** (128 runs / 6.400 calls) |
| **INV-06** | **A simulação pré-voo (`simulateTransfer`), a consulta leve (`canTransfer`) e a execução estrita (`validateTransfer`) nunca podem divergir sobre o mesmo estado mutado.** | `simulateTransfer` nunca reverte; `canTransfer == (d.allowed, d.primaryCode, d.failureMask)`; `d.allowed == (d.failureMask == 0) == (d.primaryCode == 0)`; se bloqueado, `d.primaryCode == lsb(d.failureMask) + 1` e `validateTransfer` reverte com o seletor exato do *Custom Error* | UI exibindo diagnóstico inconsistente com o *revert* real, *Panic(0x11)* em valores extremos | `ProtocolInvariantsTest::invariant_INV06_ComplianceEngineParityAlwaysHolds` | **PASS** (128 runs / 6.400 calls) |
| **INV-07** | **Nenhum fundo pode ficar permanentemente preso no `SecondaryMarket`, mesmo se vendedor e comprador forem revogados, tiverem KYC expirado, carência ativa, jurisdição bloqueada e par desabilitado.** | Após aplicar todas as condições adversas simultaneamente e executar drenagem (`cancelOffer`/`expireOffer`/`refundBid`): $\text{bal}_{\text{EURt}}(\text{market}) = 0$, $\text{bal}_{\text{USDt}}(\text{market}) = 0$ e $\forall a, T: \text{escrow}_T(a) = 0$ | Bloqueio permanente (*DoS* / *trapped funds*) de ativos em custódia após revogação ou desativação do par (**AUD-06**) | `ProtocolInvariantsTest::test_ZeroTrappedFundsUnderAdverseConditions` | **PASS** |
| **INV-08** | **Com `ReserveAttestation` acoplado e auto-pausa ativa, jamais é possível cunhar acima do lastro atestado ou com atestação expirada; qualquer déficit/expiração acionado pausa o token atomicamente e nenhuma transferência altera saldos até reatestação + `unpause()` manual.** | `ghostViolationUnbackedMint == false` $\land$ `ghostViolationExpiredMint == false` $\land$ `ghostViolationWatchdogFailedToPause == false` $\land$ `ghostViolationAutoUnpause == false` $\land$ `ghostViolationTransferWhilePaused == false` $\land$ `getReserveHealth.healthy == isReserveValid(token, totalSupply)` | Emissão descoberta (fractional reserve não autorizado), emissão com prova vencida, falha de auto-pausa em déficit/expiração ou despausa automática insegura | `ReserveAttestationInvariantsTest::invariant_INV08_ReserveBackingAutoPauseAndManualRecovery` | **PASS** (128 runs / 6.400 calls) |

### 2.2 Propriedades *Stateless Fuzzing* (`FUZZ-01` .. `FUZZ-07`)

| ID | Contrato Alvo | Propriedade Comprovada | Teste Foundry | Runs |
|---|---|---|---|---:|
| **FUZZ-01** | `ComplianceEngine` | Paridade total `simulateTransfer ↔ canTransfer ↔ validateTransfer` (códigos `0..13`, incluindo `type(uint256).max`, `isPaused`, `NONE/APPROVED/REVOKED`, KYC expirado, carência, jurisdição e `IReserveAttestation`) sem `Panic(0x11)` | `ComplianceFuzzTest::testFuzz_SimulateCanValidateParity` | 256 |
| **FUZZ-02** | `ComplianceEngine` | Em P2P, `d.maxAllowedAmount` é a fronteira atômica exata: `amount = maxAllowedAmount` passa (`allowed == true`) e `amount = maxAllowedAmount + 1` falha com `primaryCode == 12` | `ComplianceFuzzTest::testFuzz_ConcentrationMaxAllowedIsExactBoundary_P2P` | 256 |
| **FUZZ-03** | `ComplianceEngine` | Em `mint` com `enforceConcentrationOnMint == true`, `_computeMintMaxAllowed` resolve exatamente $B + x \le \lfloor(S + x) \cdot \text{bps}/10\,000\rfloor$, inclusive em `totalSupply == 0` (`maxAllowedAmount == 0` para $\text{bps} < 10\,000$) | `ComplianceFuzzTest::testFuzz_ConcentrationMaxAllowedIsExactBoundary_Mint` | 256 |
| **FUZZ-04** | `SecondaryMarket` | `calculateEarlyExitPenaltyBps`: $0 \le p \le 500$, $p(0) = 0$, $p(t \ge 150\text{d}) = 500$ e monotonicidade $t_1 \le t_2 \Rightarrow p(t_1) \le p(t_2)$ | `EconomicsFuzzTest::testFuzz_PenaltyBoundsAndMonotonicity` | 256 |
| **FUZZ-05** | `SecondaryMarket` | `evaluateProposalEconomics`: conservação contábil de taxas (`sellerNet + sellerFee == grossTotal`, `buyerOutlay - buyerFee == grossTotal`, `platformFee == sellerFee + buyerFee`), selo verde apenas com `corridorOpen && sellerGain >= 0 && buyerGain >= 0` e precedência estrita de `ABAIXO_DO_PISO` | `EconomicsFuzzTest::testFuzz_EconomicsAccountingAndCorridorInvariants` | 256 |
| **FUZZ-06** | `ReserveAttestation` + `ComplianceEngine` | Paridade absoluta entre `isReserveValid`, `simulateTransfer` (Código `13` / `0x1000`) e `RegulatedToken.mint` para combinações aleatórias de lastro, oferta, validade e tempo | `ReserveAttestationFuzzTest::testFuzz_ReserveValidityAndMintEnforcement` | 256 |
| **FUZZ-07** | `ReserveAttestation` + `RegulatedToken` | Com `autoPauseEnabled == true` e `currentSupply > 0`, qualquer déficit ou expiração sempre pausa o token atomicamente (`publishAttestation` ou watchdog `checkAndEnforceReserve` permissionless) com `getReserveHealth.healthy == false` | `ReserveAttestationFuzzTest::testFuzz_AutoPauseAlwaysTriggersOnDeficitOrExpiry` | 256 |

---

## 3. Arquitetura do `ProtocolHandler` e Cobertura de Sequências

O `ProtocolHandler` (`contracts/test/invariant/ProtocolHandler.sol`) opera sobre um pool fixo de **8 atores** baseados em `TestWallets.sol` (`W1`, `W2`, `W8` aprovados iniciais; `W3` não cadastrado `NONE`; `W4` revogado; `W5` KYC expirado; `W6` em carência; `W7` jurisdição restrita `999`), sem nenhum *cheat* que altere saldos ou storage diretamente — apenas `vm.prank` legítimo dos atores/papéis RBAC e `vm.warp` monotônico.

### Configuração de Execução (`contracts/foundry.toml`)
```toml
[fuzz]
runs = 256

[invariant]
runs = 128
depth = 50
fail_on_revert = false
```
Cada campanha de invariantes executa **128 sequências independentes × 50 chamadas = 6.400 chamadas aleatórias**, reavaliando todas as invariantes `INV-01..INV-06` ao final de cada transição.

### As 18 Ações Combinadas Aleatoriamente pelo Fuzzer
1. `actTransfer` — transferência direta `EURt`/`USDt` entre atores (inclui valor zero e valores no limite de concentração).
2. `actTransferFrom` — aprovação + transferência delegada (`allowance`).
3. `actMint` — emissão primária por `ISSUER_ROLE` (mantendo liquidez útil e rastreando `ghost*Minted`).
4. `actBurn` — resgate/queima por `ISSUER_ROLE` (rastreando `ghost*Burned` e checando carência/pausa).
5. `actCreateOffer` — abertura de oferta `EURt/USDt` com escrow de `baseToken` (inclui `minPrice = 1` para micro-lotes).
6. `actCancelOffer` — cancelamento de oferta pelo vendedor com devolução integral do principal.
7. `actExpireOffer` — expiração *permissionless* de oferta vencida.
8. `actSubmitBid` — envio de proposta com escrow de `grossPrice + buyerFee` (inclui micro-lotes `grossPrice = 1`).
9. `actCancelBid` — cancelamento pelo comprador com reembolso imediato.
10. `actRejectBid` — rejeição explícita pelo vendedor (sem movimentação de fundos até `refundBid`).
11. `actRefundBid` — reembolso *permissionless* de proposta rejeitada, expirada ou vinculada a oferta encerrada.
12. `actAcceptBid` — liquidação atômica DvP com revalidação bilateral dinâmica (inclui tentativas concorrentes/duplicadas sobre ofertas e bids já encerrados).
13. `actRevokeActor` — revogação de identidade por `COMPLIANCE_ROLE` durante o ciclo de vida ativo.
14. `actApproveOrRenewActor` — aprovação, renovação de KYC, alteração de jurisdição (`BR/PT/DE/US/GB/999`) ou nova carência.
15. `actWarpTime` — avanço do relógio entre `1 segundo` e `15 dias` para exercitar expirações de KYC, carências, ofertas e propostas.
16. `actTogglePause` — pausa e despausa emergencial em `EURt`/`USDt` por `GOVERNANCE_ROLE`.
17. `actUpdateFees` — alteração de `sellerFeeBps`, `buyerFeeBps` e `primaryFeeBps` (`0..500 bps`) para testar *snapshot* de taxa.
18. `actTogglePairAllowed` — habilitação/desabilitação do par `EURt/USDt` (bloqueio de novos bids/accepts e saída livre do escrow).

### Ghost Variables e Flags de Violação
- **Contabilidade:** `ghostEurtMinted`, `ghostEurtBurned`, `ghostUsdtMinted`, `ghostUsdtBurned`, `ghostOfferIds`, `ghostBidIds`, `ghostOfferSettledCount`, `ghostBidOutflowCount`, `ghostBidExpectedEscrow`.
- **Flags (jamais podem virar `true`):** `ghostViolationWhilePaused`, `ghostViolationIneligibleAcquisition`, `ghostViolationIneligibleSender`, `ghostViolationDuringLockup`, `ghostViolationConcentrationAcquired`, `ghostViolationDvPConservation`, `ghostViolationStateReopened`.
- **Medição sem falso positivo para concentração (`INV-03`):** `ghostViolationConcentrationAcquired` é avaliada imediatamente após cada `transfer`, `transferFrom` (`from != to`) ou `acceptBid` bem-sucedido, comparando `balanceOf(to) + escrowedBalanceOf(token, to)` contra `floor(totalSupply * maxConcentrationBps / 10_000)` no instante exato da operação.

---

## 4. Evidência Reproduzível da Execução

### Comando Exato
```bash
forge build --root contracts
forge test -vvv --root contracts
```

### Resultado Real Consolidado (Última Execução)

| Suíte de Testes | Arquivo | Tipo | Testes | Detalhes de Execução | Status |
|---|---|---|---:|---|---|
| `SetupSmokeTest` | `contracts/test/SetupSmoke.t.sol` | Smoke (Fase 2) | 4 | Ambiente, ERC-165, OZ v5, `TestWallets` | **PASS** |
| `IdentityRegistryTest` | `contracts/test/unit/IdentityRegistry.t.sol` | Unitário (Fase 3) | 16 | RBAC, Zero PII, expiração KYC, revogação, jurisdições | **PASS** |
| `ComplianceEngineTest` | `contracts/test/unit/ComplianceEngine.t.sol` | Unitário (Fase 3) | 34 | Códigos `0..13`, `M1..M6`, fronteiras, `auditTransferAttempt`, `isEscrowContract` | **PASS** |
| `RegulatedTokenTest` | `contracts/test/unit/RegulatedToken.t.sol` | Unitário (Fase 3) | 14 | `_update()`, pausa canônica, upgrade ERC-165, gancho `IReserveAttestation` | **PASS** |
| `SecondaryMarketTest` | `contracts/test/unit/SecondaryMarket.t.sol` | Unitário + Regressão (Fase 4) | 29 | Exemplo 30 EURt, 5 marcos temporais, DvP, concorrência, `AUD-01`, `AUD-06` | **PASS** |
| `ReserveAttestationTest` | `contracts/test/unit/ReserveAttestation.t.sol` | Unitário (Fase 8) | 10 | ERC-165, RBAC, Código `13`, pausa automática déficit/perda total/expiração, déficit já pausado, watchdog, recuperação manual-only | **PASS** |
| `GovernanceTimelockTest` | `contracts/test/unit/GovernanceTimelock.t.sol` | Unitário + Hardening | 7 | Ciclo `schedule → revert antes de 48h → vm.warp → execute`, bloqueio de chamada direta por EOA, transferência admin em 2 etapas (48h), regressão `AUD8-01` (`AutoPauseFailed` sem DoS) e `PAUSER_ROLE` imediato vs. `unpause()` timelocked | **PASS** |
| `ComplianceFuzzTest` | `contracts/test/fuzz/ComplianceFuzz.t.sol` | Stateless Fuzzing (Fase 5) | 3 | **3 × 256 runs = 768 runs** (`FUZZ-01..FUZZ-03`) | **PASS** |
| `EconomicsFuzzTest` | `contracts/test/fuzz/EconomicsFuzz.t.sol` | Stateless Fuzzing (Fase 5) | 2 | **2 × 256 runs = 512 runs** (`FUZZ-04..FUZZ-05`) | **PASS** |
| `ReserveAttestationFuzzTest` | `contracts/test/fuzz/ReserveAttestationFuzz.t.sol` | Stateless Fuzzing (Fase 8) | 2 | **2 × 256 runs = 512 runs** (`FUZZ-06..FUZZ-07`) | **PASS** |
| `ProtocolInvariantsTest` | `contracts/test/invariant/ProtocolInvariants.t.sol` | Stateful Invariants + Drenagem + Telemetria (Fase 5) | 3 *(1 campanha com 7 `invariant_*` + 2 testes dedicados)* | **128 runs × 50 depth = 6.400 chamadas** (`reverts: 0`, `discards: 0`) + `INV-07` + telemetria | **PASS** |
| `ReserveAttestationInvariantsTest` | `contracts/test/invariant/ReserveAttestationInvariants.t.sol` | Stateful Invariant `INV-08` + Ciclo Completo (Fase 8) | 2 *(1 invariante `INV-08` + 1 ciclo determinístico)* | **128 runs × 50 depth = 6.400 chamadas** (`INV-08`) + verificação determinística ponta a ponta | **PASS** |
| **Total Geral** | **12 suítes** | **Fases 2–8 + Hardening** | **126 testes** | **114 unit/smoke + 1.792 fuzz runs + 12.800 invariant calls** | **100% PASS (0 warnings em `contracts/src/`)** |

### Distribuição Real das 6.400 Chamadas do `ProtocolHandler` (128 runs × 50 depth)

| Ação do Handler | Calls | Reverts | Discards |
|---|---:|---:|---:|
| `actAcceptBid` | 339 | 0 | 0 |
| `actApproveOrRenewActor` | 326 | 0 | 0 |
| `actBurn` | 345 | 0 | 0 |
| `actCancelBid` | 358 | 0 | 0 |
| `actCancelOffer` | 369 | 0 | 0 |
| `actCreateOffer` | 335 | 0 | 0 |
| `actExpireOffer` | 397 | 0 | 0 |
| `actMint` | 356 | 0 | 0 |
| `actRefundBid` | 384 | 0 | 0 |
| `actRejectBid` | 374 | 0 | 0 |
| `actRevokeActor` | 342 | 0 | 0 |
| `actSubmitBid` | 380 | 0 | 0 |
| `actTogglePairAllowed` | 335 | 0 | 0 |
| `actTogglePause` | 330 | 0 | 0 |
| `actTransfer` | 350 | 0 | 0 |
| `actTransferFrom` | 363 | 0 | 0 |
| `actUpdateFees` | 364 | 0 | 0 |
| `actWarpTime` | 353 | 0 | 0 |
| **Total** | **6.400** | **0** | **0** |

> [!NOTE]
> **Comprovação de Cobertura Efetiva (sem *reverts* vazios):** No resumo `invariant_CallSummary` da execução aleatória (`50` chamadas no último run) foram registradas transições reais em `transfer`, `transferFrom`, `burn`, `createOffer`, `submitBid`, `acceptBid`, `cancelOrExpireOffer`, `rejectBid`, `complianceChange`, `warp`, `togglePause`, `updateFees` e `togglePair`; adicionalmente, `test_HandlerCampaignTelemetryExercisesAllCriticalFlows` comprova execução bem-sucedida de **todos** os fluxos críticos (`47 transfer`, `47 transferFrom`, `12 mint`, `12 burn`, `60 createOffer`, `60 submitBid`, `19 acceptBid`, `20 cancelOrExpireOffer`, `20 rejectBid`, `40 cancelOrRefundBid`, `12 complianceChange`, `12 warp`) sem violação de nenhuma invariante.
