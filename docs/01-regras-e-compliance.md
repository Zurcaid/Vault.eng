# 01 — Especificação de Regras de Transferência, Compliance e Modelo de Privacidade

> [!IMPORTANT]
> **Aviso Regulatório e Escopo Legal:** Este projeto é um protótipo acadêmico e de engenharia em **rede de testes** (**Base Sepolia (L2)** como rede principal e **Ethereum Sepolia (L1)** como alvo secundário compatível) utilizando moedas tokenizadas fictícias (`EURt`, `USDt`, `GBPt`). A implementação técnica de controles on-chain baseados nos padrões **ERC-20** e em conceitos inspirados no **ERC-3643 (T-REX)** **não equivale a certificação, homologação, parecer jurídico ou autorização regulatória** perante qualquer autoridade financeira (como BCB, CVM, ESMA/MiCA ou SEC).

---

## 1. Visão Geral da Arquitetura, Rede Alvo e Restrições Fundamentais

O núcleo do protocolo aplica regras determinísticas de conformidade diretamente na camada de contratos inteligentes, utilizando a pilha **Solidity `^0.8.24` + OpenZeppelin Contracts v5 + Foundry + Next.js (`viem`/`wagmi`)**.

### Estratégia de Rede Alvo (L2 Principal + L1 Secundária)
- **Rede Principal de Deploy e Validação — Base Sepolia (L2):** Escolhida por coerência econômica e de experiência do usuário. No exemplo-referência do mercado secundário, uma negociação de varejo de `30,00 EURt` gera `0,323400 USDt` de receita total de spread (`1,00%`); em uma L2, o custo de gás permanece em frações de centavo de dólar e a confirmação ocorre em ~2 segundos, viabilizando micro-operações de varejo com margem positiva.
- **Alvo Secundário — Ethereum Sepolia (L1):** Mantida como configuração secundária 100% compatível com EVM nos scripts de deploy Foundry (embora em produção o gás de L1 inviabilizaria operações de pequeno porte).

### Restrições Inegociáveis
1. **Privacidade by Design (LGPD / Zero PII On-Chain):** Nenhum dado pessoal identificável (nome, CPF/CNPJ, passaporte, e-mail, endereço físico, documentos ou sequer hashes diretos de PII) é gravado na blockchain. Os contratos armazenam **exclusivamente** endereços EVM e metadados técnicos operacionais.
2. **Enforcement na Camada de Contrato (Sem Segurança por Obscuridade):** Todas as regras de conformidade são validadas dentro do gancho `_update(address from, address to, uint256 value)` do `RegulatedToken` (OpenZeppelin ERC-20 v5). Isso cobre atomicamente `transfer`, `transferFrom`, `mint` e `burn`. Esconder ou desabilitar botões na interface web **nunca** é a barreira de segurança — qualquer chamada direta via `cast`, Etherscan ou contrato terceiro é bloqueada da mesma forma.
3. **Gancho Arquitetural para Prova de Lastro (`IReserveAttestation` + `Pausable`):** O `RegulatedToken` já prevê um ponteiro opcional `IReserveAttestation public reserveAttestation` (iniciado em `address(0)`) e herda `Pausable`, permitindo acoplar futuramente o módulo de Prova de Lastro (validação de reserva em custódia antes de cada `mint` e pausa emergencial) **sem refatorar o núcleo**.
4. **Diagnóstico Acionável em vez de Bloqueio Seco:** A validação estrita reverte com *Custom Errors* tipados para eficiência de gás e determinismo, enquanto a simulação pré-voo (`simulateTransfer`) avalia **todas** as regras simultaneamente e retorna métricas dinâmicas para orientar o usuário em português claro.

---

## 2. Ativos, Unidades, Tipos Solidity e Precisão

Todos os ativos tokenizados fictícios da plataforma compartilham a mesma especificação numérica:

