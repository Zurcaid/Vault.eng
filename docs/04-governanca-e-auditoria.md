# 04 — Governança Auditável, Controle de Acesso (RBAC) e Trilha de Bloqueios

Este documento define o modelo de governança on-chain baseado em **OpenZeppelin `AccessControl` v5**, o versionamento auditável do motor de regras (`IComplianceEngine`), a expiração automática de credenciais e a arquitetura em duas camadas que concilia **revert estrito na EVM** com **rastreabilidade completa de tentativas bloqueadas**.

---

## 1. Separação de Papéis (RBAC — OpenZeppelin v5 + `AccessControlDefaultAdminRules` + `ProtocolTimelock`)

Nenhuma chave única acumula funções operacionais de compliance, emissão monetária, governança estrutural e atestação de lastro. Todos os 5 contratos centrais herdam **`AccessControlDefaultAdminRules`** (transferência de `DEFAULT_ADMIN_ROLE` em **2 etapas** com atraso obrigatório de **48 horas** / `172.800s` — `beginDefaultAdminTransfer` → espera → `acceptDefaultAdminTransfer`), e o **`ProtocolTimelock`** (`TimelockController`) atua como titular exclusivo de `GOVERNANCE_ROLE` para alterações estruturais e `unpause()`.

| Papel (`bytes32`) | Definição Solidity | Titular em Base Sepolia (`84532`) | Responsabilidades Exclusivas | Princípio de Segregação |
|---|---|---|---|---|
| **`DEFAULT_ADMIN_ROLE`** | `0x0000...0000` (`AccessControlDefaultAdminRules`) | `0x4089cf9E...d5Ed61b` (`ADMIN` / Deployer; transferência 2-step 48h) | Conceder/revogar papéis operacionais (`grantRole`/`revokeRole`). | Em produção: **Multisig Safe 3/5** com delay de 48h na sucessão. Não executa KYC, `mint` nem mudanças de regras. |
| **`COMPLIANCE_ROLE`** | `keccak256("COMPLIANCE_ROLE")` | `0xD61484a1...6b1372b1` (HD `#10`) | Cadastrar/atualizar carteiras no `IdentityRegistry`, definir `lockupUntil` e `kycExpiresAt`, revogar carteiras (`revokeIdentity`), gerenciar `allowedJurisdictions`. | Não pode emitir/queimar tokens, pausar ativos nem trocar o `ComplianceEngine`. |
| **`ISSUER_ROLE`** | `keccak256("ISSUER_ROLE")` | `0x0f1C94f6...71b9153` (HD `#11`) | Executar `mint` (emissão primária) e `burn` (resgate/queima) no `RegulatedToken`. | Não pode aprovar carteiras nem relaxar regras de compliance (sofre validação do `ComplianceEngine` e de `IReserveAttestation` no `mint`). |
| **`GOVERNANCE_ROLE`** *(Timelock)* | `keccak256("GOVERNANCE_ROLE")` | **`ProtocolTimelock`** (`0x7B3CeF6E...E939BFF9`), proposto/executado por `0x13EdDf9A...c857068` (HD `#12`) | Alterações estruturais sujeitas a **delay de timelock** (`15s` na Base Sepolia para demonstração; **`48h` (`172.800s`)** em produção/testes): `setComplianceEngine`, `setReserveAttestation`, `setMaxConcentrationBps`, `setEnforceConcentrationOnMint`, `setSystemExempt`, `setEscrowContract`, `setFeeConfig`, `setPairAllowed`, `setAutoPauseEnabled` e **`unpause()`**. | Toda mudança estrutural ou retomada pós-pausa é publicamente agendada (`CallScheduled`) antes da execução (`CallExecuted`), dando janela de auditoria e saída. |
| **`PAUSER_ROLE`** *(Emergencial)* | `keccak256("PAUSER_ROLE")` | `ReserveAttestation` (`0x92762Be7...BAde433f`) + Governança Emergencial (`0x13EdDf9A...c857068`, HD `#12`) | **Exclusivamente `pause()` imediato** no `RegulatedToken` (sem delay de timelock) em incidentes de segurança ou déficit/expiração de lastro. | **Privilégio mínimo:** `PAUSER_ROLE` pode pausar imediatamente, mas **jamais** pode chamar `unpause()`, alterar taxas ou trocar o motor de compliance. |
| **`ATTESTER_ROLE`** *(Fase 8)* | `keccak256("ATTESTER_ROLE")` | `0x3F6c316c...9fd3d404` (HD `#13`) | Publicar atestações técnicas de lastro (`attestReserve` / `publishAttestation`) no `ReserveAttestation` (Zero PII: saldo em custódia, validade e `reportHash`). | Não pode emitir/queimar tokens, aprovar identidades nem despausar tokens. |

