# 07 — Prova de Lastro On-Chain (`ReserveAttestation`) e Pausa Automática

Este documento detalha a implementação da **Fase 8 (Nível Difícil)**: o módulo plug-in **`ReserveAttestation.sol`** (`contracts/src/ReserveAttestation.sol`), acoplado ao protocolo regulado sem qualquer alteração nos 4 contratos centrais já auditados (`IdentityRegistry.sol`, `ComplianceEngine.sol`, `RegulatedToken.sol` e `SecondaryMarket.sol`).

> [!IMPORTANT]
> **Garantia de Integridade Arquitetural (Zero Modificação do Núcleo):**
> Toda a Fase 8 acopla-se exclusivamente pelos ganchos previstos desde a Fase 1/3:
> - Interface **`IReserveAttestation`** validada via **ERC-165** em `RegulatedToken.setReserveAttestation(address, string)`;
> - **Regra 5 (`Código 13` / `0x1000`)** já residente no `ComplianceEngine._evaluateReserveAttestation()`;
> - Superfície **`Pausable`** (`pause()`) já residente no `RegulatedToken`.

---

## 1. Arquitetura Plug-in Zero-Redeployment e Privilégio Mínimo (Least Privilege)

O `ReserveAttestation` herda `AccessControl` (OpenZeppelin v5.1.0, que já inclui `ERC165`) e implementa integralmente `IReserveAttestation`:

1. **Verificação Estrita ERC-165:**
   - `supportsInterface(bytes4 interfaceId)` retorna `true` para `type(IReserveAttestation).interfaceId`, `type(IAccessControl).interfaceId` e `type(IERC165).interfaceId`, e `false` para `0xffffffff`.
   - Ao executar `token.setReserveAttestation(address(reserveAttestation), reason)`, o `RegulatedToken` valida via `ERC165Checker.supportsInterface(...)` antes de gravar o ponteiro.
2. **Papéis RBAC Segregados (`AccessControl`):**
   - `DEFAULT_ADMIN_ROLE`: administração de papéis.
   - `ATTESTER_ROLE` (`keccak256("ATTESTER_ROLE")`): oráculo ou auditor técnico independente autorizado a publicar atestações via `attestReserve(...)` / `publishAttestation(...)`.
   - `GOVERNANCE_ROLE` (`keccak256("GOVERNANCE_ROLE")`): habilita ou desabilita a política de pausa automática por token via `setAutoPauseEnabled(token, enabled, reason)`.
3. **Zero PII (Privacidade / LGPD):**
   - Armazena apenas `attestedReserve` (6 casas decimais), `attestedAt`, `validUntil`, `auditor` (endereço EVM), `reportHash` (`bytes32` do relatório técnico off-chain) e `reportCount[token]`.
   - Nenhuma validação possui *backdoor* temporal (`validUntil` deve ser estritamente `> block.timestamp` e `reportHash != bytes32(0)`).
4. **Privilégio Mínimo Estrito (`PAUSER_ROLE` apenas) + Mitigação `AUD8-01`:**
   - O contrato `ReserveAttestation` recebe **exclusivamente `PAUSER_ROLE`** em cada token (`EURt`, `USDt`, `GBPt`) — **jamais `GOVERNANCE_ROLE`**.
   - As chamadas `regToken.pause()` dentro de `_publishAttestation()` e `checkAndEnforceReserve()` são protegidas por **`try/catch`**: se `PAUSER_ROLE` for revogada antes de desabilitar `autoPauseEnabled`, o contrato emite `AutoPauseFailed(token, reason, timestamp)` **sem reverter `publishAttestation()`**, preservando intacto o bloqueio de novos `mint`s (Camada 1 / Código `13`) sem risco de DoS.
   - O código-fonte de `ReserveAttestation.sol` **jamais** expõe ou invoca `unpause()`, `setComplianceEngine()` ou `setReserveAttestation()`.
   - **Recuperação institucional segura:** após qualquer incidente de déficit ou expiração, publicar uma nova atestação saudável restaura `healthy == true`, mas **mantém o token pausado** até que `GOVERNANCE_ROLE` (`ProtocolTimelock`) execute `unpause()`.

---

## 1.5 Distinção entre Bloqueio Exclusivo de `mint` (Código `13`) vs. Pausa Global Automática