| Ativo | Símbolo | Papel no Protótipo | Casas Decimais | 1 Unidade Humana | Menor Fração Atômica (`+1`) |
|---|---|---|---:|---:|---:|
| Euro Tokenizado Fictício | `EURt` | Ativo-base negociado no secundário | `6` | `1_000_000` | `0,000001 EURt` (`1`) |
| Dólar Tokenizado Fictício | `USDt` | Moeda de cotação/liquidação (DvP) | `6` | `1_000_000` | `0,000001 USDt` (`1`) |
| Libra Tokenizada Fictícia | `GBPt` | Ativo adicional multi-moeda | `6` | `1_000_000` | `0,000001 GBPt` (`1`) |

### Convenções de Tipos e Constantes On-Chain

| Conceito | Tipo Solidity | Unidade / Domínio | Constante de Referência |
|---|---|---|---|
| Quantidade de tokens | `uint256` | Unidades atômicas (`10^-6`) | `TOKEN_DECIMALS = 6` (`1e6`) |
| Percentual / Taxa | `uint16` | *Basis points* (`1 bps = 0,01%`) | `BPS_DENOMINATOR = 10_000` |
| Timestamp / Validade / Carência | `uint64` | Unix Epoch em segundos (`block.timestamp`) | `uint64(block.timestamp)` |
| Código de Jurisdição | `uint16` | ISO 3166-1 numérico (`0` = não definido) | `76` (BR), `620` (PT), `276` (DE), `999` (restrita fictícia) |
| Código de Erro Primário | `uint8` | `0` (`OK`) a `13` | Ver [`02-matriz-decisoes.md`](./02-matriz-decisoes.md) |
| Máscara de Múltiplas Falhas | `uint16` | Bitmask (`1 << (code - 1)`) | Bits `0..12` em uso; `13..15` reservados |

> [!NOTE]
> **Arredondamento em Aritmética Inteira:** Toda divisão em Solidity trunca em direção a zero (*floor*). Para o **Limite de Concentração**, `maxBalance = (totalSupply * maxConcentrationBps) / 10_000` arredonda para baixo — o que é **conservador do ponto de vista regulatório** (jamais permite que uma carteira ultrapasse o teto percentual nominal).

---

## 3. Modelo de Identidade Técnica (`IdentityRegistry`)

Cada endereço EVM possui um registro `IdentityRecord` armazenado em `mapping(address => IdentityRecord)`:

```solidity
enum IdentityStatus {
    NONE,     // 0 — Nunca cadastrada
    APPROVED, // 1 — Aprovada (sujeita à validade automática de kycExpiresAt)
    REVOKED   // 2 — Revogada explicitamente pelo compliance
}

struct IdentityRecord {
    IdentityStatus status;   // uint8
    uint16 jurisdiction;     // ISO 3166-1 numérico (0 se NONE)
    uint64 lockupUntil;      // Timestamp Unix do fim da carência (0 = sem carência)
    uint64 kycExpiresAt;     // Timestamp Unix de expiração automática da credencial KYC
    uint64 updatedAt;        // Timestamp da última atualização
}
```

### Semântica da Expiração Automática de Credencial (`kycExpiresAt`)
Uma carteira com `status == APPROVED` **não permanece válida indefinidamente**. A cada validação on-chain, o contrato compara `block.timestamp` com `kycExpiresAt`:
- Se `status == APPROVED && block.timestamp < kycExpiresAt` → **Elegível (`APPROVED` efetivo)**.
- Se `status == APPROVED && block.timestamp >= kycExpiresAt` → **Automaticamente Expirada / Inelegível**, **sem depender de transação manual de revogação** pelo operador de compliance.
- Tempo decorrido desde a expiração: `kycExpiredSinceSeconds = uint64(block.timestamp) - kycExpiresAt`.

---

## 4. As 4 Regras On-Chain, Pré-regras Globais, Fronteiras e Ordem Fixa de Avaliação

A ordem abaixo é **estrita, determinística e imutável** dentro de uma mesma versão do `ComplianceEngine`. Em `validateTransfer()` (execução estrita), o contrato reverte no **primeiro erro de maior prioridade** encontrado. Em `simulateTransfer()` (pré-voo), o contrato avalia **todas as regras sem curto-circuito**, populando `failureMask` com todos os bits violados e definindo `primaryCode` como o erro de maior prioridade (menor código numérico não nulo).

### Ordem Fixa de Avaliação