### Matriz de Permissões por Contrato

| Função / Ação | Contrato | `DEFAULT_ADMIN` (2-step) | `COMPLIANCE` | `ISSUER` | `GOVERNANCE` (`ProtocolTimelock`) | `PAUSER_ROLE` | Público |
|---|---|:---:|:---:|:---:|:---:|:---:|:---:|
| `grantRole` / `revokeRole` / `beginDefaultAdminTransfer` | Todos | **Sim** | Não | Não | Não | Não | Não |
| `setIdentity` / `renewKyc` / `setLockup` / `revokeIdentity` | `IdentityRegistry` | Não | **Sim** | Não | Não | Não | Não |
| `setJurisdictionAllowed` | `IdentityRegistry` | Não | **Sim** | Não | Não | Não | Não |
| `setMaxConcentrationBps` / `setEnforceConcentrationOnMint` | `ComplianceEngine` | Não | Não | Não | **Sim (Timelock)** | Não | Não |
| `setSystemExempt` *(destinatários de sistema: `SecondaryMarket` e `feeCollector`)* | `ComplianceEngine` | Não | Não | Não | **Sim (Timelock)** | Não | Não |
| `setEscrowContract` *(escrow autorizado como remetente: exclusivamente `SecondaryMarket`)* | `ComplianceEngine` | Não | Não | Não | **Sim (Timelock)** | Não | Não |
| `setComplianceEngine` (upgrade versionado) | `RegulatedToken` | Não | Não | Não | **Sim (Timelock)** | Não | Não |
| `setReserveAttestation` | `RegulatedToken` | Não | Não | Não | **Sim (Timelock)** | Não | Não |
| `pause` *(pausa emergencial imediata)* | `RegulatedToken` | Não | Não | Não | Sim | **Sim (Imediato)** | Não |
| `unpause` *(retomada controlada)* | `RegulatedToken` | Não | Não | Não | **Sim (Timelock)** | Não | Não |
| `mint` / `burn` | `RegulatedToken` | Não | Não | **Sim** | Não | Não | Não |
| `setFeeConfig` / `setPairAllowed` | `SecondaryMarket` | Não | Não | Não | **Sim (Timelock)** | Não | Não |
| `setAutoPauseEnabled` *(política de auto-pausa)* | `ReserveAttestation` | Não | Não | Não | **Sim (Timelock)** | Não | Não |
| `attestReserve` / `publishAttestation` *(requer `ATTESTER_ROLE`)* | `ReserveAttestation` | Não | Não | Não | Não *(ATTESTER)* | Não | Não |
| `checkAndEnforceReserve` *(watchdog)* | `ReserveAttestation` | Sim | Sim | Sim | Sim | Sim | **Sim (permissionless)** |
| `simulateTransfer` / `canTransfer` | `ComplianceEngine` | Sim | Sim | Sim | Sim | Sim | **Sim (`view`)** |
| `auditTransferAttempt` | `ComplianceEngine` | Sim | Sim | Sim | Sim | Sim | **Sim (opt-in)** |

> [!CAUTION]
> **Segregação Estrita entre `setSystemExempt` e `setEscrowContract`:**
> - `setSystemExempt(account, true, reason)` isenta apenas regras de **destinatário** (KYC, jurisdição, concentração) para `SecondaryMarket` e `feeCollector`.
> - `setEscrowContract(account, true, reason)` delega checagem de **remetente** ao contrato de custódia e deve ser concedido **exclusivamente ao `SecondaryMarket` — jamais ao `feeCollector` ou a carteiras EOA**. Isso garante simultaneamente que (a) devoluções de principal (`cancelOffer`, `expireOffer`, `cancelBid`, `refundBid`) nunca deixem fundos presos caso o depositante seja revogado após entrar no escrow e (b) liquidações (`acceptBid`) sempre revalidem vendedor e comprador via `validateTransfer`.

---

## 2. Motor de Regras Versionável com Trilha de Auditoria

Regulamentações e políticas de risco evoluem ao longo do ciclo de vida de um ativo RWA. Em vez de usar proxies complexos no próprio saldo ERC-20 (que ampliam a superfície de ataque de *storage collision*), o protocolo adota o padrão **Strategy Modular Versionável**:

