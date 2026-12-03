# 08 — Análise Formal de Gás, Snapshot e Comparação Econômica L1 vs. L2

Este documento registra a medição reproduzível de gás dos 8 contratos implantados do protocolo **Vault Engineering (`Vault.eng`)**, o tamanho de bytecode frente ao limite **EIP-170 (`24.576` bytes)**, o custo do ciclo completo do mercado secundário e a comparação quantitativa entre **Ethereum L1** e **Base L2** frente à receita de spread (`1,00%` / `100 bps`).

> **Comandos reprodutíveis:**
> - `make gas-report` (ou `forge test --root contracts --gas-report`)
> - `make gas-snapshot` (ou `forge snapshot --root contracts`)
> - Verificação de regressão: `forge snapshot --root contracts --check` (baseline em [`contracts/.gas-snapshot`](../contracts/.gas-snapshot))
> - Perfil de compilação: `solc 0.8.24`, `evm_version = "cancun"`, `optimizer = true`, `optimizer_runs = 200`.

---

## 1. Custo de Deploy e Tamanho de Bytecode (vs. Limite EIP-170 = `24.576 B`)

| Contrato | Quantidade no Deploy | Deployment Cost (gas) | Deployment Size (bytes) | Margem até EIP-170 (`24.576 B`) | Ocupação EIP-170 |
|---|---:|---:|---:|---:|---:|
| **`ProtocolTimelock`** | 1 | `1.606.196` | `7.764 B` | `16.812 B` | `31,59%` |
| **`IdentityRegistry`** | 1 | `1.672.442` | `7.887 B` | `16.689 B` | `32,09%` |
| **`ComplianceEngine`** | 1 | `2.690.470` | `12.613 B` | `11.963 B` | `51,32%` |
| **`RegulatedToken`** (`EURt`, `USDt`, `GBPt`) | 3 | `1.871.123` *(cada)* | `9.388 B` | `15.188 B` | `38,20%` |
| **`SecondaryMarket`** | 1 | `3.403.397` | `15.911 B` | `8.665 B` | `64,74%` |
| **`ReserveAttestation`** | 1 | `1.714.759` | `7.940 B` | `16.636 B` | `32,31%` |
| **Total do Ecossistema (8 contratos)** | **8** | **`16.700.633`** | — | Todos com folga > 35% | **100% conforme EIP-170** |

---

## 2. Consumo de Gás das Operações Críticas (`forge test --gas-report`)

| Contrato | Operação | Min (gas) | Avg (gas) | Median (gas) | Max (gas) | Observação Técnica |
|---|---|---:|---:|---:|---:|---|
| `RegulatedToken` | `transfer` | `50.734` | `71.950` | `70.927` | `101.219` | Executa `_update()` → `ComplianceEngine.validateTransfer` (4 regras + escrow lookup) |
| `RegulatedToken` | `transferFrom` | `54.184` | `83.846` | `83.211` | `107.194` | Inclui atualização de `allowance` + validação completa de compliance |
| `RegulatedToken` | `mint` | `24.475` | `81.444` | `81.071` | `107.267` | Valida KYC/jurisdição + Regra 5 (`ReserveAttestation.isReserveValid`) |
| `RegulatedToken` | `burn` | `24.452` | `52.915` | `50.253` | `58.984` | Valida elegibilidade e carência rígida (Regra 3) do titular |
| `RegulatedToken` | `approve` | `26.458` | `42.842` | `46.394` | `46.754` | Aprovação padrão ERC-20 para o escrow do `SecondaryMarket` |
| `RegulatedToken` | `pause` / `unpause` | `26.044` / `23.775` | `46.948` / `29.977` | `47.056` / `30.007` | `47.056` / `30.007` | Pausa imediata via `PAUSER_ROLE`; retomada apenas via `GOVERNANCE_ROLE` (Timelock) |
| `SecondaryMarket` | `createOffer` | `28.247` | `203.047` | `248.411` | `280.398` | Grava struct `Offer` + bloqueia `baseToken` em escrow com compliance |
| `SecondaryMarket` | `submitBid` | `29.269` | `145.168` | `42.605` | `294.311` | Grava struct `Bid` + bloqueia `grossPrice + buyerFee` em escrow |
| `SecondaryMarket` | `acceptBid` *(DvP)* | `29.021` | `70.686` | `38.010` | `254.774` | Revalidação bilateral dinâmica (`EURt` + `USDt`) + liquidação atômica em 3 pernas |
| `SecondaryMarket` | `cancelOffer` / `refundBid` | `28.866` / `28.868` | `63.171` / `57.410` | `78.493` / `33.380` | `95.593` / `106.576` | Devolução segura ao depositante original (`isEscrowContract`) |
| `IdentityRegistry` | `setIdentity` / `revokeIdentity` | `24.766` / `24.709` | `47.344` / `32.773` | `51.174` / `33.274` | `51.234` / `33.406` | Struct `IdentityRecord` empacotada em 1 único slot de 256 bits! |
| `ComplianceEngine` | `auditTransferAttempt` | `63.748` | `65.886` | `65.886` | `68.025` | Avaliação multi-falha completa + emissão de `TransferAttemptBlocked` |
| `ReserveAttestation` | `publishAttestation` | `24.851` | `89.756` | `61.088` | `146.608` | Grava `ReserveReport` + auto-pausa atômica em déficit (`try/catch` AUD8-01) |
| `ReserveAttestation` | `checkAndEnforceReserve` | `21.681` | `39.821` | `37.530` | `64.956` | Watchdog *permissionless* idempotente |
| `ProtocolTimelock` | `schedule` / `execute` | `56.216` / `31.906` | `57.961` / `51.728` | `58.239` / `53.361` | `58.671` / `76.619` | Overhead modesto de governança segura com atraso obrigatório |