| Ordem | Camada | Regra | Alvo | Condição de Bloqueio (Fronteira Exata) | Condição de Liberação (Fronteira Exata) | Código(s) |
|---:|---|---|---|---|---|---|
| **0A** | Pré-regra Global | Contrato Pausado | Token | `token.paused() == true` | `token.paused() == false` | `1` (`TOKEN_PAUSED`) |
| **0B** | Pré-regra Global | Valor Nulo | Operação | `amount == 0` | `amount > 0` | `2` (`ZERO_AMOUNT`) |
| **1A** | Regra 1 (Identidade) | Remetente Não Cadastrado | `from` | `fromRecord.status == NONE` | `fromRecord.status != NONE` | `3` (`SENDER_NOT_REGISTERED`) |
| **1B** | Regra 1 (Identidade) | Remetente Revogado | `from` | `fromRecord.status == REVOKED` | `fromRecord.status != REVOKED` | `4` (`SENDER_REVOKED`) |
| **1C** | Regra 1 (Identidade) | KYC do Remetente Expirado | `from` | `fromRecord.status == APPROVED && block.timestamp >= fromRecord.kycExpiresAt` | `fromRecord.status == APPROVED && block.timestamp < fromRecord.kycExpiresAt` | `5` (`SENDER_KYC_EXPIRED`) |
| **1D** | Regra 1 (Identidade) | Destinatário Não Cadastrado | `to` | `toRecord.status == NONE` | `toRecord.status != NONE` | `6` (`RECIPIENT_NOT_REGISTERED`) |
| **1E** | Regra 1 (Identidade) | Destinatário Revogado | `to` | `toRecord.status == REVOKED` | `toRecord.status != REVOKED` | `7` (`RECIPIENT_REVOKED`) |
| **1F** | Regra 1 (Identidade) | KYC do Destinatário Expirado | `to` | `toRecord.status == APPROVED && block.timestamp >= toRecord.kycExpiresAt` | `toRecord.status == APPROVED && block.timestamp < toRecord.kycExpiresAt` | `8` (`RECIPIENT_KYC_EXPIRED`) |
| **2A** | Regra 2 (Jurisdição) | Jurisdição do Remetente Bloqueada | `from` | `fromRecord.status != NONE && !allowedJurisdictions[fromRecord.jurisdiction]` | `fromRecord.jurisdiction != 0 && allowedJurisdictions[fromRecord.jurisdiction] == true` | `9` (`SENDER_JURISDICTION_BLOCKED`) |
| **2B** | Regra 2 (Jurisdição) | Jurisdição do Destinatário Bloqueada | `to` | `toRecord.status != NONE && !allowedJurisdictions[toRecord.jurisdiction]` | `toRecord.jurisdiction != 0 && allowedJurisdictions[toRecord.jurisdiction] == true` | `10` (`RECIPIENT_JURISDICTION_BLOCKED`) |
| **3** | Regra 3 (Carência) | Período de Carência Ativo | `from` | `fromRecord.status != NONE && block.timestamp < fromRecord.lockupUntil` | `block.timestamp >= fromRecord.lockupUntil` | `11` (`SENDER_LOCKUP_ACTIVE`) |
| **4** | Regra 4 (Concentração) | Limite de Concentração por Carteira | `to` | `balanceOf(to) + escrowedBalanceOf(token, to) + amount > maxBalance` | `balanceOf(to) + escrowedBalanceOf(token, to) + amount <= maxBalance` | `12` (`CONCENTRATION_LIMIT_EXCEEDED`) |
| **5** | Gancho Futuro (Mint) | Prova de Lastro (`IReserveAttestation`) | Token (`mint`) | `reserveAttestation != address(0) && !isReserveValid(token, newSupply)` | `reserveAttestation == address(0)` ou `isReserveValid == true` | `13` (`RESERVE_ATTESTATION_INVALID`) |

### Detalhamento Formal das Fronteiras

