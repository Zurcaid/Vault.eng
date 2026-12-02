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
4. **Privilégio Mínimo (Least Privilege) no `RegulatedToken`:**
   - O contrato `ReserveAttestation` recebe `GOVERNANCE_ROLE` em cada token (`EURt`, `USDt`, `GBPt`) **unicamente** para acionar `IRegulatedToken(token).pause()`.
   - O código-fonte de `ReserveAttestation.sol` **jamais** expõe ou invoca `unpause()`, `setComplianceEngine()` ou `setReserveAttestation()`.
   - **Recuperação institucional segura:** após qualquer incidente de déficit ou expiração, publicar uma nova atestação saudável (`100%` ou `120%`) restaura `healthy == true`, mas **mantém o token pausado** até que um operador/multisig humano com `GOVERNANCE_ROLE` execute `unpause()` manualmente.

> [!NOTE]
> **Procedimento Operacional de Revogação de Papel (`AUD8-01`):**
> Como `_publishAttestation()` executa `IRegulatedToken(token).pause()` em modo *fail-fast* quando `autoPauseEnabled[token] == true` e há déficit, caso a governança precise revogar `GOVERNANCE_ROLE` do contrato `ReserveAttestation` em algum token no futuro, ela deve **primeiro** chamar `setAutoPauseEnabled(token, false, reason)`. Isso garante que futuras publicações de déficit não revertam por `AccessControlUnauthorizedAccount` e continuem gravando o relatório para bloquear novos `mint`s (Camada 1 / Código `13`).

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

## 3. Pipeline de Deploy, Seed 1:1 e Modo Sandbox Seguro

- **`DeployProtocol.s.sol`:** implanta `ReserveAttestation(deployer, deployer, deployer)`, habilita `setAutoPauseEnabled(token, true, ...)` para `EURt`/`USDt`/`GBPt`, concede `GOVERNANCE_ROLE` ao módulo e conecta `token.setReserveAttestation(address(reserveAttestation), ...)`, gravando o endereço em `contracts/deployments/<chainId>.json`.
- **`SeedProtocol.s.sol` (Etapa A.5 — antes da Etapa B de `mint`):** publica atestação inicial 1:1 de **`10.000,000000`** (`10_000_000_000`) com validade `now + 30 days` para cada ativo antes de cunhar os `10.000` tokens, comprovando lastro exato de `100,00%` desde o bloco inicial.
- **API Sandbox (`POST /api/sandbox/execute`):**
  - `publishAttestation` — **exclusiva de `persona: "ADMIN"`** (tentativa com `W1..W9` retorna **`HTTP 403`**). Aceita apenas presets fixos (`HEALTHY_100`, `HEALTHY_120`, `DEFICIT_95`) e deriva `attestedReserve` e `reportHash` estritamente no servidor a partir do `totalSupply` e do bloco atual (**Zero PII / Anti-Abuso**).
  - `checkAndEnforceReserve` — aceita qualquer persona (`W1..W9` ou `ADMIN`), demonstrando a natureza *permissionless* do watchdog.
- **Frontend (Aba 4 — `AuditAndProofsTab.tsx`):**
  - Exibe índice de cobertura (`%`), barra comparativa Lastro vs. Oferta Circulante, `reportHash` (cópia/tooltip), `validUntil` (`America/Sao_Paulo`), status `autoPauseEnabled` e badges de saúde.
  - Disponibiliza botões interativos de simulação de déficit (`95%`), reatestação (`100%` / `120%`), despausa manual de governança (destacada quando `paused && healthy`) e execução do watchdog *permissionless*, além dos eventos `AutoPauseTriggered` e `ReserveAttested` na linha do tempo paginada (mantendo 2 lotes sequenciais — `AUD7-05`).

---

## 4. Resumo da Verificação Automatizada (Foundry)

| Suíte | Arquivo | Escopo | Quantidade | Status |
|---|---|---|---:|---|
| **Unitários** | `contracts/test/unit/ReserveAttestation.t.sol` | ERC-165, RBAC, validações, Regra 5 (Código `13`), pausa automática em déficit (`transfer`/`transferFrom`/`acceptBid`), perda total (`0`) e déficit consecutivo já pausado, watchdog em expiração/ausência + idempotência, recuperação manual-only e política desabilitada | **10 testes** | **PASS** |
| **Stateless Fuzzing** | `contracts/test/fuzz/ReserveAttestationFuzz.t.sol` | `FUZZ-06` (paridade `isReserveValid` ↔ `simulateTransfer` ↔ `mint`) e `FUZZ-07` (auto-pausa garantida em déficit/expiração) | **2 testes × 256 runs (512 runs)** | **PASS** |
| **Stateful Invariant (`INV-08`)** | `contracts/test/invariant/ReserveAttestationInvariants.t.sol` | `ReserveAttestationHandler` (7 ações aleatórias, 128 runs × 50 depth = **6.400 chamadas**) + validação determinística do ciclo completo | **2 testes** *(1 invariante + 1 ciclo completo)* | **PASS** |