| Modo de Política (`autoPauseEnabled[token]`) | Comportamento em Déficit ou Expiração | Novas Emissões (`mint`) | Transferências P2P & Secundário | Alterável Sem Código na UI? |
|---|---|---:|---:|---|
| **`false` (Bloqueio Exclusivo de Emissões)** | Regra 5 (`ComplianceEngine._evaluateReserveAttestation`, Código `13`) bloqueia exclusivamente `mint` (`from == address(0)`). | **Bloqueadas (`ReserveAttestationInvalid`)** | **Continuam ativas** | Sim (via Timelock no Painel de Governança) |
| **`true` (Pausa Global Emergencial — padrão no deploy)** | Além do Código `13`, `publishAttestation` ou o watchdog `checkAndEnforceReserve` chamam `token.pause()`. | **Bloqueadas (`TokenPaused`)** | **Pausadas até reatestação + `unpause()`** | Sim (via Timelock no Painel de Governança) |

---

## 2. Proteção em Duas Camadas (Prevenção no `mint` + Pausa Automática)

```mermaid
flowchart TD
    ATT["ATTESTER_ROLE publica atestação<br/>publishAttestation(token, attestedReserve, validUntil, reportHash)"] --> CHECK_DEF{"autoPauseEnabled[token]<br/>e attestedReserve < totalSupply?"}
    CHECK_DEF -->|"Sim (Déficit Imediato)"| PAUSE_DEF["Emite AutoPauseTriggered(RESERVE_DEFICIT)<br/>e chama token.pause() atomicamente"]
    CHECK_DEF -->|"Não (Lastro >= Supply)"| HEALTHY["Lastro válido enquanto block.timestamp < validUntil"]

    MINT["ISSUER_ROLE tenta token.mint(to, amount)"] --> RULE5["ComplianceEngine — Regra 5 (Código 13 / 0x1000)<br/>isReserveValid(token, totalSupply + amount)"]
    RULE5 -->|"attestedReserve < supply+amount<br/>ou expirada"| REV_MINT["REVERT: ReserveAttestationInvalid"]
    RULE5 -->|"Válida e vigente"| OK_MINT["Mint autorizado"]

    TIME["Tempo avança: block.timestamp >= validUntil"] --> WD["Qualquer conta/keeper/UI (Permissionless)<br/>checkAndEnforceReserve(token)"]
    WD -->|"Expirada / Déficit / Sem atestação (supply > 0)"| PAUSE_WD["Emite AutoPauseTriggered(...)<br/>e chama token.pause() (idempotente)"]

    PAUSE_DEF --> RECOVER["Recuperação Institucional Segura"]
    PAUSE_WD --> RECOVER
    RECOVER --> STEP1["1. ATTESTER_ROLE publica nova atestação válida<br/>(token PERMANECE pausado — zero auto-unpause)"]
    STEP1 --> STEP2["2. GOVERNANCE_ROLE humano chama token.unpause()"]
    STEP2 --> RESUME["Transferências e SecondaryMarket restaurados"]
```

### Precedência de Diagnóstico (`AutoPauseReason`)

A função de leitura única `getReserveHealth(address token)` e o watchdog *permissionless* `checkAndEnforceReserve(address token)` avaliam a saúde na seguinte precedência determinística:

1. `report.attestedAt == 0` → `AutoPauseReason.NO_ATTESTATION` *(o watchdog só pausa se `currentSupply > 0`, evitando pausa espúria antes do seed inicial)*.
2. `isReserveValid(token, currentSupply) == true` → `healthy = true`, `AutoPauseReason.NONE`.
3. `report.attestedReserve < currentSupply` → `AutoPauseReason.RESERVE_DEFICIT` *(prevalece sobre expiração caso ambos ocorram simultaneamente)*.
4. `block.timestamp >= report.validUntil` → `AutoPauseReason.ATTESTATION_EXPIRED`.

Quando `autoPauseEnabled[token] == false`, publicar déficit registra o relatório e bloqueia novos `mint`s (Camada 1 — Código `13`), mas não pausa transferências secundárias automaticamente.

---

## 3. Serviço Automatizado Off-Chain + Custodiante Simulado (`mock-custodian.json`)

Para fechar integralmente o pipeline de Prova de Lastro ponta a ponta (off-chain → on-chain), o protocolo inclui:

1. **Fonte de Custódia Simulada ([`scripts/custodian/mock-custodian.json`](../scripts/custodian/mock-custodian.json)):** armazena a posição agregada (Zero PII) por ativo (`EURt`, `USDt`, `GBPt`), `custodianId`, `accountRef`, `reserveAmountAtomic`, `snapshotId` e `coverageTargetBps`.
2. **Serviço / Bot Automatizado ([`scripts/custodian/reserve-attester-service.mjs`](../scripts/custodian/reserve-attester-service.mjs)):**
   - Executa reconciliação contínua (`--watch --interval 60`) ou pontual (`--once`, com suporte a `--dry-run` e `--chain base-sepolia|anvil|sepolia`):
     ```bash
     npm run reserve:reconcile -- --once --dry-run
     npm run reserve:reconcile -- --once --chain base-sepolia
     npm run reserve:reconcile -- --watch --interval 60 --chain base-sepolia
     ```
   - Compara `totalSupply()` on-chain e a última atestação em `ReserveAttestation` contra `mock-custodian.json`, gera `reportHash = keccak256(...)` determinístico e assina `publishAttestation(...)` exclusivamente com a conta segregada **`ATTESTER_ROLE` (índice HD `#13`)**, acionando também `checkAndEnforceReserve(token)` quando houver déficit/expiração pendente de enforcement.
3. **API Serverless & Integração na UI ([`web/src/app/api/custodian/route.ts`](../web/src/app/api/custodian/route.ts) + Aba 4):**
   - `GET /api/custodian?chainId=84532` expõe a comparação em tempo real **Custodiante Simulado vs. Supply On-Chain**;
   - `POST /api/custodian` permite simular variação de reserva no custodiante (em memória, 100% compatível com o filesystem *read-only* da Vercel) e disparar 1 ciclo real de reconciliação `Custodiante → On-Chain` via `ATTESTER_ROLE`.

---

## 4. Pipeline de Deploy, Seed 1:1 e Modo Sandbox Seguro

- **`DeployProtocol.s.sol`:** implanta `ReserveAttestation(adminDelay, deployer, attesterRole#13, deployer)`, habilita `setAutoPauseEnabled(token, true, ...)`, concede exclusivamente **`PAUSER_ROLE`** ao módulo nos 3 tokens, conecta `token.setReserveAttestation(...)` e entrega `GOVERNANCE_ROLE` exclusivamente ao `ProtocolTimelock`.
- **`SeedProtocol.s.sol` (Etapa A.5 — assinada por `ATTESTER_ROLE` #13 antes da Etapa B de `mint` por `ISSUER_ROLE` #11):** publica atestação inicial 1:1 de **`10.000,000000`** com validade `now + 30 days` para `EURt`, `USDt` e `GBPt`.
- **Frontend (Aba 4 — `AuditAndProofsTab.tsx`):** exibe o comparativo **Custodiante Simulado vs. Supply On-Chain**, índice de cobertura (`%`), botão de **Reconciliação (Custodiante → On-Chain)**, simulações de déficit/reatestação, watchdog *permissionless* e retomada via governança (`ProtocolTimelock`).

---

## 4. Resumo da Verificação Automatizada (Foundry)

| Suíte | Arquivo | Escopo | Quantidade | Status |
|---|---|---|---:|---|
| **Unitários** | `contracts/test/unit/ReserveAttestation.t.sol` | ERC-165, RBAC, validações, Regra 5 (Código `13`), pausa automática em déficit (`transfer`/`transferFrom`/`acceptBid`), perda total (`0`) e déficit consecutivo já pausado, watchdog em expiração/ausência + idempotência, recuperação manual-only e política desabilitada | **10 testes** | **PASS** |
| **Stateless Fuzzing** | `contracts/test/fuzz/ReserveAttestationFuzz.t.sol` | `FUZZ-06` (paridade `isReserveValid` ↔ `simulateTransfer` ↔ `mint`) e `FUZZ-07` (auto-pausa garantida em déficit/expiração) | **2 testes × 256 runs (512 runs)** | **PASS** |
| **Stateful Invariant (`INV-08`)** | `contracts/test/invariant/ReserveAttestationInvariants.t.sol` | `ReserveAttestationHandler` (7 ações aleatórias, 128 runs × 50 depth = **6.400 chamadas**) + validação determinística do ciclo completo | **2 testes** *(1 invariante + 1 ciclo completo)* | **PASS** |