#### Regra 1 — Elegibilidade e Expiração Automática de Cadastro (`IdentityRegistry`)
- **Estados mutuamente exclusivos por endereço:** `NONE` (`0`), `APPROVED` (`1`), `REVOKED` (`2`).
- **Validação bilateral obrigatória:** Em toda transferência P2P (`from != address(0) && to != address(0)`), tanto `from` quanto `to` são validados.
- **Fronteira exata de expiração:**
  - `block.timestamp < kycExpiresAt` → **Aprovado**.
  - `block.timestamp == kycExpiresAt` → **Expirado (Bloqueado)**, com `kycExpiredSinceSeconds = 0`.
  - `block.timestamp > kycExpiresAt` → **Expirado (Bloqueado)**, com `kycExpiredSinceSeconds = uint64(block.timestamp) - kycExpiresAt`.
- **Restrição na gravação:** Ao registrar/renovar uma carteira como `APPROVED`, o `IdentityRegistry` exige `kycExpiresAt > block.timestamp` e `jurisdiction != 0` (para impedir cadastro já expirado ou sem jurisdição por erro operacional).

#### Regra 2 — Jurisdição Permitida (`allowedJurisdictions`)
- Armazenada em `mapping(uint16 => bool) allowedJurisdictions` no `IdentityRegistry`.
- **Jurisdições padrão do ambiente de testes:**
  - Permitidas (`true`): `76` (Brasil — BR), `620` (Portugal — PT), `276` (Alemanha — DE), `840` (Estados Unidos — US), `826` (Reino Unido — GB).
  - Bloqueada (`false`): `999` (Jurisdição Restrita Fictícia — fora da faixa ISO 3166-1 oficial `004–894`, reservada para testes sem estigmatizar jurisdições reais) e `0` (não atribuída — permanentemente bloqueada).
- **Evitando ruído em diagnósticos:** Se uma carteira tem `status == NONE`, ela não possui jurisdição cadastrada; o diagnóstico aponta apenas `NOT_REGISTERED` (códigos `3` ou `6`), evitando o falso positivo de "Jurisdição 0 bloqueada". Já carteiras `REVOKED` ou `EXPIRED` que possuam jurisdição `999` **recebem ambas as flags** em `failureMask`.

#### Regra 3 — Período de Carência (`lockupUntil`)
- Aplicada exclusivamente ao **remetente (`from`)**.
- **Unidade:** Unix timestamp em segundos (`uint64`).
- **Fronteiras exatas:**
  - `block.timestamp < lockupUntil` → **Bloqueado** (`SENDER_LOCKUP_ACTIVE`, código `11`), retornando `lockupRemainingSeconds = lockupUntil - uint64(block.timestamp)`.
  - `block.timestamp == lockupUntil` → **Liberado** (`lockupRemainingSeconds = 0`).
  - `block.timestamp > lockupUntil` → **Liberado** (`lockupRemainingSeconds = 0`).
- **Alinhamento com o Modelo Econômico:** Na emissão primária padrão, `lockupUntil = issuedAt + 30 days` (`2_592_000` segundos). Durante esses 30 dias, nem transferências secundárias nem resgate direto são permitidos on-chain.
- **Nota Arquitetural (Escopo Global Multi-Moeda no Protótipo):** Nesta versão (v1), `lockupUntil` reside no `IdentityRegistry` **por carteira** — aplicando-se a qualquer token regulado (`EURt`, `USDt`, `GBPt`) enviado por aquele endereço. Trata-se de uma simplificação consciente e suficiente para validar a Regra 3 e suas fronteiras exatas com a carteira `W6`. Em um cenário produtivo multi-emissão (evolução natural para v2 do `ComplianceEngine`), a carência pode ser segregada por chave composta `(token, wallet)` ou por lote emitido sem alterar a interface externa do token.

#### Regra 4 — Limite de Concentração por Carteira (`maxConcentrationBps`)
- Aplicada exclusivamente ao **destinatário (`to`)**.
- **Parâmetro padrão:** `maxConcentrationBps = 2000` (`20,00%` do `totalSupply`).
- **Cálculo exato (incluindo saldo em custódia no escrow — anti-*escrow parking*):**
  $$\text{effectiveBalance}(to) = \text{balanceOf}(to) + \text{escrowedBalanceOf}(\text{token}, to)$$
  $$\text{maxBalance} = \left\lfloor \frac{\text{totalSupply} \times \text{maxConcentrationBps}}{10\,000} \right\rfloor$$
  $$\text{maxAllowedAmount} = \begin{cases} \text{maxBalance} - \text{effectiveBalance}(to) & \text{se } \text{effectiveBalance}(to) < \text{maxBalance} \\ 0 & \text{se } \text{effectiveBalance}(to) \ge \text{maxBalance} \end{cases}$$