1. O `RegulatedToken` armazena:
   - `IComplianceEngine public complianceEngine;`
   - `uint256 public engineVersion;` *(inicia em `1` no `constructor`)*
2. Ao atualizar a política de regras, a governança implanta uma nova versão imutável do motor (ex.: `ComplianceEngineV2`) e chama:
   ```solidity
   function setComplianceEngine(address newEngine, string calldata reason) external;
   ```
3. **Pré-condições obrigatórias on-chain:**
   - Chamador possui `GOVERNANCE_ROLE`.
   - `newEngine != address(0)` e `newEngine != address(complianceEngine)`.
   - `bytes(reason).length > 0` (justificativa técnica obrigatória na trilha de auditoria).
   - Verificação de interface via ERC-165 (`IERC165(newEngine).supportsInterface(type(IComplianceEngine).interfaceId) == true`), garantindo que o contrato de destino implementa o protocolo esperado antes da troca.
4. **Efeitos e Evento Auditável:**
   - Incrementa `engineVersion` (`1 → 2 → 3...`).
   - Atualiza `complianceEngine = IComplianceEngine(newEngine)`.
   - Emite `ComplianceEngineUpgraded`:
     ```solidity
     event ComplianceEngineUpgraded(
         uint256 indexed version,
         address indexed oldEngine,
         address indexed newEngine,
         string reason,
         address updatedBy,
         uint64 timestamp
     );
     ```

> [!NOTE]
> **Nota Técnica de EVM (`LOG4` — Limite de 3 Campos `indexed`):**
> Na arquitetura da EVM, cada evento não-anônimo dispõe de no máximo **4 tópicos**: `topic0` (hash da assinatura do evento) + **até 3 parâmetros `indexed`**. Por essa razão, `version`, `oldEngine` e `newEngine` são indexados para buscas rápidas em exploradores/indexadores, enquanto `reason`, `updatedBy` e `timestamp` são gravados no campo `data` do log — mantendo todos os 6 atributos exigidos com 100% de compatibilidade de compilação em `solc ^0.8.24`.

### Padrão Unificado de Eventos Auditáveis
Toda alteração de estado regulatório no protocolo segue o mesmo padrão (quem alterou, o quê mudou, motivo técnico sem PII e `uint64 timestamp`):
- **`IdentityRegistry`:**
  - `IdentityUpdated(address indexed wallet, IdentityStatus status, uint16 jurisdiction, uint64 lockupUntil, uint64 kycExpiresAt, address indexed updatedBy, uint64 timestamp)`
  - `IdentityRevoked(address indexed wallet, string reason, address indexed revokedBy, uint64 timestamp)`
  - `JurisdictionUpdated(uint16 indexed jurisdiction, bool allowed, address indexed updatedBy, uint64 timestamp)`
- **`ComplianceEngine`:**
  - `ConcentrationLimitUpdated(uint16 oldBps, uint16 newBps, string reason, address indexed updatedBy, uint64 timestamp)`
  - `MintConcentrationPolicyUpdated(bool enforced, address indexed updatedBy, uint64 timestamp)`
  - `SystemExemptionUpdated(address indexed account, bool exempt, string reason, address indexed updatedBy, uint64 timestamp)`
  - `EscrowContractUpdated(address indexed account, bool isEscrow, string reason, address indexed updatedBy, uint64 timestamp)`
- **`RegulatedToken`:**
  - `ComplianceEngineUpgraded(uint256 indexed version, address indexed oldEngine, address indexed newEngine, string reason, address updatedBy, uint64 timestamp)`
  - `ReserveAttestationUpdated(address indexed oldAttestation, address indexed newAttestation, string reason, address updatedBy, uint64 timestamp)`
- **`ReserveAttestation` (Fase 8):**
  - `ReserveAttested(address indexed token, uint256 attestedReserve, uint64 validUntil, address indexed auditor, bytes32 reportHash, uint64 timestamp)`
  - `AutoPausePolicyUpdated(address indexed token, bool enabled, address indexed governance, string reason, uint64 timestamp)`
  - `AutoPauseTriggered(address indexed token, AutoPauseReason indexed reason, uint256 currentSupply, uint256 attestedReserve, uint64 validUntil, address indexed triggeredBy, uint64 timestamp)`

---

## 3. Expiração Automática de Credencial (`kycExpiresAt`)

