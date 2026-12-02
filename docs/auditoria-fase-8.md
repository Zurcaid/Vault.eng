# Relatório de Auditoria Técnica e de Segurança — Fase 8 (Prova de Lastro, Pausa Automática & Go-Live Base Sepolia + Vercel)

> **Data:** 2026-12-02  
> **Papel:** Auditoria Principal de Segurança de Smart Contracts (Solidity / OpenZeppelin v5 / Foundry) e Full-Stack Web3 (Next.js 15 / React 19 / viem v2 / wagmi v2 / Vercel Serverless)  
> **Escopo & Método:** Auditoria rigorosa somente-leitura sobre todo o escopo introduzido e integrado na **Fase 8 (Nível Difícil)** e suas interações com o núcleo auditado das Fases 1 a 7: contrato [`ReserveAttestation.sol`](../contracts/src/ReserveAttestation.sol), interface [`IReserveAttestation.sol`](../contracts/src/interfaces/IReserveAttestation.sol), integridade dos 4 contratos centrais (`IdentityRegistry.sol`, `ComplianceEngine.sol`, `RegulatedToken.sol`, `SecondaryMarket.sol`), suítes de testes unitários/fuzzing/invariante ([`ReserveAttestation.t.sol`](../contracts/test/unit/ReserveAttestation.t.sol), [`ReserveAttestationFuzz.t.sol`](../contracts/test/fuzz/ReserveAttestationFuzz.t.sol), [`ReserveAttestationInvariants.t.sol`](../contracts/test/invariant/ReserveAttestationInvariants.t.sol)), scripts de deploy e seed ([`ProtocolScriptBase.sol`](../contracts/script/ProtocolScriptBase.sol), [`DeployProtocol.s.sol`](../contracts/script/DeployProtocol.s.sol), [`SeedProtocol.s.sol`](../contracts/script/SeedProtocol.s.sol)), sincronização de ABIs/deployments (`web/src/abi/*`, `web/src/config/deployments.generated.ts`), API Sandbox ([`execute/route.ts`](../web/src/app/api/sandbox/execute/route.ts)), frontend ([`AuditAndProofsTab.tsx`](../web/src/components/tabs/AuditAndProofsTab.tsx), [`errorDecoder.ts`](../web/src/lib/errorDecoder.ts)) e documentação (`docs/04..07`, `README.md`).  
> **Verificações executadas:** `git diff` sobre os 4 contratos centrais e `IReserveAttestation.sol` (`0` linhas alteradas), `forge build --root contracts` (`0` warnings em `contracts/src/`), `forge test --root contracts` (**118/118 PASS** em **11 suítes**; `ReserveAttestationInvariantsTest`: `128 runs`, `6.400 calls`, `0 reverts`, `0 discards`; `ProtocolInvariantsTest`: `128 runs`, `6.400 calls`, `0 reverts`), checagem automatizada de paridade de ABIs (**10/10 ABIs**, `0` drift), `npm run typecheck && npm run build` (`exit 0`, `0` erros), varredura de segredos em `web/.next/static/` (`0` ocorrências), validação de links internos em toda a documentação atualizada (`0` links quebrados) e evidências E2E completas no Anvil (`31337`).

---

## 1. Veredito Geral para Go-Live Único Final (Base Sepolia + Vercel)

**`[APROVADO COM RESSALVAS MENORES]`**

Não há achados **`CRÍTICO`** ou **`ALTO`**: os 4 contratos centrais auditados (`IdentityRegistry`, `ComplianceEngine`, `RegulatedToken`, `SecondaryMarket`) e `IReserveAttestation` permanecem com **0 linhas alteradas**, o princípio de privilégio mínimo em `ReserveAttestation.sol` está íntegro (única chamada externa mutável é `IRegulatedToken(token).pause()`), os **118/118 testes Foundry** passam com **0 warnings** em `contracts/src/`, os **10 ABIs** possuem **0 drift** e o build de produção Next.js está limpo com **0 segredos** no bundle estático. As ressalvas registradas abaixo (`1 MÉDIO` operacional e `3 BAIXO` de borda/polimento) não bloqueiam `make deploy-base-sepolia` + Vercel, mas ficam documentadas com correções pontuais opcionais.