- **Fronteiras exatas:**
  - `effectiveBalance(to) + amount <= maxBalance` → **Liberado**.
  - `effectiveBalance(to) + amount == maxBalance + 1` (`+0,000001` token na 6ª casa decimal) → **Bloqueado** (`CONCENTRATION_LIMIT_EXCEEDED`, código `12`).
- **Exemplo de fronteira (6 casas decimais):**
  - `totalSupply = 10.000,000000 EURt` (`10_000_000_000`)
  - `maxConcentrationBps = 2000` (`20%`) → `maxBalance = 2.000,000000 EURt` (`2_000_000_000`)
  - `balanceOf(to) = 1.680,000000 EURt` (`1_680_000_000`) → `maxAllowedAmount = 320,000000 EURt` (`320_000_000`)
  - Enviar `320,000000 EURt` (`320_000_000`) → **APROVADO** (`balanceOf(to) == 2.000,000000 EURt`)
  - Enviar `320,000001 EURt` (`320_000_001`) → **BLOQUEADO** (excedeu em `1` unidade atômica; diagnóstico informa teto disponível de `320,000000 EURt`).

---

## 5. Matriz de Aplicação por Tipo de Operação (`_update`)

| Operação | `from` | `to` | Pré-regras (Pause / `amount > 0`) | Regra 1 (KYC / Expiração) | Regra 2 (Jurisdição) | Regra 3 (Carência) | Regra 4 (Concentração) | Regra 5 (Lastro) |
|---|---|---|---|---|---|---|---|---|
| **Transferência P2P** (`transfer`, `transferFrom`) | Carteira | Carteira (`!= from`) | Sim | `from` e `to` | `from` e `to` | `from` | `to` | Não |
| **Autotransferência** (`from == to`) | Carteira | Mesma Carteira | Sim | `from` | `from` | `from` | Isenta (saldo líquido inalterado) | Não |
| **Emissão (`mint`)** | `address(0)` | Carteira | Sim | Somente `to` | Somente `to` | Não se aplica | Opcional (`enforceConcentrationOnMint`, padrão `false` para permitir bootstrap inicial; configurável via `GOVERNANCE_ROLE`) | Sim (se `reserveAttestation != address(0)`) |
| **Resgate / Queima (`burn`)** | Carteira | `address(0)` | Sim | Somente `from` | Somente `from` | Somente `from` (carência rígida de 30d bloqueia resgate) | Não se aplica | Não |
| **Depósito em Escrow / Taxa** (`isSystemExempt[to] == true`) | Vendedor / Comprador / Escrow | `SecondaryMarket` ou `feeCollector` | Sim | Somente `from` (`to` isento) | Somente `from` (`to` isento) | Somente `from` (se não for escrow) | `to` isento (não trava liquidez agregada em custódia nem coleta de spread) | Não |
| **Saída de Escrow Autorizado** (`isEscrowContract[from] == true`) | Exclusivamente `SecondaryMarket` *(nunca `feeCollector`)* | Comprador / Vendedor / `feeCollector` | Sim | Delegada ao `SecondaryMarket` (ver regra abaixo) | Delegada ao `SecondaryMarket` | Delegada ao `SecondaryMarket` | Aplicada ao destinatário final em `acceptBid` via revalidação bilateral | Não |

### Semântica de Isenção Técnica (`isSystemExempt` vs. `isEscrowContract`)

Para evitar tanto a exigência artificial de KYC com expiração em contratos inteligentes quanto o risco de **fundos permanentemente presos em escrow**, o `ComplianceEngine` separa rigorosamente dois papéis de contrato gerenciados por `GOVERNANCE_ROLE`:

1. **Contratos de Sistema como Destinatário (`isSystemExempt[to] == true` — `SecondaryMarket` e `feeCollector`):**
   - Ao figurarem como `to`, ficam isentos das regras de usuário aplicadas ao destinatário (**Regra 1 KYC/expiração**, **Regra 2 jurisdição** e **Regra 4 concentração**).
   - Ao depositar tokens no `SecondaryMarket` (`createOffer` ou `submitBid`), todas as regras do remetente (`V` ou `C` — KYC vigente, jurisdição permitida e carência) **continuam sendo integralmente exigidas**.