Para eliminar o risco operacional de "esquecimento de revogação" quando um KYC vence:
- A expiração é avaliada **sob demanda (pull/lazy evaluation)** em toda chamada a `validateTransfer()` e `simulateTransfer()`:
  ```solidity
  bool expired = (record.status == IdentityStatus.APPROVED && block.timestamp >= record.kycExpiresAt);
  ```
- **Benefícios de segurança e governança:**
  1. **Custo zero de manutenção:** Não depende de *keepers*, bots ou transações cron para revogar milhares de carteiras vencidas.
  2. **Determinismo instantâneo:** No exato segundo `block.timestamp == kycExpiresAt`, a carteira deixa de poder enviar, receber ou liquidar ofertas no `SecondaryMarket`.
  3. **Renovação limpa:** Após revalidação off-chain, `COMPLIANCE_ROLE` chama `renewKyc(wallet, newKycExpiresAt)` (com `newKycExpiresAt > block.timestamp`), emitindo `IdentityUpdated` e restaurando a elegibilidade imediatamente.

---

## 4. Trilha de Auditoria de Bloqueios e "Botão de Tentativa Direta"

### A Nuance Técnica da EVM sobre Transações Revertidas
Na Ethereum Virtual Machine (EVM), quando um smart contract executa `revert`:
- **Toda alteração de estado é desfeita (atomic rollback)** — garantindo que nenhum token seja movimentado em caso de bloqueio.
- **Nenhum evento (`LOG0..LOG4`) é persistido** nos *receipts* da transação. Logo, um `RegulatedToken._update()` que faz `revert` **não consegue** emitir um evento `TransferBlocked` dentro da mesma chamada revertida.
- **O que fica registrado na blockchain:** A própria transação revertida (`status = 0`), o remetente, o `calldata` e o *Custom Error* de retorno permanecem imutáveis no bloco e inspecionáveis em exploradores (Etherscan / Basescan), porém **não são indexáveis via `eth_getLogs`**.

### Solução Arquitetural em Duas Camadas

Para conciliar **segurança inviolável (revert estrito)** com **histórico consultável de bloqueios na UI**, o sistema adota duas camadas complementares:

```mermaid
flowchart TD
    UI["Interface Web (dApp)"] -->|"1. Pré-voo em tempo real (eth_call)"| SIM["ComplianceEngine.simulateTransfer()"]
    SIM -->|"allowed == true"| TX_OK["RegulatedToken.transfer() -> Sucesso"]
    SIM -->|"allowed == false (Diagnóstico Vermelho)"| CHOICE{"Escolha do Usuário / Auditor"}
    CHOICE -->|"Fluxo Normal"| FIX["Corrige parâmetros (ex.: ajusta para maxAllowedAmount)"]
    CHOICE -->|"Camada 1: Botão 'Ignorar aviso e enviar direto ao contrato (Teste de Burla)'"| DIRECT["RegulatedToken.transfer() / transferFrom() sem travas de UI (gas explícito)"]
    DIRECT -->|"Revert estrito em _update()"| PROOF["Hash permanente na Testnet (status=0 + Custom Error no Etherscan/Basescan)"]
    CHOICE -->|"Camada 2: Registrar na Trilha de Auditoria"| AUDIT["ComplianceEngine.auditTransferAttempt(token, from, to, amount)"]
    AUDIT -->|"Não move fundos; executa simulateTransfer()"| LOG["Emite event TransferAttemptBlocked(...) indexável via eth_getLogs"]
```

#### Camada 1 — Prova On-Chain ("Botão de Tentativa Direta / Teste de Burla")
- Sempre que `simulateTransfer()` retornar `allowed == false`, o banner de diagnóstico na aba de Transferência Direta exibirá, além da ação recomendada, um botão secundário explícito:
  > **"Ignorar aviso e enviar direto ao contrato (Teste de Burla)"**
- **Implementação técnica no frontend (`viem`/`wagmi`):**
  1. Ignora propositalmente todas as validações de interface e dispara `transfer(to, amount)` ou `transferFrom(from, to, amount)` diretamente no contrato `RegulatedToken`.
  2. Define um `gas` explícito (ex.: `150_000n`) na chamada `writeContract` para evitar que o `eth_estimateGas` da carteira bloqueie o envio antes de chegar à rede — garantindo que a transação seja efetivamente assinada e minerada na testnet.
  3. O contrato executa `_update() → complianceEngine.validateTransfer()` e **reverte on-chain** com o *Custom Error* tipado correspondente ao `primaryCode`.
  4. A interface captura o hash da transação revertida, decodifica o *Custom Error* via `shared/errorCatalog.ts` e exibe o link direto do Etherscan/Basescan como **prova pública imutável** de que o bloqueio ocorre no contrato e não na UI.

