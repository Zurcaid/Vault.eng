# 04 — Governança Auditável, Controle de Acesso (RBAC) e Trilha de Bloqueios

Este documento define o modelo de governança on-chain baseado em **OpenZeppelin `AccessControl` v5**, o versionamento auditável do motor de regras (`IComplianceEngine`), a expiração automática de credenciais e a arquitetura em duas camadas que concilia **revert estrito na EVM** com **rastreabilidade completa de tentativas bloqueadas**.

---

## 1. Separação de Papéis (RBAC — OpenZeppelin v5)

Nenhuma chave única deve acumular funções operacionais de compliance, emissão monetária e alteração de regras estruturais. O protocolo adota quatro papéis estritamente segregados:

| Papel (`bytes32`) | Definição Solidity | Responsabilidades Exclusivas | Princípio de Segregação |
|---|---|---|---|
| **`DEFAULT_ADMIN_ROLE`** | `0x0000...0000` (OpenZeppelin) | Conceder e revogar os demais papéis (`grantRole`, `revokeRole`). | Em produção: **Multisig (ex.: Safe 3/5) + Timelock**. Não executa operações cotidianas de KYC ou `mint`. |
| **`COMPLIANCE_ROLE`** | `keccak256("COMPLIANCE_ROLE")` | Cadastrar/atualizar carteiras no `IdentityRegistry`, definir `lockupUntil` e `kycExpiresAt`, revogar carteiras (`revokeIdentity`), gerenciar `allowedJurisdictions`. | Não pode emitir/queimar tokens nem trocar o `ComplianceEngine`. |
| **`ISSUER_ROLE`** | `keccak256("ISSUER_ROLE")` | Executar `mint` (emissão primária) e `burn` (resgate/queima) no `RegulatedToken`. | Não pode aprovar carteiras nem relaxar regras de compliance (mesmo o `ISSUER_ROLE` sofre validação do `ComplianceEngine` e de `IReserveAttestation` no `mint`). |
| **`GOVERNANCE_ROLE`** | `keccak256("GOVERNANCE_ROLE")` | Atualizar o ponteiro `complianceEngine` no token (`setComplianceEngine`), ajustar `maxConcentrationBps` e `enforceConcentrationOnMint`, gerenciar `setSystemExempt` (`SecondaryMarket` / `feeCollector`) e `setEscrowContract` (exclusivamente `SecondaryMarket`), pausar/despausar o token (`pause`/`unpause`), conectar `reserveAttestation` (`setReserveAttestation`), atualizar spreads/collector do `SecondaryMarket`. | Separa mudanças estruturais de protocolo da operação diária de clientes e emissões. |

### Matriz de Permissões por Contrato

| Função / Ação | Contrato | `DEFAULT_ADMIN` | `COMPLIANCE` | `ISSUER` | `GOVERNANCE` | Público |
|---|---|:---:|:---:|:---:|:---:|:---:|
| `grantRole` / `revokeRole` | Todos | Sim | Não | Não | Não | Não |
| `setIdentity` / `renewKyc` / `setLockup` / `revokeIdentity` | `IdentityRegistry` | Não | **Sim** | Não | Não | Não |
| `setJurisdictionAllowed` | `IdentityRegistry` | Não | **Sim** | Não | Não | Não |
| `setMaxConcentrationBps` / `setEnforceConcentrationOnMint` | `ComplianceEngine` | Não | Não | Não | **Sim** | Não |
| `setSystemExempt` *(destinatários de sistema: `SecondaryMarket` e `feeCollector`)* | `ComplianceEngine` | Não | Não | Não | **Sim** | Não |
| `setEscrowContract` *(escrow autorizado como remetente: exclusivamente `SecondaryMarket`)* | `ComplianceEngine` | Não | Não | Não | **Sim** | Não |
| `setComplianceEngine` (upgrade versionado) | `RegulatedToken` | Não | Não | Não | **Sim** | Não |
| `setReserveAttestation` (gancho futuro) | `RegulatedToken` | Não | Não | Não | **Sim** | Não |
| `pause` / `unpause` | `RegulatedToken` | Não | Não | Não | **Sim** | Não |
| `mint` / `burn` | `RegulatedToken` | Não | Não | **Sim** | Não | Não |
| `setFeeConfig` / `setPairAllowed` | `SecondaryMarket` | Não | Não | Não | **Sim** | Não |
| `simulateTransfer` / `canTransfer` | `ComplianceEngine` | Sim | Sim | Sim | Sim | **Sim (`view`)** |
| `auditTransferAttempt` | `ComplianceEngine` | Sim | Sim | Sim | Sim | **Sim (opt-in)** |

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

## 5. Gancho Arquitetural Futuro: Prova de Lastro (`IReserveAttestation` + `Pausable`)

Conforme previsto na arquitetura do projeto, o `RegulatedToken` nasce preparado para acoplar o módulo de Prova de Lastro (Fase 8) **sem qualquer refatoração ou redeployment do token**:

1. **Estado Inicial (Fases 1 a 7):**
   - `IReserveAttestation public reserveAttestation = IReserveAttestation(address(0));`
   - Enquanto `address(reserveAttestation) == address(0)`, a Regra 5 (`RESERVE_ATTESTATION_INVALID`, código `13`) é inativa e `mint()` valida normalmente `to` no `ComplianceEngine`.
2. **Ativação Futura (Fase 8):**
   - Implanta-se o contrato concreto `ReserveAttestation` (que armazena `attestedReserve`, `attestedAt`, `validUntil`, `auditor` e `reportHash` por token).
   - **Requisito obrigatório de interface (ERC-165):** O contrato `ReserveAttestation` da Fase 8 **deve implementar `ERC165`** (ex.: herdando `ERC165` ou `AccessControl`) e retornar `true` em `supportsInterface(type(IReserveAttestation).interfaceId)`. `RegulatedToken.setReserveAttestation()` valida esse suporte via `ERC165Checker.supportsInterface`, rejeitando EOAs ou contratos incompatíveis com `InvalidReserveAttestation(candidate)` antes de alterar o ponteiro.
   - `GOVERNANCE_ROLE` chama `token.setReserveAttestation(attestationAddress, "Enable PoR v1")`, emitindo `ReserveAttestationUpdated`.
3. **Enforcement Automático no `mint`:**
   - Toda tentativa de emissão (`from == address(0)`) consulta `reserveAttestation.isReserveValid(address(this), totalSupply() + amount)`.
   - Se a atestação estiver **expirada** (`block.timestamp >= validUntil`) ou o **lastro em custódia for insuficiente** (`attestedReserve < totalSupply() + amount`), o `mint` reverte com `ReserveAttestationInvalid` (código `13`), e o `GOVERNANCE_ROLE` (ou o próprio módulo via rotina de guarda) pode acionar `pause()` no token em caso de divergência crítica.