2. **Contrato de Escrow Autorizado como Remetente (`isEscrowContract[from] == true` — exclusivamente `SecondaryMarket`, nunca `feeCollector`):**
   - Quando `SecondaryMarket` movimenta ativos sob sua custódia em `_update()`, o `ComplianceEngine` delega a validação de usuário ao próprio contrato de escrow, preservando simultaneamente duas invariantes críticas:
     - **Invariante de Conformidade na Liquidação (`acceptBid`):** antes de transferir qualquer saldo, o `SecondaryMarket` invoca obrigatoriamente `complianceEngine.validateTransfer(baseToken, seller, buyer, baseAmount)` e `complianceEngine.validateTransfer(quoteToken, buyer, seller, sellerNet)`, garantindo 100% da revalidação bilateral (KYC, expiração automática, jurisdição, carência e concentração) no instante exato do aceite. Nenhuma carteira inelegível adquire ativos.
     - **Invariante de Nenhum Fundo Preso em Devoluções (`cancelOffer`, `expireOffer`, `cancelBid`, `refundBid`):** o `SecondaryMarket` devolve **exclusivamente o principal originalmente depositado ao próprio titular depositante**, sem reverter caso o depositante tenha sido revogado ou tido o KYC expirado após entrar no escrow. Assim, carteiras inelegíveis nunca adquirem novos ativos, mas seus fundos próprios tampouco ficam travados indefinidamente no contrato.

---

## 6. Arquitetura de Diagnóstico Acionável (`IComplianceEngine`)

O `IComplianceEngine` separa o caminho crítico de execução do caminho de diagnóstico rico:

1. **Execução Estrita (`validateTransfer`):**
   - Chamada exclusivamente dentro de `RegulatedToken._update()`.
   - Avalia na ordem fixa (`0A → 0B → 1A..1F → 2A..2B → 3 → 4 → 5`) e executa `revert` imediato com **Custom Error tipado** (ex.: `SenderLockupActive(from, lockupUntil, remainingSeconds)` ou `ConcentrationLimitExceeded(to, projectedBalance, maxBalance, maxAllowedAmount)`).
   - **Vantagem:** Menor consumo de gás, determinismo absoluto e decodificação estruturada tanto no Foundry quanto no `viem`.
2. **Pré-voo Acionável (`simulateTransfer` / `evaluateTransfer`):**
   - Função `view` que **nunca reverte por violação de regra**.
   - Avalia todas as regras em uma única chamada RPC e retorna a struct `ComplianceDiagnosis`:
     ```solidity
     struct ComplianceDiagnosis {
         bool allowed;
         uint8 primaryCode;
         uint16 failureMask;
         uint256 maxAllowedAmount;
         uint64 lockupRemainingSeconds;
         uint64 kycExpiredSinceSeconds;
         uint64 recipientKycExpiredSinceSeconds;
         uint16 senderJurisdiction;
         uint16 recipientJurisdiction;
     }
     ```
   - **Regra de preenchimento de `kycExpiredSinceSeconds`:** Se o KYC do remetente estiver expirado, reporta o tempo de expiração do remetente (maior prioridade); se apenas o destinatário estiver expirado, reporta o tempo do destinatário (espelhado também em `recipientKycExpiredSinceSeconds` para suportar diagnósticos simultâneos quando ambos expiraram).
   - **Atalho de compatibilidade (`canTransfer`):** Expõe `(bool allowed, uint8 primaryCode, uint16 failureMask)` para integrações leves.

---

## 7. Carteiras Sintéticas de Teste

Para garantir 100% de cobertura das regras, fronteiras e cenários de mercado secundário na Fase 5 (Foundry) e demonstrações na Fase 7 (dApp), o ambiente de testes utiliza o conjunto padronizado abaixo (referenciado em `T0 = block.timestamp` do deploy):