#### Camada 2 — Trilha de Auditoria Persistente (`auditTransferAttempt`)
- Para permitir que auditores e a interface web consultem um **histórico indexável on-chain de tentativas bloqueadas** via `eth_getLogs` sem enfraquecer o `revert` do ERC-20, o `ComplianceEngine` expõe a função opt-in não-destrutiva:
  ```solidity
  function auditTransferAttempt(
      address token,
      address from,
      address to,
      uint256 amount
  ) external returns (ComplianceDiagnosis memory diagnosis);
  ```
- **Comportamento:**
  1. Executa `diagnosis = simulateTransfer(token, from, to, amount)`.
  2. **Não movimenta nenhum saldo** e nunca modifica o estado do token.
  3. Se `!diagnosis.allowed`, emite o evento indexável:
     ```solidity
     event TransferAttemptBlocked(
         address indexed caller,
         address indexed from,
         address indexed to,
         uint256 amount,
         uint8 primaryCode,
         uint16 failureMask,
         uint64 timestamp
     );
     ```
  4. A UI (Painel de Auditoria) pode oferecer o botão **"Registrar bloqueio na trilha de auditoria on-chain"** e listar todos os eventos `TransferAttemptBlocked` traduzidos em português via `shared/errorCatalog.ts`.
  5. **Segurança anti-confusão:** O evento distingue claramente `caller` (quem solicitou o registro de auditoria) de `from`/`to` (os endereços avaliados), impedindo falsificação de autoria.

---

## 5. Módulo Plug-in de Prova de Lastro (`ReserveAttestation` + `Pausable` — Fase 8 Concluída)

Conforme previsto na arquitetura do projeto, o módulo concreto **`ReserveAttestation.sol`** foi implementado na Fase 8 e acoplado ao `RegulatedToken` **sem qualquer alteração nos 4 contratos centrais auditados** (consulte [`docs/07-prova-de-lastro-e-pausa-automatica.md`](./07-prova-de-lastro-e-pausa-automatica.md)):

1. **Acoplamento Validado via ERC-165:**
   - `ReserveAttestation` herda `AccessControlDefaultAdminRules` (com `ERC165`) e declara `supportsInterface(type(IReserveAttestation).interfaceId) == true`.
   - `GOVERNANCE_ROLE` (via `ProtocolTimelock`) conecta o módulo via `token.setReserveAttestation(attestationAddress, "Attach ReserveAttestation module")`, emitindo `ReserveAttestationUpdated`.
2. **Proteção Preventiva no `mint` (Regra 5 — Código `13` / `0x1000`):**
   - Toda tentativa de emissão (`from == address(0)`) consulta `reserveAttestation.isReserveValid(address(this), totalSupply() + amount)`.
   - Se a atestação estiver expirada (`block.timestamp >= validUntil`) ou o lastro for insuficiente (`attestedReserve < totalSupply() + amount`), o `mint` reverte com `ReserveAttestationInvalid`.
3. **Pausa Automática em Déficit/Expiração + Mitigação `AUD8-01` + Recuperação via Timelock (Least Privilege):**
   - `ReserveAttestation` recebe **apenas `PAUSER_ROLE`** (nunca `GOVERNANCE_ROLE`) em `EURt`, `USDt` e `GBPt`. Quando `autoPauseEnabled[token] == true`, publicar déficit ou acionar o watchdog *permissionless* `checkAndEnforceReserve(token)` em déficit/expiração chama `try regToken.pause() { emit AutoPauseTriggered(...); } catch (bytes memory reason) { emit AutoPauseFailed(token, reason, uint64(block.timestamp)); }`.
   - **Mitigação `AUD8-01` (Sem DoS na atestação):** Caso `PAUSER_ROLE` seja revogada do `ReserveAttestation` durante uma manutenção, `publishAttestation()` **jamais reverte** — a atestação de déficit é gravada normalmente on-chain e o evento `AutoPauseFailed` sinaliza a falha da auto-pausa para a equipe de monitoramento.
   - **Recuperação via Timelock:** `ReserveAttestation` **jamais** expõe ou chama `unpause()`. A retomada exige nova atestação saudável (`ATTESTER_ROLE`) seguida de `schedule → aguardar delay → execute` de `unpause()` no `ProtocolTimelock`.