---

## 3. Ciclo Completo do Mercado Secundário e Comparação Quantitativa: Ethereum L1 vs. Base L2

Para completar 1 negociação completa no mercado secundário fechado (`EURt / USDt`), o ciclo envolve 5 transações (2 aprovações + oferta + proposta + liquidação DvP):

| Etapa do Ciclo DvP | Gas Medido (caso cheio, cold storage) |
|---|---:|
| 1. `EURt.approve(SecondaryMarket, baseAmount)` | `46.394` |
| 2. `SecondaryMarket.createOffer(...)` | `272.371` |
| 3. `USDt.approve(SecondaryMarket, gross + buyerFee)` | `46.394` |
| 4. `SecondaryMarket.submitBid(...)` | `286.700` |
| 5. `SecondaryMarket.acceptBid(...)` *(DvP atômico)* | `232.393` |
| **Total do Ciclo Completo DvP** | **`884.252` gas** *(~`884k` gas)* |

### Comparação de Custo (ETH = \$3.000) e Ticket Mínimo de Break-Even (`Spread Total = 1,00%` / `100 bps`)

Considerando a receita total da plataforma no mercado secundário de **`1,00%`** (`50 bps` vendedor + `50 bps` comprador), a tabela abaixo compara o custo total de gás de 1 ciclo completo (`884.252` gas) e de 1 transferência P2P (`71.950` gas) entre **Ethereum L1** e **Base L2**:

| Rede / Cenário de Gas Price | Custo P2P (`71.950` gas) | Custo Ciclo DvP (`884.252` gas) | Margem na Operação Varejo (`30 EURt`, receita `\$0,3234`) | Ticket Mínimo de Break-Even (`Spread 1,00%`) | Viabilidade Varejo |
|---|---:|---:|---:|---:|---|
| **Ethereum L1 — Baixo (`10 gwei`)** | \$2,16 | \$26,53 | **-\$26,20** *(prejuízo)* | \$2.653 | Inviável para varejo |
| **Ethereum L1 — Médio (`20 gwei`)** | \$4,32 | \$53,06 | **-\$52,73** *(prejuízo)* | \$5.306 | Inviável para varejo |
| **Ethereum L1 — Pico (`50 gwei`)** | \$10,79 | \$132,64 | **-\$132,31** *(prejuízo)* | \$13.264 | Inviável para varejo |
| **Base L2 — Típico (`0,005 gwei`)* ** | **\$0,0011** | **\$0,0133** *(+ L1 data fee ~\$0,005)* | **+\$0,3051** *(margem +94,3%)* | **\$1,83** | **Totalmente viável** |
| **Base L2 — Pico (`0,05 gwei`)** | **\$0,0108** | **\$0,1326** | **+\$0,1908** *(margem +59,0%)* | **\$13,26** | **Viável** |

*\*Na execução real na Base Sepolia (`84532`) desta release, o base fee observado foi `0,005 gwei` (`5.000.000 wei`), resultando em custo de execução abaixo de `0,00001 ETH` por ciclo DvP.*

---

## 4. Otimizações Aplicadas nos Contratos e Trade-Offs de Segurança

1. **Struct Packing em 1 Único Slot (`IdentityRegistry.IdentityRecord`):**
   - `status` (`uint8`, 1B) + `jurisdiction` (`uint16`, 2B) + `lockupUntil` (`uint64`, 8B) + `kycExpiresAt` (`uint64`, 8B) + `updatedAt` (`uint64`, 8B) = **27 bytes ≤ 32 bytes (1 único `SLOAD` por participante)**, reduzindo drasticamente o custo de `validateTransfer()` em todas as transferências.
2. **Custom Errors Tipados em vez de `require(..., "string")`:**
   - Reduz o tamanho de bytecode (mantendo todos os 8 contratos muito abaixo dos `24.576 B` do EIP-170) e elimina custo de alocação de strings em reverts.
3. **Bitmask `uint16` para Diagnóstico Multi-Falha (`failureMask`):**
   - Representa simultaneamente até 16 violações em 2 bytes, evitando arrays dinâmicos em memória durante `_evaluate()`.
4. **Uso de `immutable` e Constantes:**
   - `identityRegistry` em `ComplianceEngine` é `immutable` (embutido no bytecode, custo `3` gas em vez de `2.100` gas de `SLOAD` cold).
5. **Trade-offs Conscientes (Segurança acima de Micro-Otimização):**
   - **Anti-Escrow Parking (`_escrowedBalanceOf`):** adiciona 1 `STATICCALL` ao `SecondaryMarket` (~`2.600` gas) na Regra 4 para impedir contorno do limite de concentração via estacionamento de saldo em escrow (`AUD-01`).
   - **Revalidação Bilateral Dinâmica em `acceptBid()`:** revalida ambas as pernas (`EURt: V → C` e `USDt: C → V`) no instante do aceite (~`45k` gas combinados), garantindo que revogações ou expirações de KYC entre oferta e aceite jamais liquidem ativos para carteiras inelegíveis.
   - **Admin em 2 Etapas (`AccessControlDefaultAdminRules`) + `ProtocolTimelock`:** elevou o custo único de deploy em ~`500k` gas por contrato sem impactar o custo por transferência P2P (`transfer` permanece em ~`71,9k` gas médios).