| ID | Papel / Perfil | Status (`IdentityStatus`) | Jurisdição (ISO) | `lockupUntil` | `kycExpiresAt` | Saldo Inicial Sugerido (`EURt` / `USDt`) | Cenários Cobertos |
|---|---|---|---|---|---|---|---|
| **W1** | Aprovada (Vendedora) | `APPROVED` (`1`) | `76` (BR) | `T0 - 1 dia` (liberada) | `T0 + 365 dias` | `500,000000 EURt` / `1.000,000000 USDt` | Transferência válida, criação de oferta no secundário, aceite de proposta |
| **W2** | Aprovada (Compradora) | `APPROVED` (`1`) | `620` (PT) | `0` (sem carência) | `T0 + 365 dias` | `100,000000 EURt` / `2.000,000000 USDt` | Recebimento válido, envio de proposta (`Bid`), liquidação DvP |
| **W3** | Não Cadastrada | `NONE` (`0`) | `0` | `0` | `0` | `0` / `0` | Bloqueio `SENDER_NOT_REGISTERED` (3) e `RECIPIENT_NOT_REGISTERED` (6) |
| **W4** | Revogada | `REVOKED` (`2`) | `76` (BR) | `0` | `T0 + 180 dias` | `100,000000 EURt` / `500,000000 USDt` | Bloqueio `SENDER_REVOKED` (4) e `RECIPIENT_REVOKED` (7); revogação entre oferta e aceite |
| **W5** | Cadastro Expirado | `APPROVED` (`1`) | `276` (DE) | `0` | `T0 - 3 dias` (vencido) | `100,000000 EURt` / `500,000000 USDt` | Expiração automática sem revogação manual (`SENDER_KYC_EXPIRED` 5 / `RECIPIENT_KYC_EXPIRED` 8) |
| **W6** | Em Carência | `APPROVED` (`1`) | `76` (BR) | `T0 + 12 dias + 4h` | `T0 + 365 dias` | `200,000000 EURt` / `500,000000 USDt` | Bloqueio `SENDER_LOCKUP_ACTIVE` (11), teste de fronteira `lockupUntil - 1` vs `lockupUntil` |
| **W7** | Jurisdição Restrita | `APPROVED` (`1`) | `999` (Restrita) | `0` | `T0 + 365 dias` | `100,000000 EURt` / `500,000000 USDt` | Bloqueio `SENDER_JURISDICTION_BLOCKED` (9) e `RECIPIENT_JURISDICTION_BLOCKED` (10) |
| **W8** | Próxima ao Teto de Concentração | `APPROVED` (`1`) | `76` (BR) | `0` | `T0 + 365 dias` | `1.680,000000 EURt` / `1.000,000000 USDt` (em supply de `10.000 EURt`) | Fronteira de concentração: `+320,000000 EURt` passa; `+320,000001 EURt` falha com código `12` |
| **W9** | Multi-falha (Expirada + Carência + Jurisdição `999`) | `APPROVED` (`1`) | `999` (Restrita) | `T0 + 10 dias` | `T0 - 5 dias` | `50,000000 EURt` / `0` | Teste de `failureMask` com múltiplas violações simultâneas (`0x0510`) |

### Estratégia Operacional de Seed para Carteiras Expiradas (`W5` e `W9`)
A validação `kycExpiresAt > block.timestamp` em `IIdentityRegistry.setIdentity()` permanece **intacta e sem *backdoors*** para impedir cadastros nativamente vencidos por erro operacional. Para provisionar `W5` e `W9` em estado expirado de forma íntegra:
- **Ambiente Local (Foundry / Anvil):** os testes e scripts locais registram `W5` e `W9` com validade futura e utilizam `vm.warp()` para avançar o relógio do bloco, posicionando `W5` em `T0 - 3 dias` e `W9` em `T0 - 5 dias` com precisão exata.
- **Testnet Pública ao Vivo (Base Sepolia / Ethereum Sepolia):** o script de *seed* (`SeedProtocol.s.sol`) cadastra inicialmente `W5` e `W9` com validade de 365 dias na Etapa A (imunizando todos os `mint`s contra latência de RPC) e, ao final da Etapa C, aplica `kycExpiresAt = uint64(baseTs + DEMO_KYC_SHORT_TTL_SECONDS)` — padrão **`180` segundos** em testnets públicas (`60` segundos no Anvil, configurável entre `10..3600`s via `DEMO_KYC_SHORT_TTL_SECONDS`). Assim, o contrato permanece 100% inviolado e ambas as carteiras expiram organicamente em ~3 minutos, ficando prontas para demonstrações públicas e testes no explorador.

