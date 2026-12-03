# Auditoria Técnica por Matriz de Requisitos — Níveis Fácil, Médio e Difícil

> **Data:** 2026-12-03  
> **Papel:** Avaliador Técnico Sênior e Auditor de Smart Contracts / Web3  
> **Escopo & Método:** Auditoria rigorosa baseada exclusivamente em evidências reais do repositório **Vault Engineering (`Vault.eng`)** contra o caderno de requisitos em 3 níveis (**Fácil**, **Médio** e **Difícil**), cobrindo documentação (`README.md`, `docs/*`), contratos inteligentes (`contracts/src/*`), scripts e deploys (`contracts/script/*`, `contracts/deployments/84532*.json`, `scripts/*`), pacote compartilhado (`shared/errorCatalog.ts`) e interface web / API Sandbox (`web/src/*`).  
> **Verificações executadas ao vivo:**
> - `forge test --root contracts --gas-report` → **11 suítes, 119/119 PASS** (`0` falhas, `0` pulados, `30,43s`): `107` smoke/unit/regressão + `7 × 256` stateless fuzz runs (`1.792` execuções) + `2 × (128 × 50)` stateful invariant calls (`12.800` chamadas, `reverts: 0`);
> - `npm run typecheck` → **exit 0** (`@rwa/shared` e `@rwa/web` sem erros TypeScript).

---

## 1. Placar Executivo (Tabela Resumo)