---

## 2. Tabela de Achados por Severidade

| ID | Severidade | Eixo | Arquivo / Local | Descrição Objetiva do Problema | Correção Recomendada |
|---|---|---|---|---|---|
| **AUD8-01** | `MÉDIO` | Eixo 1 | [`ReserveAttestation.sol`](../contracts/src/ReserveAttestation.sol#L309-L324) (`_publishAttestation`) | Quando `autoPauseEnabled[token] == true` e há déficit (`attestedReserve < currentSupply`) com `!regToken.paused()`, `_publishAttestation` executa `regToken.pause()` diretamente (sem `try/catch`). Se a governança revogar `GOVERNANCE_ROLE` do contrato `ReserveAttestation` no token sem antes chamar `setAutoPauseEnabled(token, false, reason)`, a chamada `regToken.pause()` reverterá com `AccessControlUnauthorizedAccount`, fazendo **toda a transação `publishAttestation()` reverter** e impedindo gravar o relatório de déficit on-chain para bloquear novos `mint`s (Camada 1 / Código `13`). *Mitigação existente:* `DeployProtocol.s.sol` concede `GOVERNANCE_ROLE` atomicamente durante o deploy nos 3 tokens (`EURt`, `USDt`, `GBPt`). | Manter o comportamento *fail-fast* (que assegura atomicidade estrita da pausa quando a política está ativa) e registrar em [`docs/07-prova-de-lastro-e-pausa-automatica.md`](./07-prova-de-lastro-e-pausa-automatica.md) o procedimento operacional obrigatório de desabilitar `setAutoPauseEnabled(token, false, reason)` antes de revogar `GOVERNANCE_ROLE`; alternativamente (em versão futura), envolver `pause()` em `try/catch` com evento `AutoPauseFailed`. |
| **AUD8-02** | `BAIXO` | Eixo 4 | [`execute/route.ts`](../web/src/app/api/sandbox/execute/route.ts#L1451-L1508) (`publishAttestation`) | Caso `publishAttestation` seja chamada contra um token ainda com `totalSupply === 0n` (cenário pré-seed), os 3 presets derivam `attestedReserve = 0n` (`(0n * 95n) / 100n == 0n`, `(0n * 120n) / 100n == 0n`), e para `DEFICIT_95` a resposta retorna mensagem fixa afirmando que a pausa automática foi acionada mesmo quando `0 < 0` é falso (ou quando o token já estava pausado / `autoPauseEnabled == false`). Não causa `HTTP 500`, apenas imprecisão textual em estado não populado. | Adicionar guarda `if (totalSupply === 0n)` retornando `HTTP 400` limpo (`"Token ainda sem oferta circulante para simulação de lastro."`) e consultar `paused()` pós-recibo para ajustar dinamicamente a mensagem de `DEFICIT_95`. |
| **AUD8-03** | `BAIXO` | Eixo 5 | [`AuditAndProofsTab.tsx`](../web/src/components/tabs/AuditAndProofsTab.tsx#L112-L129), [`L868-L895`](../web/src/components/tabs/AuditAndProofsTab.tsx#L868-L895) | (1) Ao acionar `"Reatestar com Folga (120%)"`, a badge de saúde exibe o texto fixo `"LASTRO 100% VÁLIDO"` enquanto o KPI logo abaixo exibe `120,00%`. (2) Em `formatCoveragePctPtBr`, `Number((attestedReserve * 10_000n) / currentSupply)` é exato para valores operacionais do protocolo, mas retornaria `Infinity` para um valor extremo próximo a `type(uint256).max` (sem crash, pois `barWidthPct` é limitado a `100`, porém exibindo `"∞%"`). | Exibir `"LASTRO VÁLIDO (${coverage.label})"` quando `coverage.pctNumber > 100` (mantendo `"LASTRO 100% VÁLIDO"` em `100%`) e aplicar teto seguro de `bigint` antes da conversão para `Number(...)` em `formatCoveragePctPtBr`. |
| **AUD8-04** | `BAIXO` | Eixos 1 e 2 | [`ReserveAttestation.sol`](../contracts/src/ReserveAttestation.sol#L113-L134) (`setAutoPauseEnabled`) e [`ReserveAttestation.t.sol`](../contracts/test/unit/ReserveAttestation.t.sol) | `setAutoPauseEnabled` valida `token != address(0)`, mas não verifica `token.code.length > 0`; um endereço EOA cadastrado por erro de `GOVERNANCE_ROLE` provocaria revert bruto ao chamar `totalSupply()`/`paused()`. Além disso, os cenários de borda *"segunda atestação em déficit com token já pausado"* (protegido na L312 por `!regToken.paused()`, evitando `EnforcedPause()`) e `attestedReserve == 0` já são exercitados no fuzzing (`FUZZ-06`/`07`) e em `INV-08`, mas não possuem teste unitário dedicado explícito em `ReserveAttestation.t.sol`. | Opcionalmente adicionar 1 teste unitário em `ReserveAttestation.t.sol` validando explicitamente `attestedReserve == 0` (perda total) e publicação consecutiva de déficit com `token.paused() == true`, sem necessidade de alterar o contrato. |
| **AUD8-05** | `INFO` | Eixo 2 | [`ReserveAttestationInvariants.t.sol`](../contracts/test/invariant/ReserveAttestationInvariants.t.sol#L14-L213) | Verificação anti-tautologia aprovada: os 7 seletores de `ReserveAttestationHandler` executaram `6.400` chamadas uniformemente distribuídas (`878..932` chamadas cada, `0` reverts, `0` discards), cobrindo `mint` válido/inválido, `burn`, `transfer` em pausa, `warp`, `watchdog` e `unpause` manual. Embora não haja `invariant_CallSummary` impresso, `test_INV08_FullReserveLifecycleDeterministicCheck` valida deterministicamente todo o ciclo. | Informativo; nenhuma ação obrigatória. |
| **AUD8-06** | `INFO` | Eixo 5 | [`AuditAndProofsTab.tsx`](../web/src/components/tabs/AuditAndProofsTab.tsx#L370-L443), [`eventLogs.ts`](../web/src/lib/eventLogs.ts) | A adição de `AutoPauseTriggered` (Lote 1: 4 filtros) e `ReserveAttested` (Lote 2: 3 filtros) preservou integralmente os **2 lotes sequenciais (`AUD7-05`)** com `chunkSize = 5_000n`, `maxChunks = 6` e fallback de subdivisão/degradação graciosa em `eventLogs.ts`. Em Base Sepolia recém-implantada, dispara apenas 4 + 3 = 7 requisições `eth_getLogs` em duas ondas, minimizando risco de `HTTP 429`. | Informativo; estratégia adequada ao RPC público da Base Sepolia. |

---

## 3. Matriz de Coerência da Fase 8 (6 Eixos)

| Eixo | Escopo Auditado | Status | Evidência Objetiva das Verificações Executadas |
|---|---|---|---|
| **Eixo 1** | Integridade dos 4 contratos auditados + `ReserveAttestation.sol` (ERC-165, Least Privilege, fronteiras) | **RESSALVA** *(AUD8-01, AUD8-04)* | `git diff contracts/src/IdentityRegistry.sol contracts/src/ComplianceEngine.sol contracts/src/RegulatedToken.sol contracts/src/SecondaryMarket.sol contracts/src/interfaces/IReserveAttestation.sol` → **vazio (`0` linhas)**. `supportsInterface` retorna `true` para `IReserveAttestation`/`IAccessControl`/`IERC165` e `false` para `0xffffffff`. `attestReserve` (L141) e `publishAttestation` (L152) compartilham integralmente `_publishAttestation` com `onlyRole(ATTESTER_ROLE)`. Privilégio mínimo verificado: única chamada mutável externa em todo o contrato é `IRegulatedToken(token).pause()` (L208 e L322); zero `unpause`, `setComplianceEngine`, `setReserveAttestation`, `grantRole` ou `delegatecall`. Fronteira `nowTs < report.validUntil` 100% consistente entre `isAttestationFresh`, `isReserveValid`, `getReserveHealth`, `checkAndEnforceReserve`, `ComplianceEngine.sol`, `docs/07` e UI. Watchdog *permissionless* imune a griefing e idempotente. |
| **Eixo 2** | Rigor dos testes (Unitários, `FUZZ-06`/`07` e Invariante `INV-08`) | **OK** | `forge test --root contracts` → **118/118 PASS** em **11 suítes** (`9` unitários em `ReserveAttestation.t.sol` + `2×256 = 512` fuzz runs em `ReserveAttestationFuzz.t.sol` + `128×50 = 6.400` chamadas em `ReserveAttestationInvariants.t.sol` com `0` reverts/`0` discards + `105` testes prévios). Zero `vm.expectRevert()` genérico — 100% dos reverts validam seletores tipados. Fronteiras exatas (`10.000` vs `+1`, `validUntil - 1` vs `validUntil`), bloqueio de `transfer`/`transferFrom`/`acceptBid` e recuperação manual-only comprovados. |
| **Eixo 3** | Pipeline de Deploy, Seed 1:1, ABIs e Deployments | **OK** | [`DeployProtocol.s.sol`](../contracts/script/DeployProtocol.s.sol#L90-L110) implanta `ReserveAttestation`, ativa `setAutoPauseEnabled`, concede `GOVERNANCE_ROLE` e conecta `setReserveAttestation` nos 3 tokens dentro de `vm.startBroadcast` (habilitando `--verify` automático no Basescan/Etherscan). [`SeedProtocol.s.sol`](../contracts/script/SeedProtocol.s.sol#L121-L178) publica lastro 1:1 de `10.000,000000` (`+30d`) na Etapa A.5 antes dos `mint`s da Etapa B e aplica `shortExpiry` a `W5`/`W9` apenas nas 2 últimas transações da Etapa C (imune a `AUD6-01`). Verificação automatizada: **`ABI_COUNT=10 DRIFT=0`**. [`deployments.generated.ts`](../web/src/config/deployments.generated.ts) limpo (`31337`, `84532`, `11155111` em `null`). |
| **Eixo 4** | Segurança da API Sandbox ([`execute/route.ts`](../web/src/app/api/sandbox/execute/route.ts)) | **RESSALVA** *(AUD8-02)* | `publishAttestation` rejeita `W1..W9` com **`HTTP 403`** (L485–495), valida `preset` estritamente contra `HEALTHY_100 \| HEALTHY_120 \| DEFICIT_95` (`HTTP 400`), retorna `HTTP 400` se `reserveAttestation === null`, deriva `attestedReserve` e `reportHash` (`keccak256`) exclusivamente no servidor (Zero PII). `checkAndEnforceReserve` aceita `W1..W9` ou `ADMIN` e trata falta de ETH de gás amigavelmente (`HTTP 200` com mensagem PT-BR, nunca `HTTP 500`). `togglePause` mantém compatibilidade total com `paused: boolean` explícito (Aba 3) e toggle automático quando omitido, restrito a `ADMIN`. Travas `AUD7-02`, `FIN-01` e `FIN-02` intactas. |
| **Eixo 5** | Frontend ([`AuditAndProofsTab.tsx`](../web/src/components/tabs/AuditAndProofsTab.tsx) & [`errorDecoder.ts`](../web/src/lib/errorDecoder.ts)) | **RESSALVA** *(AUD8-03)* | Regra de Hooks React 19 (`AUD7-01`) respeitada: todos os hooks (`usePublicClient`, `useWriteContract`, `useState` ×4, `useEffect`, `useQuery` ×2) antecedem `if (!isDeployed) return <EmptyDeploymentNotice />` (L610). Fallback seguro quando `reserveAttestation === null` (sem chamadas RPC a `address(0)`). Controles funcionais em Sandbox e MetaMask (validando `hasRole` on-chain) e desabilitados em Somente Leitura. `feedback` limpo ao trocar rede/modo/token e dados recarregados após cada transação. `errorDecoder.ts` inclui `ReserveAttestationAbi` e traduções PT-BR (`InvalidTokenAddress`, `InvalidReportHash`, `InvalidValidityWindow`). |
| **Eixo 6** | Documentação, Links Internos e Build Final | **OK** | Script de links internos em `README.md` e `docs/04..07` → **`broken=0`**. Contagens (`118` testes, `11` suítes, `10` ABIs, `FUZZ-01..07`, `INV-01..08`) 100% coerentes. [`docs/06-deploy-e-provas-onchain.md`](./06-deploy-e-provas-onchain.md#L108) já inclui a linha de `ReserveAttestation` na tabela da Base Sepolia. `forge build` (`0` warnings em `contracts/src/`), `npm run typecheck && npm run build` (`0` erros) e `CLEAN_STATIC_BUNDLE: 0 secrets` validados ao vivo. |

---

## 4. Evidências Consolidadas das Verificações Executadas

### 4.1 Compilação, Testes e Higiene (Execução Somente-Leitura)

| Verificação | Comando | Resultado Observado |
|---|---|---|
| Integridade dos 4 contratos auditados + `IReserveAttestation` | `git diff contracts/src/IdentityRegistry.sol contracts/src/ComplianceEngine.sol contracts/src/RegulatedToken.sol contracts/src/SecondaryMarket.sol contracts/src/interfaces/IReserveAttestation.sol` | **Vazio (`0` linhas)** |
| Compilação Solidity (`0.8.24` / `cancun`) | `forge build --root contracts` | **Sucesso (`0` warnings em `contracts/src/`)** |
| Suíte completa Foundry (Unitários + Fuzz + Invariantes) | `forge test --root contracts` | **118/118 PASS** em **11 suítes** (`0` failed, `0` skipped; `12.800` chamadas de invariante com `0` reverts) |
| Paridade de ABIs (`contracts/out/` ↔ `web/src/abi/`) | Script Node read-only | **`ABI_COUNT=10 DRIFT=0`** |
| Typecheck + Build de Produção Next.js 15 | `npm run typecheck && npm run build` | **Exit `0`** (`@rwa/shared` + `@rwa/web`, 4 rotas geradas) |
| Varredura de segredos no bundle cliente | `grep -RInE "..." web/.next/static/` | **`CLEAN_STATIC_BUNDLE: 0 secrets`** |
| Integridade de links internos na documentação | Script Node read-only (`README.md`, `docs/04..07`) | **`broken=0`** |

### 4.2 Distribuição das 6.400 Chamadas do `ReserveAttestationHandler` (`INV-08` — 128 runs × 50 depth)

| Seletor do Handler | Calls | Reverts | Discards |
|---|---:|---:|---:|
| `actBurn` | 919 | 0 | 0 |
| `actManualGovernanceUnpause` | 939 | 0 | 0 |
| `actMint` | 878 | 0 | 0 |
| `actPublishAttestation` | 922 | 0 | 0 |
| `actTransfer` | 911 | 0 | 0 |
| `actWarpTime` | 932 | 0 | 0 |
| `actWatchdog` | 899 | 0 | 0 |
| **Total (`INV-08`)** | **6.400** | **0** | **0** |

### 4.3 Evidência E2E Local no Anvil (`31337` — Pré-Go-Live)

1. **Deploy + Seed 1:1:** `ReserveAttestation` implantado em `0x0165878A594ca255338adfa4d48449f69242Eb8F`; pós-seed validado via `cast call`: `EURt.totalSupply() == 10000000000`, `isReserveValid(EURt, 10000000000) == true`, `isReserveValid(EURt, 10000000001) == false`.
2. **Provas On-Chain:** `GenerateProofs --slow` (Provas 1–4) e `broadcast-blocked-proof.sh anvil` (Provas B1 e B2 mineradas com `status = 0x0`) concluídos com sucesso.
3. **Validação da API Sandbox (`POST /api/sandbox/execute`):**
   - `publishAttestation` (`ADMIN`, `EURt`, `DEFICIT_95`) → `HTTP 200`, `receiptStatus: "success"`, `EURt.paused() == true`.
   - `transfer` (`W1 → W2`, `1000000`, `forceDirect: true`) → `HTTP 200`, `receiptStatus: "reverted"`, `errorName: "TokenPaused"` decodificado em PT-BR.
   - `publishAttestation` (`ADMIN`, `EURt`, `HEALTHY_100`) → `HTTP 200`, `receiptStatus: "success"`, `EURt.paused() == true` (zero auto-unpause).
   - `togglePause` (`ADMIN`, `EURt`) → `HTTP 200`, `receiptStatus: "success"`, `EURt.paused() == false` (retomada manual).
   - `publishAttestation` (`persona: "W1"`) → **`HTTP 403`** (bloqueio administrativo confirmado).
   - `checkAndEnforceReserve` (`persona: "W2"`, `EURt`) → `HTTP 200`, `receiptStatus: "success"` (watchdog *permissionless* idempotente).

---

## 5. Plano de Ação (Opcional Antes de `make deploy-base-sepolia`)

Não há bloqueadores para o deploy único final na **Base Sepolia (`84532`) + Vercel**. Caso deseje incorporar os 3 ajustes pontuais opcionais (sem alterar nem recompilar `ReserveAttestation.sol`):

1. **`AUD8-02` ([`web/src/app/api/sandbox/execute/route.ts`](../web/src/app/api/sandbox/execute/route.ts#L1451-L1508)):** retornar `HTTP 400` limpo se `totalSupply === 0n` em `publishAttestation` e adaptar a mensagem de `DEFICIT_95` conforme `paused()` pós-recibo.
2. **`AUD8-03` ([`web/src/components/tabs/AuditAndProofsTab.tsx`](../web/src/components/tabs/AuditAndProofsTab.tsx#L112-L129) e [`L868-L876`](../web/src/components/tabs/AuditAndProofsTab.tsx#L868-L876)):** exibir `"LASTRO VÁLIDO (${coverage.label})"` quando `coverage.pctNumber > 100` e capar `bps` antes de `Number(...)` em `formatCoveragePctPtBr`.
3. **`AUD8-01` ([`docs/07-prova-de-lastro-e-pausa-automatica.md`](./07-prova-de-lastro-e-pausa-automatica.md)):** acrescentar nota operacional na Seção 1 orientando a desabilitar `setAutoPauseEnabled(token, false, reason)` antes de eventual revogação de `GOVERNANCE_ROLE` do contrato `ReserveAttestation`.

### Sequência Oficial do Go-Live Único Final
1. Configurar `.env` com `DEPLOYER_PRIVATE_KEY`, `DEMO_MNEMONIC`, `FUND_DEMO_WALLETS_ETH=0.001` e `ETHERSCAN_API_KEY`.
2. Executar `make deploy-base-sepolia` (implanta e verifica todos os contratos incluindo `ReserveAttestation`, publica lastro 1:1 + carteiras `W1..W9`, gera Provas 1–4 e B1–B2 e atualiza `web/src/config/deployments.generated.ts` com `31337: null`).
3. Preencher endereços e links do Basescan em [`docs/06-deploy-e-provas-onchain.md`](./06-deploy-e-provas-onchain.md), marcar a Fase 6 no [`README.md`](../README.md), validar `npm run build` e publicar na **Vercel**.