---

## 8. Modelo de Privacidade e Conformidade LGPD

A separação entre **identificação civil (off-chain)** e **elegibilidade técnica (on-chain)** garante aderência aos princípios de minimização de dados e eliminação (LGPD, Lei nº 13.709/2018), evitando o conflito clássico entre o "direito ao esquecimento" e a imutabilidade da blockchain.

### Separação Estrita de Dados

| Dado | Armazenamento Off-Chain (Cofre KYC / Backoffice) | Armazenamento On-Chain (`IdentityRegistry`) | Justificativa |
|---|---|---|---|
| Nome completo, CPF/CNPJ, RG/Passaporte, E-mail, Telefone, Comprovante de Residência | **Sim** (criptografado em repouso, acesso restrito) | **PROIBIDO** | Dado pessoal sensível / identificável (PII) |
| Hash direto de PII (ex.: `keccak256(CPF)` ou `keccak256(email)`) | Opcional interno | **PROIBIDO** | CPF possui apenas $10^9$ combinações válidas — facilmente reversível por força bruta / *rainbow table* em segundos |
| Endereço EVM da Carteira (`0x...`) | Sim (vínculo privado com dossiê KYC) | **Sim** | Chave pseudônima técnica necessária para execução EVM |
| Status Técnico (`NONE`, `APPROVED`, `REVOKED`) | Espelhado | **Sim** | Metadado operacional para Regra 1 |
| Código Numérico ISO de Jurisdição (`76`, `620`, `276`, `999`) | Derivado do KYC | **Sim** | Metadado geográfico agregado (não identifica o titular) para Regra 2 |
| `lockupUntil` e `kycExpiresAt` (`uint64`) | Calculado pela política | **Sim** | Timestamps operacionais para Regra 3 e expiração automática |
| Motivo de revogação em eventos | Dossiê detalhado | Apenas código/categoria técnica genérica (ex.: `"KYC_POLICY_BREACH"`, **nunca** detalhes pessoais) | Preserva trilha de auditoria sem vazar PII nos logs da blockchain |

### Fluxo de Onboarding KYC Off-Chain → Atestação Técnica On-Chain

```mermaid
flowchart LR
    U["Usuário (Carteira EVM)"] -->|"1. Envia documentos + assina prova de posse da carteira (SIWE)"| KYC["Provedor KYC / Backoffice Off-Chain"]
    KYC -->|"2. Valida identidade, sanções e residência"| DB[("Cofre PII Off-Chain (Criptografado)")]
    KYC -->|"3. Emite decisão técnica (sem PII)"| OP["Operador COMPLIANCE_ROLE"]
    OP -->|"4. setIdentity(wallet, 76, lockupUntil, kycExpiresAt)"| REG["IdentityRegistry (On-Chain)"]
    REG -->|"5. Emite IdentityUpdated (somente metadados técnicos)"| LOG["Logs Públicos / Indexador"]
    U -->|"6. transfer() / SecondaryMarket"| TOK["RegulatedToken._update()"]
    TOK -->|"7. validateTransfer()"| ENG["ComplianceEngine"]
    ENG -->|"8. Consulta status, validade e jurisdição"| REG
```

### Política de Eliminação (Direito ao Esquecimento)
Caso um titular solicite o encerramento de conta sob a LGPD:
1. O operador `COMPLIANCE_ROLE` chama `revokeIdentity(wallet, "ACCOUNT_CLOSURE")` no `IdentityRegistry` (bloqueando imediatamente novas movimentações).
2. Os documentos pessoais e o vínculo `carteira ↔ identidade civil` são expurgados/anonimizados no cofre off-chain conforme prazos legais de retenção PLD/FT.
3. Na blockchain permanece apenas um endereço pseudônimo revogado e metadados numéricos sem qualquer vínculo recuperável com a pessoa natural.