| Nível | Requisito | Status | Evidência Principal | Pendência / Risco |
|---|---|:-:|---|---|
| **Nível 1 (Fácil)** | 1. Modelagem das regras, estados e casos de teste | ✅ | [`01-regras-e-compliance.md`](./01-regras-e-compliance.md), [`02-matriz-decisoes.md`](./02-matriz-decisoes.md), [`03-modelo-economico.md`](./03-modelo-economico.md#L207-L266), [`07-prova-de-lastro-e-pausa-automatica.md`](./07-prova-de-lastro-e-pausa-automatica.md) | Sem pendências bloqueantes. |
| **Nível 1 (Fácil)** | 2. Proposta escrita do mercado secundário de câmbio | ✅ | [`03-modelo-economico.md`](./03-modelo-economico.md#L1-L204) | Sem pendências no nível Fácil (detalhe de deságio de câmbio futuro auditado no Nível 3). |
| **Nível 2 (Médio)** | 1. Contrato em testnet com ≥ 4 regras | ✅ | [`ComplianceEngine.sol`](../contracts/src/ComplianceEngine.sol#L307-L557), [`RegulatedToken.sol`](../contracts/src/RegulatedToken.sol#L172-L175), [`84532.json`](../contracts/deployments/84532.json) (7/7 contratos verificados na Base Sepolia `84532`) | Sem pendências. |
| **Nível 2 (Médio)** | 2. Lista de carteiras aprovadas (`IdentityRegistry`) | ✅ | [`IdentityRegistry.sol`](../contracts/src/IdentityRegistry.sol#L12-L219), [`84532.wallets.json`](../contracts/deployments/84532.wallets.json) | Sem pendências. |
| **Nível 2 (Médio)** | 3. Transferência direta entre clientes | ✅ | [`RegulatedToken.sol`](../contracts/src/RegulatedToken.sol#L172-L175), [`DirectTransferTab.tsx`](../web/src/components/tabs/DirectTransferTab.tsx), Prova 1 (`0x7272295e...ad3fb8a`) | Sem pendências. |
| **Nível 2 (Médio)** | 4. Mercado secundário simples (oferta → lance → aceite) | ✅ | [`SecondaryMarket.sol`](../contracts/src/SecondaryMarket.sol#L108-L406), [`SecondaryMarketTab.tsx`](../web/src/components/tabs/SecondaryMarketTab.tsx), Provas 3a–3c / 4a–4b | Sem pendências. |
| **Nível 2 (Médio)** | 5. Transações aprovadas e bloqueadas no explorador | ✅ | [`06-deploy-e-provas-onchain.md`](./06-deploy-e-provas-onchain.md#L139-L170), [`84532.blocked-proofs.json`](../contracts/deployments/84532.blocked-proofs.json), [`AuditAndProofsTab.tsx`](../web/src/components/tabs/AuditAndProofsTab.tsx#L1628-L1850) | **Menor:** nos cards estáticos da Aba 4, B1 e B2 exibem link direto para o Basescan, mas Provas 1–3 não carregam `txHash` em [`84532.proofs.json`](../contracts/deployments/84532.proofs.json) (os links estão no doc e no feed dinâmico). |
| **Nível 2 (Médio)** | 6. Interface que explica o bloqueio em português | ✅ | [`errorCatalog.ts`](../shared/errorCatalog.ts#L250-L741), [`errorDecoder.ts`](../web/src/lib/errorDecoder.ts#L41-L392), [`DirectTransferTab.tsx`](../web/src/components/tabs/DirectTransferTab.tsx#L371-L638) | Sem pendências (pré-voo multi-falha e decodificação de reverts reais cobertos). |
| **Nível 2 (Médio)** | 7. Testes unitários de cada regra | ✅ | `forge test` executado ao vivo: **119/119 PASS** (11 suítes; 103 unitários + 4 smoke + 7 fuzz + 5 invariant/ciclo) | Sem pendências. |
| **Nível 3 (Difícil)** | 1. Regras configuráveis por gestor sem programar | ⚠️ | [`ComplianceSimulatorTab.tsx`](../web/src/components/tabs/ComplianceSimulatorTab.tsx#L386-L795), [`AuditAndProofsTab.tsx`](../web/src/components/tabs/AuditAndProofsTab.tsx#L1524-L1584) | **Parcial:** UI só expõe toggles pré-definidos (`EURt` pause, ISO `999`, ações fixas em `W1..W9` e 3 presets de lastro). Faltam controles sem código para `maxConcentrationBps`, `setFeeConfig`, `setPairAllowed`, `setAutoPauseEnabled`, `enforceConcentrationOnMint`, jurisdições arbitrárias e cadastro de carteiras livres. |
| **Nível 3 (Difícil)** | 2. Fuzzing e invariantes de segurança documentadas | ✅ | [`foundry.toml`](../contracts/foundry.toml#L16-L22), [`05-invariantes-e-testes.md`](./05-invariantes-e-testes.md), `7 × 256` fuzz runs + `2 × (128 × 50)` invariant calls passando | Sem pendências. |
| **Nível 3 (Difícil)** | 3. Papéis e atualização segura das regras | ⚠️ | [`04-governanca-e-auditoria.md`](./04-governanca-e-auditoria.md), `AccessControl` v5 em todos os contratos, ERC-165 em [`RegulatedToken.sol`](../contracts/src/RegulatedToken.sol#L109-L165) | **Parcial:** não há `TimelockController` nem `AccessControlDefaultAdminRules` (2-step admin) implementados; no deploy da Base Sepolia ([`DeployProtocol.s.sol`](../contracts/script/DeployProtocol.s.sol#L42-L95)) uma única EOA `deployer` concentra todos os 5 papéis; risco `AUD8-01` aberto em `ReserveAttestation._publishAttestation`. |
| **Nível 3 (Difícil)** | 4. Análise de gás | ❌ | Nenhum `.gas-snapshot` nem documento/seção de análise quantitativa de gás no repositório (medição executada nesta auditoria via `forge test --gas-report`). | **Faltando:** ausência de `.gas-snapshot`, relatório documentado por função crítica e comparação quantitativa L1 vs. L2 (USD/ETH) versus receita de spread. |
| **Nível 3 (Difícil)** | 5. Regra econômica testada em simulação + não-canibalização | ⚠️ | [`03-modelo-economico.md`](./03-modelo-economico.md#L197-L204), [`SecondaryMarket.t.sol`](../contracts/test/unit/SecondaryMarket.t.sol#L433-L590), [`EconomicsFuzz.t.sol`](../contracts/test/fuzz/EconomicsFuzz.t.sol) | **Parcial:** tese escrita existe e a fórmula pontual está coberta em unit/fuzz, mas **falta simulação executável multi-agente/coortes** provando quantitativamente não-canibalização e falta modelagem explícita de **deságio de câmbio futuro** (diferencial de juros / *forward discount*). |
| **Nível 3 (Difícil)** | 6. Prova de lastro (serviço + custodiante + atestação + pausa) | ⚠️ | [`ReserveAttestation.sol`](../contracts/src/ReserveAttestation.sol), [`ComplianceEngine.sol`](../contracts/src/ComplianceEngine.sol#L537-L557), [`07-prova-de-lastro-e-pausa-automatica.md`](./07-prova-de-lastro-e-pausa-automatica.md) | **Parcial:** contrato on-chain e bloqueio de `mint` (Código `13`) + auto-pausa estão sólidos, porém **não existe serviço/bot/script automatizado nem custodiante simulado** (mock/JSON/API) reconciliando `totalSupply` vs. custódia; hoje há apenas publicação manual via 3 botões de preset no Sandbox. |

### Síntese Quantitativa
- **Nível 1 (Fácil):** 2/2 ✅
- **Nível 2 (Médio):** 7/7 ✅ *(1 ressalva cosmética em links de `84532.proofs.json` na UI)*
- **Nível 3 (Difícil):** 1/6 ✅ | 4/6 ⚠️ PARCIAL | 1/6 ❌ FALTANDO

---

## 2. Auditoria Detalhada por Nível

### Nível 1 — Fácil (Explorar)

#### 1.1 Modelagem das regras, dos estados e dos casos de teste — ✅ ATENDIDO
- **Regras e estados:** [`docs/01-regras-e-compliance.md`](./01-regras-e-compliance.md) formaliza ativos de 6 decimais (`EURt`, `USDt`, `GBPt`), tipos Solidity, `IdentityStatus` (`NONE`, `APPROVED`, `REVOKED` + expiração automática `block.timestamp >= kycExpiresAt`), ordem determinística de avaliação (`0A → 0B → 1A..1F → 2A..2B → 3 → 4 → 5`), matriz por operação (`transfer`, `transferFrom`, autotransferência, `mint`, `burn`, depósito e saída de escrow), fronteiras exatas até `0,000001`, 9 carteiras sintéticas `W1..W9` e separação Zero PII / LGPD.
- **Estados de mercado e lastro:** [`docs/03-modelo-economico.md`](./03-modelo-economico.md#L207-L266) traz a máquina de estados formal (`OfferStatus`: `OPEN`, `SETTLED`, `CANCELLED`, `EXPIRED`; `BidStatus`: `OPEN`, `ACCEPTED`, `CANCELLED`, `REJECTED`, `EXPIRED`) e diagrama de sequência DvP; [`docs/07-prova-de-lastro-e-pausa-automatica.md`](./07-prova-de-lastro-e-pausa-automatica.md#L39-L71) formaliza `AutoPauseReason` (`NONE`, `RESERVE_DEFICIT`, `ATTESTATION_EXPIRED`, `NO_ATTESTATION`) e a recuperação institucional manual.
- **Matriz explícita de casos de teste:** [`docs/02-matriz-decisoes.md`](./02-matriz-decisoes.md) mapeia 1:1 os códigos `0..13`, bits `0x0000..0x1000`, Custom Errors, mensagens PT-BR, ações recomendadas, 6 cenários multi-falha (`M1..M6`) e os 16 erros de `ISecondaryMarket`.

#### 1.2 Proposta escrita do mercado secundário de câmbio — ✅ ATENDIDO
- [`docs/03-modelo-economico.md`](./03-modelo-economico.md#L7-L204) especifica claramente:
  - **Quem oferece e quem compra:** detentores pós-carência (Dias 30–180) que precisam de liquidez antecipada vendem contra compradores elegíveis que buscam desconto frente ao custo de emissão primária ($C_{\text{primario}} = 1{,}005 \cdot V_{\text{ref}}$).
  - **Formação de preço:** cotação de tela $S$, penalidade linear decrescente de $5{,}00\%$ (`500 bps`) no Dia 30 a $0{,}00\%$ no Dia 180, piso do vendedor $P_{\min}(t)$ com `ceil`, teto do comprador $P_{\max}$ com `floor`, convergência no Dia 165, 3 faixas (`ABAIXO_DO_PISO`, `CORREDOR_GANHA_GANHA`, `ACIMA_DO_TETO`) e conta aberta (`30 EURt @ 1,10 USDt`, proposta `32,34 USDt`).
  - **Onde a estrutura ganha:** `50 bps` do vendedor + `50 bps` do comprador = `100 bps` (`0,323400 USDt` na operação-exemplo, +96% sobre os `50 bps` do primário) sem redução de AUM.

---

### Nível 2 — Médio (Construir)

#### 2.1 Contrato em rede de teste com pelo menos 4 regras — ✅ ATENDIDO
- **Implementação:** [`contracts/src/ComplianceEngine.sol`](../contracts/src/ComplianceEngine.sol#L307-L557) implementa 2 pré-regras globais (`TOKEN_PAUSED`, `ZERO_AMOUNT`) + **5 regras completas** (Identidade/KYC/Expiração bilateral, Jurisdição bilateral, Carência do remetente, Limite de concentração do destinatário incluindo escrow via `_escrowedBalanceOf`, e Prova de Lastro no `mint`), invocadas atomicamente em [`contracts/src/RegulatedToken.sol`](../contracts/src/RegulatedToken.sol#L172-L175) (`_update`).
- **Deploy e verificação na Base Sepolia (`84532`, bloco `66607089`):** registrado em [`contracts/deployments/84532.json`](../contracts/deployments/84532.json), [`web/src/config/deployments.generated.ts`](../web/src/config/deployments.generated.ts#L121-L135) e [`docs/06-deploy-e-provas-onchain.md`](./06-deploy-e-provas-onchain.md#L107-L117):
  - `IdentityRegistry`: `0x0A6334BEd432aBA85F5451c4B4626a45825d30Cd`
  - `ComplianceEngine`: `0x51bb9DBcBa69DC47CcB5ceB86b0b2AF53858e9Ac`
  - `EURt`: `0x20829E13B2b589413A92E312f8C92D3713623e0b`
  - `USDt`: `0xbB0F74251adB44a0106AD8a988C2aeec056f8406`
  - `GBPt`: `0x6504adF5F472b9d12DbAEd03f54C0EaBCa747d0f`
  - `SecondaryMarket`: `0x394387B3F4732d64602BF8e0DA257f950476e61c`
  - `ReserveAttestation`: `0x8cAa4ab7861D4Eb6DdbC2d789d90227718db3FC8`

#### 2.2 Lista de carteiras aprovadas — ✅ ATENDIDO
- [`contracts/src/IdentityRegistry.sol`](../contracts/src/IdentityRegistry.sol) implementa `setIdentity`, `renewKyc`, `setLockup`, `revokeIdentity`, `setJurisdictionAllowed`, `getIdentity`, `isEffectiveApproved`, `isKycExpired` e `isJurisdictionAllowed`, sem armazenar PII.
- Estados cobertos: `NONE` (`W3`), `APPROVED` (`W1`, `W2`, `W6`, `W7`, `W8`), `REVOKED` (`W4`), `APPROVED` com expiração automática (`W5`, `W9`).

#### 2.3 Transferência direta entre clientes — ✅ ATENDIDO
- `RegulatedToken.transfer` e `transferFrom` passam por `_update()` → `complianceEngine.validateTransfer(...)`.
- Confirmado on-chain na Base Sepolia pela Prova 1 (`0x7272295e10a2b477ce5302bb5e40bdb9a4586e9a4acb02a25da0edc01ad3fb8a`, bloco `66609358`, `10 EURt` `W1 → W2`, `status = 0x1`) e na UI via [`DirectTransferTab.tsx`](../web/src/components/tabs/DirectTransferTab.tsx).

#### 2.4 Mercado secundário simples de moedas tokenizadas — ✅ ATENDIDO
- [`contracts/src/SecondaryMarket.sol`](../contracts/src/SecondaryMarket.sol) implementa `createOffer` (escrow `baseToken`), `submitBid` (escrow `grossPrice + buyerFee`), `acceptBid` (revalidação bilateral dinâmica via `complianceEngine().validateTransfer` para ambas as pernas + CEI + `ReentrancyGuard` + DvP atômico + envio de `platformFee` ao `feeCollector`), além de `cancelOffer`, `expireOffer`, `cancelBid`, `rejectBid` e `refundBid`.
- Confirmado on-chain na Base Sepolia pelas Provas 3a (`0x6e0af9f6...8e55`), 3b (`0xcd89c305...c68a`) e 3c (`0x06ca35cc...d686`, `OfferSettled` com `sellerNet = 32,178300 USDt` e `platformFee = 0,323400 USDt`) e na UI em [`SecondaryMarketTab.tsx`](../web/src/components/tabs/SecondaryMarketTab.tsx).

#### 2.5 Transações aprovadas e bloqueadas visíveis no explorador — ✅ ATENDIDO
- **Aprovadas (`status = 0x1`):** registradas com hashes, blocos, gas e links Basescan em [`docs/06-deploy-e-provas-onchain.md`](./06-deploy-e-provas-onchain.md#L145-L160) (Provas 1, 2, 3a–3c, 4a–4b e aprovações ERC-20) e exibidas dinamicamente com link de comprovante na trilha de eventos de [`AuditAndProofsTab.tsx`](../web/src/components/tabs/AuditAndProofsTab.tsx#L1961-L2027).
- **Bloqueadas/revertidas (`status = 0x0`):** gravadas em [`contracts/deployments/84532.blocked-proofs.json`](../contracts/deployments/84532.blocked-proofs.json) e exibidas com badge `REVERTED (status = 0)` + seletor + link direto Basescan na Aba 4 ([`AuditAndProofsTab.tsx`](../web/src/components/tabs/AuditAndProofsTab.tsx#L1758-L1847)):
  - **Prova B1 (`SenderLockupActive`, `0x5afcd3c4`):** `0x2009d71c2eac6040a027ef7366199bdeedc6036d1d887f15004cdd528f0b10a0` (bloco `66608949`, `77.118` gas)
  - **Prova B2 (`RecipientNotRegistered`, `0x080dc241`):** `0x5b4932b215fb04548e95736cd0518f3495c643f7ba3f3658da430515aa1b9ae7` (bloco `66608966`, `72.064` gas)
- **Observação menor:** [`84532.proofs.json`](../contracts/deployments/84532.proofs.json) não inclui o campo `txHash` nas Provas 1–4, portanto os cards estáticos de Provas 1–3 na Aba 4 não exibem link direto para o Basescan (apenas os cards de B1/B2 e o feed dinâmico de eventos).

#### 2.6 Interface que explica o bloqueio em português — ✅ ATENDIDO
- **Catálogo unificado:** [`shared/errorCatalog.ts`](../shared/errorCatalog.ts) traduz todos os 14 códigos (`0..13`), decodifica `failureMask` multi-falha em lista ordenada, formata durações/valores até 6 decimais em pt-BR e cobre os 16 erros de `SecondaryMarket`.
- **Decodificação de reverts reais:** [`web/src/lib/errorDecoder.ts`](../web/src/lib/errorDecoder.ts) combina os 5 ABIs (`PROTOCOL_COMBINED_ABI`), extrai dados hexadecimais de revert recursivamente, decodifica via `viem.decodeErrorResult` e inclui 13 erros adicionais (`EXTRA_CONTRACT_ERRORS`: `IdentityRegistry`, `ReserveAttestation`, `AccessControlUnauthorizedAccount`, `ERC20InsufficientBalance`, `ERC20InsufficientAllowance`, `EnforcedPause`, `ExpectedPause`).
- **Typecheck verificado ao vivo:** `npm run typecheck` passou com `0` erros em `@rwa/shared` e `@rwa/web`.

#### 2.7 Testes unitários de cada regra — ✅ ATENDIDO
Execução real comprovada nesta auditoria via `forge test --root contracts --gas-report`:
- **Resultado global:** **11 suítes, 119 testes passaram, 0 falharam, 0 pulados** (`30,43s`).
- **Detalhamento por suíte:**
  - [`SetupSmoke.t.sol`](../contracts/test/SetupSmoke.t.sol): **4/4 PASS**
  - [`IdentityRegistry.t.sol`](../contracts/test/unit/IdentityRegistry.t.sol): **16/16 PASS**
  - [`ComplianceEngine.t.sol`](../contracts/test/unit/ComplianceEngine.t.sol): **34/34 PASS** (testes individuais `test_Code0_OK` até `test_Code13_ReserveAttestationInvalidOnMint`, fronteiras atômicas e de segundo exato, `M1..M6`, `auditTransferAttempt`, isenções)
  - [`RegulatedToken.t.sol`](../contracts/test/unit/RegulatedToken.t.sol): **14/14 PASS**
  - [`SecondaryMarket.t.sol`](../contracts/test/unit/SecondaryMarket.t.sol): **29/29 PASS** (DvP, 5 marcos temporais, 3 faixas de alerta, revogação/expiração/carência/concentração antes do aceite, dupla liquidação, regressões `AUD-01`/`AUD-06`)
  - [`ReserveAttestation.t.sol`](../contracts/test/unit/ReserveAttestation.t.sol): **10/10 PASS**

---

### Nível 3 — Difícil (Ir além)

#### 3.1 Regras configuráveis por um gestor sem programar — ⚠️ PARCIAL
- **Configurável hoje pela UI (`web/`):**
  - Em [`ComplianceSimulatorTab.tsx`](../web/src/components/tabs/ComplianceSimulatorTab.tsx):
    - Pausar/Despausar **apenas `EURt`** (linhas 387–434);
    - Permitir/Bloquear **apenas a jurisdição fixa `ISO 999`** (linhas 436–492);
    - Sobre **apenas `W1..W9`**: `revokeIdentity` (motivo fixo `DEMO_REVOKE_W*`), `setIdentity` (reaprovar com `+365d` fixos), `renewKyc` (`+365d` fixos) e `setLockup` (toggle fixo `0` vs `12d 4h`).
  - Em [`AuditAndProofsTab.tsx`](../web/src/components/tabs/AuditAndProofsTab.tsx): publicar atestação com 3 presets fixos (`100%`, `120%`, `95%`), rodar watchdog e despausar manualmente por token.
- **Exige CLI/script/chamada direta ao contrato (NÃO existe na UI nem em [`execute/route.ts`](../web/src/app/api/sandbox/execute/route.ts#L474-L496)):**
  - `ComplianceEngine.setMaxConcentrationBps(newBps, reason)` (apenas exibido como leitura na Aba 4);
  - `ComplianceEngine.setEnforceConcentrationOnMint(enforced)`;
  - `ComplianceEngine.setSystemExempt` / `setEscrowContract`;
  - `SecondaryMarket.setFeeConfig(sellerFeeBps, buyerFeeBps, primaryFeeBps, feeCollector)` (apenas leitura na Aba 4);
  - `SecondaryMarket.setPairAllowed(baseToken, quoteToken, allowed)`;
  - `ReserveAttestation.setAutoPauseEnabled(token, enabled, reason)`;
  - `RegulatedToken.setComplianceEngine` / `setReserveAttestation`;
  - `IdentityRegistry`: gerenciar qualquer jurisdição ISO além de `999`, cadastrar/editar carteiras reais arbitrárias (fora de `W1..W9`) ou escolher valores livres de `lockupUntil` e `kycExpiresAt`;
  - Pausa emergencial de `USDt` e `GBPt` no painel de governança (hoje só há toggle direto para `EURt`).
- **Hardcoded nos contratos:** `MAX_PENALTY_BPS = 500`, `EARLY_EXIT_WINDOW = 150 days`, `MAX_FEE_BPS = 1_000` em [`SecondaryMarket.sol`](../contracts/src/SecondaryMarket.sol#L30-L36), `decimals() = 6` e a ordem de avaliação em `ComplianceEngine` v1.

#### 3.2 Fuzzing e invariantes de segurança documentadas — ✅ ATENDIDO
- **Configuração em [`contracts/foundry.toml`](../contracts/foundry.toml#L16-L22):** `[fuzz] runs = 256`; `[invariant] runs = 128, depth = 50, fail_on_revert = false`.
- **Execução real comprovada:**
  - [`ComplianceFuzz.t.sol`](../contracts/test/fuzz/ComplianceFuzz.t.sol): **3/3 PASS** (`3 × 256 = 768` runs — `FUZZ-01..03`)
  - [`EconomicsFuzz.t.sol`](../contracts/test/fuzz/EconomicsFuzz.t.sol): **2/2 PASS** (`2 × 256 = 512` runs — `FUZZ-04..05`)
  - [`ReserveAttestationFuzz.t.sol`](../contracts/test/fuzz/ReserveAttestationFuzz.t.sol): **2/2 PASS** (`2 × 256 = 512` runs — `FUZZ-06..07`)
  - [`ProtocolInvariants.t.sol`](../contracts/test/invariant/ProtocolInvariants.t.sol): **PASS** (`INV-01..INV-06` + `invariant_CallSummary`, `128 runs × 50 depth = 6.400 calls`, `reverts: 0`, mais `test_ZeroTrappedFundsUnderAdverseConditions` para `INV-07` e telemetria)
  - [`ReserveAttestationInvariants.t.sol`](../contracts/test/invariant/ReserveAttestationInvariants.t.sol): **2/2 PASS** (`invariant_INV08_ReserveBackingAutoPauseAndManualRecovery` com `128 runs`, `6.400 calls`, `reverts: 0` + teste determinístico de ciclo completo)
- **Documentação formal:** [`docs/05-invariantes-e-testes.md`](./05-invariantes-e-testes.md) documenta integralmente `INV-01..INV-08`, `FUZZ-01..FUZZ-07`, as 18 ações do `ProtocolHandler` e ghost variables.

#### 3.3 Papéis e atualização segura das regras — ⚠️ PARCIAL
- **Pontos fortes implementados:**
  - 5 papéis segregados via OpenZeppelin `AccessControl` v5: `DEFAULT_ADMIN_ROLE`, `COMPLIANCE_ROLE`, `ISSUER_ROLE`, `GOVERNANCE_ROLE`, `ATTESTER_ROLE`;
  - Sanity checks (`newBps` em `1..10_000`, `MAX_FEE_BPS = 1_000`, `kycExpiresAt > now`, `validUntil > now`, `reason` não vazio);
  - Upgrade modular seguro via Strategy + ERC-165 (`setComplianceEngine`, `setReserveAttestation`, `engineVersion++`) e eventos auditáveis completos;
  - Privilégio mínimo em [`ReserveAttestation.sol`](../contracts/src/ReserveAttestation.sol#L14-L18) (jamais chama `unpause()`).
- **Lacunas reais de segurança/centralização identificadas:**
  1. **Sem `TimelockController` on-chain:** citado apenas como recomendação de produção em [`docs/04-governanca-e-auditoria.md`](./04-governanca-e-auditoria.md#L13), mas não existe nenhum contrato de timelock no repositório; trocas de `ComplianceEngine`, taxas ou concentração valem no mesmo bloco sem delay.
  2. **Centralização total no deploy de testnet:** em [`DeployProtocol.s.sol`](../contracts/script/DeployProtocol.s.sol#L42-L95), a mesma EOA `deployer` (`0x4089cf9E3a63835646543D17a1B600d14d5Ed61b`) recebe simultaneamente **todos os 5 papéis** nos 7 contratos implantados na Base Sepolia (ponto único de falha / SPOF).
  3. **Sem transferência de admin em 2 etapas:** usa `AccessControl` simples em vez de `AccessControlDefaultAdminRules`.
  4. **Achado `AUD8-01` aberto:** em [`ReserveAttestation.sol`](../contracts/src/ReserveAttestation.sol#L309-L324), `regToken.pause()` sem `try/catch` fará `publishAttestation` reverter se `GOVERNANCE_ROLE` do módulo for revogado antes de desativar `autoPauseEnabled`.

#### 3.4 Análise de gás — ❌ FALTANDO
- **Ausências comprovadas no repositório:** não existe `contracts/.gas-snapshot`, não há alvo de relatório de gás no [`Makefile`](../Makefile) nem documento em `docs/` comparando custos medidos das operações críticas e impacto quantitativo em L1 vs. L2 (apenas justificativas textuais breves em [`01-regras-e-compliance.md`](./01-regras-e-compliance.md#L13-L14) e [`03-modelo-economico.md`](./03-modelo-economico.md#L203)).
- **Medição real obtida nesta auditoria (`forge test --root contracts --gas-report`):**

| Contrato / Operação | Deploy Cost (gas) / Size (bytes) | Min | Avg | Median | Max |
|---|---:|---:|---:|---:|---:|
| `IdentityRegistry` (deploy) | `1.149.545` / `5.458 B` | — | — | — | — |
| `ComplianceEngine` (deploy) | `2.177.139` / `10.223 B` | — | — | — | — |
| `RegulatedToken` (deploy) | `1.307.281` / `6.784 B` | — | — | — | — |
| `SecondaryMarket` (deploy) | `2.890.024` / `13.522 B` | — | — | — | — |
| `ReserveAttestation` (deploy) | `1.118.127` / `5.164 B` | — | — | — | — |
| `RegulatedToken.transfer` | — | `46.081` | `71.982` | `72.076` | `101.063` |
| `RegulatedToken.transferFrom` | — | `56.671` | `82.667` | `81.224` | `107.104` |
| `RegulatedToken.mint` | — | `24.430` | `81.358` | `81.068` | `107.175` |
| `SecondaryMarket.createOffer` | — | `28.159` | `189.134` | `247.514` | `280.295` |
| `SecondaryMarket.submitBid` | — | `29.291` | `123.888` | `38.245` | `294.312` |
| `SecondaryMarket.acceptBid` (DvP) | — | `28.999` | `58.170` | `31.474` | `254.393` |
| `ReserveAttestation.publishAttestation` | — | `24.850` | `89.746` | `61.039` | `146.604` |
| `ReserveAttestation.checkAndEnforceReserve` | — | `21.592` | `39.536` | `37.399` | `64.850` |

> [!NOTE]
> No ciclo completo de uma operação no mercado secundário (`approve` + `createOffer` + `approve` + `submitBid` + `acceptBid`), o consumo real observado em Base Sepolia (`84532`) é ~`880.000` gas. Em L1 a `20 gwei` e ETH a \$3.000, o custo de gás seria ~\$52,80 — inviabilizando uma receita total de spread de \$0,3234 em varejo (`30 EURt`), enquanto na Base L2 o custo permanece em frações de centavo. Essa análise quantitativa ainda precisa ser formalizada em documento próprio + `.gas-snapshot`.

#### 3.5 Regra econômica testada em simulação + tese de não-canibalização — ⚠️ PARCIAL
- **Atendido:**
  - Tese escrita estruturada de não-canibalização em [`docs/03-modelo-economico.md`](./03-modelo-economico.md#L197-L204) (5 argumentos: estoque secundário finito, efeito liquidez aumentando conversão primária, receita `1,00%` vs `0,50%` com AUM preservado, autocorreção no Dia 165, economia de gás em L2).
  - Verificação unitária e fuzz da fórmula pontual (`evaluateProposalEconomics` / `calculateEarlyExitPenaltyBps`) em [`SecondaryMarket.t.sol`](../contracts/test/unit/SecondaryMarket.t.sol#L433-L590) e [`EconomicsFuzz.t.sol`](../contracts/test/fuzz/EconomicsFuzz.t.sol).
- **Lacunas encontradas:**
  1. **Ausência de simulação executável de mercado/coortes (Python/TS/Solidity):** não há script de simulação temporal (ex.: 180 dias, múltiplos clientes, fluxos de entrada primária, taxa de saída antecipada e matching secundário) validando quantitativamente que o secundário não esvazia a entrada primária e analisando sensibilidade de `sellerFeeBps`/`buyerFeeBps`/`primaryFeeBps`/penalidade.
  2. **Ausência de modelagem explícita de deságio de câmbio futuro (*forward discount*):** o modelo atual calcula apenas penalidade linear de resgate antecipado + spread; não incorpora explicitamente diferencial de taxa de juros / curva de câmbio futuro ($F_t = S \cdot \frac{1 + r_{\text{USD}} \cdot t/360}{1 + r_{\text{EUR}} \cdot t/360}$) na comparação de deságio.

#### 3.6 Prova de lastro (serviço + custodiante simulado + atestação + pausa de novas emissões) — ⚠️ PARCIAL
Análise separada por subcomponente:
- **(a) Serviço/bot/script automatizado + custodiante simulado — ❌ FALTANDO:** Não existe nenhum serviço off-chain, worker, script periódico ou custodiante simulado (mock/JSON/API) independente que leia a posição custodiada, compare automaticamente com `totalSupply()` on-chain e publique atestações. Hoje existe apenas o seed estático ([`SeedProtocol.s.sol`](../contracts/script/SeedProtocol.s.sol)) e publicação manual via clique em 3 presets (`HEALTHY_100`, `HEALTHY_120`, `DEFICIT_95`) em [`AuditAndProofsTab.tsx`](../web/src/components/tabs/AuditAndProofsTab.tsx#L841-L927) e [`execute/route.ts`](../web/src/app/api/sandbox/execute/route.ts#L1488-L1616), que apenas multiplicam `totalSupply` por `100%`/`120%`/`95%`.
- **(b) Atestação on-chain (`ReserveAttestation`) — ✅ ATENDIDO:** [`contracts/src/ReserveAttestation.sol`](../contracts/src/ReserveAttestation.sol) publica e armazena `ReserveReport`, emite `ReserveAttested`, expõe `isReserveValid`/`getReserveHealth` e está implantado e verificado na Base Sepolia (`0x8cAa4ab7861D4Eb6DdbC2d789d90227718db3FC8`).
- **(c) Pausa de novas emissões (`mint`) vs. pausa global — ✅ ATENDIDO (com nuance):**
  - **Bloqueio exclusivo de `mint` (Regra 5 / Código `13`):** em [`ComplianceEngine.sol`](../contracts/src/ComplianceEngine.sol#L356-L358) e [`L537-L557`](../contracts/src/ComplianceEngine.sol#L537-L557), `_evaluateReserveAttestation` roda **somente quando `from == address(0)` (`mint`)**, revertendo com `ReserveAttestationInvalid` sem afetar transferências caso `autoPauseEnabled == false`.
  - **Pausa global automática (`autoPauseEnabled == true`, padrão no deploy):** em [`ReserveAttestation.sol`](../contracts/src/ReserveAttestation.sol#L309-L324) e `checkAndEnforceReserve` ([`L172-L211`](../contracts/src/ReserveAttestation.sol#L172-L211)), déficit ou expiração chama `IRegulatedToken(token).pause()`, bloqueando **`mint`, `burn`, `transfer`, `transferFrom` e `acceptBid`** (`TokenPaused`). Ou seja, o contrato suporta ambos os modos, mas no deploy padrão um déficit congela também transferências/resgates (não apenas `mint`), e o toggle `setAutoPauseEnabled` não está exposto na UI.

---

## 3. Verificação de Gaps Críticos

Todos os itens classificados como ⚠️ PARCIAL ou ❌ FALTANDO (concentrados no **Nível 3 — Difícil**; Níveis 1 e 2 estão 100% atendidos):

1. **❌ FALTANDO — Análise de gás (Nível 3.4):** Não existe `contracts/.gas-snapshot`, nem script automatizado de medição, nem documento comparando custos de gás das operações críticas e impacto financeiro em L1 vs. L2 frente à margem de spread (`1,00%`).
2. **⚠️ PARCIAL — Serviço automatizado + Custodiante simulado na Prova de Lastro (Nível 3.6a):** A camada on-chain (`ReserveAttestation`) está pronta, mas falta o **serviço off-chain/bot** e a **fonte de custódia simulada** (mock/JSON/API) que compare `totalSupply` on-chain com a reserva do custodiante e dispare atestações/watchdog automaticamente.
3. **⚠️ PARCIAL — Painel de configuração de regras sem programar (Nível 3.1):** A UI hoje funciona como simulador com presets fixos (`EURt` pause, ISO `999`, ações fixas em `W1..W9`), mas não permite a um gestor configurar via interface `maxConcentrationBps`, `enforceConcentrationOnMint`, `setFeeConfig`, `setPairAllowed`, `setAutoPauseEnabled`, jurisdições arbitrárias, nem cadastrar/editar carteiras livres com datas/prazos customizados.
4. **⚠️ PARCIAL — Simulação econômica executável + deságio de câmbio futuro (Nível 3.5):** Existe teste unitário/fuzz da fórmula individual e tese escrita, mas falta um script de simulação executável (ex.: 180 dias / coortes / sensibilidade) validando quantitativamente a não-canibalização e incorporando explicitamente o componente de deságio de câmbio futuro (*forward discount*).
5. **⚠️ PARCIAL — Timelock e segregação real de papéis no deploy (Nível 3.3):** Falta um `TimelockController` (ou atraso on-chain para mudanças estruturais) e `AccessControlDefaultAdminRules` (2-step admin); além disso, no deploy da Base Sepolia uma única EOA `deployer` acumula todos os 5 papéis, e o achado `AUD8-01` (`pause()` sem `try/catch` em `_publishAttestation`) segue apenas documentado.

> [!TIP]
> **Gap cosmético no Nível 2.5:** incluir os `txHash` das Provas 1–4 em `84532.proofs.json` e renderizar os links diretos do Basescan nos cards estáticos da Aba 4, seguindo o mesmo padrão já aplicado em B1 e B2.

---

## 4. Plano de Ação Priorizado

Ordenado do **maior impacto na avaliação** para o **menor impacto**:

### Prioridade 1 — Criar Análise de Gás Formal + Snapshot *(elimina o único ❌ FALTANDO)*
- **Objetivo:** Produzir medição reprodutível de gás e análise técnica L1 vs. L2 vinculada à viabilidade econômica do spread de `1,00%`.
- **Arquivos a tocar/criar:**
  - `contracts/.gas-snapshot` (gerado via `forge snapshot --root contracts`);
  - `docs/08-analise-de-gas.md` (tabela de deployment e funções críticas, comparação quantitativa Base Sepolia L2 vs. Ethereum L1 em diferentes preços de gás e break-even da operação de varejo de `30 EURt`);
  - [`Makefile`](../Makefile) e [`README.md`](../README.md) (adicionar alvo `make gas-report` / `make gas-snapshot` e link para `docs/08-analise-de-gas.md`).

### Prioridade 2 — Implementar Serviço Automatizado de Prova de Lastro + Custodiante Simulado *(fecha Nível 3.6)*
- **Objetivo:** Substituir o acionamento puramente manual por um pipeline off-chain real de reconciliação `custodiante simulado ↔ totalSupply on-chain → ReserveAttestation`.
- **Arquivos a tocar/criar:**
  - `scripts/custodian/mock-custodian.json` (estado simulado de reservas por ativo `EURt`/`USDt`/`GBPt` + metadados técnicos Zero PII);
  - `scripts/custodian/reserve-attester-service.mjs` (serviço CLI com modo `--once` e `--watch --interval 60s` usando `viem`, lendo `totalSupply()` on-chain vs. `mock-custodian.json`, calculando `reportHash = keccak256(...)`, chamando `publishAttestation` quando houver mudança/vencimento próximo e `checkAndEnforceReserve` em déficit/expiração);
  - `web/src/app/api/custodian/route.ts` *(opcional para demo web)* expondo a posição simulada do custodiante e permitindo disparar 1 ciclo de reconciliação na Aba 4 ([`AuditAndProofsTab.tsx`](../web/src/components/tabs/AuditAndProofsTab.tsx));
  - [`docs/07-prova-de-lastro-e-pausa-automatica.md`](./07-prova-de-lastro-e-pausa-automatica.md) e [`package.json`](../package.json) (documentar arquitetura do serviço e script `npm run reserve:reconcile`).

### Prioridade 3 — Expandir Painel de Governança Sem Código na UI *(fecha Nível 3.1)*
- **Objetivo:** Permitir que o gestor configure todas as regras parametrizáveis on-chain diretamente em `web/`, sem recorrer a CLI ou editar código.
- **Arquivos a tocar/criar:**
  - [`ComplianceSimulatorTab.tsx`](../web/src/components/tabs/ComplianceSimulatorTab.tsx) ou novo subpainel `web/src/components/tabs/GovernanceConfigPanel.tsx`: formulários com validação para `setMaxConcentrationBps`, `setEnforceConcentrationOnMint`, `setFeeConfig` (`sellerFeeBps`, `buyerFeeBps`, `primaryFeeBps`), `setPairAllowed`, `setAutoPauseEnabled`, pausa para `EURt`/`USDt`/`GBPt`, gestão de qualquer código ISO de jurisdição, e formulário para cadastrar/editar qualquer carteira EVM (jurisdição, `lockupUntil` e `kycExpiresAt` customizados);
  - [`web/src/app/api/sandbox/execute/route.ts`](../web/src/app/api/sandbox/execute/route.ts) (adicionar ações `ADMIN` com sanity checks rígidos e limites de demo para evitar vandalismo na testnet pública, mantendo assinatura direta via MetaMask sem restrições artificiais).

### Prioridade 4 — Simulação Econômica Executável Multi-Coorte + Deságio de Câmbio Futuro *(fecha Nível 3.5)*
- **Objetivo:** Comprovar quantitativamente a tese de não-canibalização e testar spread, penalidade e deságio de câmbio futuro em cenários simulados reproduzíveis.
- **Arquivos a tocar/criar:**
  - `scripts/simulate-economics.mjs` (ou `scripts/simulate_economics.py`): simulação executável de 180 dias com múltiplos cenários (base, stress de resgate, variação de spread `25–150 bps`, penalidade `2%–8%`, e incorporação explícita de diferencial de juros / deságio de câmbio futuro EUR/USD), imprimindo tabela comparativa de Volume Primário, Volume Secundário, AUM retido, Receita Total da Estrutura e Ganho Líquido de Vendedores/Compradores;
  - [`docs/03-modelo-economico.md`](./03-modelo-economico.md) (adicionar subseção com a fórmula de câmbio futuro / *forward discount* e os resultados reproduzíveis da simulação);
  - [`package.json`](../package.json) (script `npm run simulate:economics`).

### Prioridade 5 — Fortalecer Governança e Atualização Segura das Regras *(fecha Nível 3.3)*
- **Objetivo:** Eliminar o risco de alteração imediata sem delay e demonstrar segregação real de papéis no deploy.
- **Arquivos a tocar/criar:**
  - [`contracts/script/DeployProtocol.s.sol`](../contracts/script/DeployProtocol.s.sol) e [`contracts/script/ProtocolScriptBase.sol`](../contracts/script/ProtocolScriptBase.sol): suportar endereços distintos (via `.env` ou índices HD separados em testnet) para `COMPLIANCE_ROLE`, `ISSUER_ROLE`, `GOVERNANCE_ROLE` e `ATTESTER_ROLE`, e opcionalmente implantar OpenZeppelin `TimelockController` como titular de `GOVERNANCE_ROLE` para mudanças estruturais (`setComplianceEngine`, `setMaxConcentrationBps`, `setFeeConfig`);
  - `contracts/test/unit/GovernanceTimelock.t.sol` (testar fila `schedule` → delay → `execute` de atualização do `ComplianceEngine` e parâmetros de regras);
  - [`contracts/src/ReserveAttestation.sol`](../contracts/src/ReserveAttestation.sol) *(opcional se houver novo deploy)*: mitigar `AUD8-01` com `try regToken.pause() {} catch { emit AutoPauseFailed(...); }`;
  - [`docs/04-governanca-e-auditoria.md`](./04-governanca-e-auditoria.md) (atualizar matriz de papéis e endereços segregados).

### Prioridade 6 — Polimento de Evidências na UI *(melhoria rápida no Nível 2.5)*
- **Objetivo:** Exibir `txHash` e link direto para o Basescan também nos cards estáticos de Provas 1, 2 e 3 na Aba 4.
- **Arquivos a tocar:**
  - [`scripts/sync-deployments.mjs`](../scripts/sync-deployments.mjs) (enriquecer `proofs` a partir de `contracts/broadcast/GenerateProofs.s.sol/<chainId>/run-latest.json` com `txHash` e `explorerUrl`);
  - [`web/src/config/deployments.generated.ts`](../web/src/config/deployments.generated.ts) e [`web/src/components/tabs/AuditAndProofsTab.tsx`](../web/src/components/tabs/AuditAndProofsTab.tsx#L1653-L1755).
