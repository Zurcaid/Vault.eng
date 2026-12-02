# 06 — Guia de Deploy, Verificação, Seed e Provas On-Chain

Este documento registra o procedimento operacional reprodutível para publicar, verificar (via **Etherscan API v2**), popular com as carteiras sintéticas (`W1..W9`), gerar provas auditáveis (sucessos, trilha de auditoria `TransferAttemptBlocked` e *reverts* reais `status = 0`) e sincronizar os endereços com o frontend Next.js na **Base Sepolia (L2 principal — `84532`)** e na **Ethereum Sepolia (L1 reserva — `11155111`)**, além das evidências reais da validação E2E local no **Anvil (`31337`)**.

> [!IMPORTANT]
> **Segurança e Privacidade (Zero Segredos / Zero PII):**
> - **Nunca** versione `.env`, chaves privadas (`DEPLOYER_PRIVATE_KEY`) ou mnemônicos (`DEMO_MNEMONIC`).
> - O fallback para o mnemônico público do Anvil é permitido **exclusivamente** quando `block.chainid == 31337`. Em redes públicas (`84532`, `11155111`), os scripts abortam se `DEPLOYER_PRIVATE_KEY` ou `DEMO_MNEMONIC` estiverem ausentes.
> - Os arquivos em `contracts/deployments/84532*.json` e `11155111*.json` armazenam **apenas metadados públicos** (endereços de contratos, endereços públicos de `W1..W9` e hashes de prova), sem PII e sem chaves privadas. Arquivos efêmeros do Anvil (`31337*.json`) e `contracts/broadcast/` permanecem ignorados pelo `.gitignore`.

---

## 1. Guia Passo a Passo — Base Sepolia (Principal) e Ethereum Sepolia (Reserva)

### 1.1 Pré-requisitos
1. Copie `.env.example` para `.env` na raiz do repositório e preencha exclusivamente as variáveis de CLI (sem prefixo `NEXT_PUBLIC_`):
   ```bash
   cp .env.example .env
   ```
   Preencha no `.env`:
   - `DEPLOYER_PRIVATE_KEY`: chave privada de uma conta de **testnet** com saldo suficiente de ETH Sepolia / Base Sepolia (~`0.02 ETH` em Base Sepolia L2 é folgado para deploy + seed + provas + abastecimento de gás de `W1`, `W2`, `W5` e `W6`).
   - `DEMO_MNEMONIC`: frase mnemônica de 12 palavras **exclusiva de testnet** (sem fundos reais) usada para derivar `W1..W9` (índices HD `1..9`) e a conta dedicada `feeCollector` (índice HD `10`, caso `FEE_COLLECTOR_ADDRESS` fique vazio).
   - `FUND_DEMO_WALLETS_ETH`: fração mínima em ETH enviada pelo `deployer` para `W1`, `W2`, `W5` e `W6` na Etapa D do `SeedProtocol.s.sol` (necessária para assinarem as transações de prova on-chain e cenários de burla). Valores recomendados:
     - **Base Sepolia (L2):** `FUND_DEMO_WALLETS_ETH=0.001` (`0,001 ETH` cobre ~`1,15M` gas de `W1` com ampla margem).
     - **Ethereum Sepolia (L1):** `FUND_DEMO_WALLETS_ETH=0.02` (`0,02 ETH` cobre o gás mais elevado de L1; `GenerateProofs.s.sol` exige no mínimo `0.005 ETH` em `W1`/`W2` na L1).
   - `DEMO_KYC_SHORT_TTL_SECONDS` *(opcional)*: TTL curto (em segundos, `10..3600`) aplicado a `W5` e `W9` **somente ao final da Etapa C** do `SeedProtocol.s.sol` (após todos os `mint`s concluídos com validade de 365 dias). Padrão automático quando vazio: **`60`s** no Anvil (`31337`) e **`180`s** em testnets públicas (`84532`, `11155111`).
   - `ETHERSCAN_API_KEY`: chave multichain única da **Etherscan API v2** (`etherscan.io/apidashboard`), já configurada em `contracts/foundry.toml` para `base_sepolia` (`chain = 84532`) e `sepolia` (`chain = 11155111`).
2. Verifique se o Foundry (`forge`, `cast`) está no `PATH` (`export PATH="$HOME/.foundry/bin:$PATH"`).

### 1.2 Pipeline Completo em Comando Único (Base Sepolia — Principal)

Via `Makefile` (carrega `.env` da raiz, executa *preflight check* de `DEPLOYER_PRIVATE_KEY`, `DEMO_MNEMONIC` e `ETHERSCAN_API_KEY` antes de gastar gás, e encadeia as 5 etapas em sequência):
```bash
make deploy-base-sepolia
```

Ou passo a passo no terminal (útil para acompanhar cada etapa individualmente):
```bash
# Carrega variáveis do .env na sessão atual do terminal
set -a && source .env && set +a

# 1. Deploy + verificação automática no Basescan via Etherscan API v2 (inclui ReserveAttestation Fase 8 e deployedBlock)
(cd contracts && forge script script/DeployProtocol.s.sol:DeployProtocol \
  --rpc-url base_sepolia --broadcast --verify)

# 2. Seed determinístico (Etapa A.5 publica lastro 1:1 de 10.000 por ativo ANTES do mint; W5/W9 recebem TTL curto na Etapa C)
(cd contracts && forge script script/SeedProtocol.s.sol:SeedProtocol \
  --rpc-url base_sepolia --broadcast)

# 3. Geração das Provas 1 a 4 com --slow (garante ordem determinística entre W1 e W2 em mempool real)
(cd contracts && forge script script/GenerateProofs.s.sol:GenerateProofs \
  --rpc-url base_sepolia --broadcast --slow)

# 4. Broadcast das Provas B1 e B2 (valida seletores exatos na pré-simulação e minera status = 0)
bash scripts/broadcast-blocked-proof.sh base_sepolia

# 5. Sincronização automática de endereços, deployedBlock, demoWallets e provas (excluindo 31337 local)
npm run sync:deployments -- --exclude-local
```

> [!TIP]
> **Nota sobre expiração natural de `W5` e `W9`:** O `SeedProtocol.s.sol` registra `W5` e `W9` com `oneYearExpiry` na Etapa A (imunizando toda a Etapa B de `mint` contra latência de RPC) e aplica `kycExpiresAt = now + DEMO_KYC_SHORT_TTL_SECONDS` (padrão `180`s em testnet pública) somente nas duas últimas transações da Etapa C — sem alterar a invariante `kycExpiresAt > block.timestamp` do `IdentityRegistry`. Após ~3 minutos do broadcast do seed na testnet, ambas entram naturalmente no estado **KYC Expirado**.

### 1.3 Pipeline Completo — Ethereum Sepolia (L1 Reserva)

Defina `FUND_DEMO_WALLETS_ETH=0.02` no `.env` (para cobrir o gás de L1 em `W1`, `W2`, `W5` e `W6`) e execute via `Makefile`:
```bash
make deploy-sepolia
```

Ou passo a passo:
```bash
set -a && source .env && set +a
(cd contracts && forge script script/DeployProtocol.s.sol:DeployProtocol --rpc-url sepolia --broadcast --verify)
(cd contracts && forge script script/SeedProtocol.s.sol:SeedProtocol --rpc-url sepolia --broadcast)
(cd contracts && forge script script/GenerateProofs.s.sol:GenerateProofs --rpc-url sepolia --broadcast --slow)
bash scripts/broadcast-blocked-proof.sh sepolia
npm run sync:deployments -- --exclude-local
```

### 1.4 Conferência Rápida e Extração de Hashes pós-Broadcast
Para listar os hashes das Provas 1 a 4 gerados pelo `GenerateProofs.s.sol` na Base Sepolia:
```bash
node -e '
  const fs = require("node:fs");
  const r = JSON.parse(fs.readFileSync("contracts/broadcast/GenerateProofs.s.sol/84532/run-latest.json", "utf8"));
  for (const tx of r.transactions) {
    console.log(tx.hash, tx.function, "https://sepolia.basescan.org/tx/" + tx.hash);
  }
'
```
Os hashes das Provas B1 e B2 são impressos diretamente pelo `scripts/broadcast-blocked-proof.sh` e salvos em `contracts/deployments/84532.blocked-proofs.json`.

---

## 2. Registro de Contratos Verificados — Base Sepolia (`84532`)

> Preencher após executar `make deploy-base-sepolia` (fonte canônica: `contracts/deployments/84532.json`).

| Contrato / Conta | Símbolo / Papel | Endereço (Base Sepolia `84532`) | Verificação (Etherscan API v2) | Link Basescan Sepolia |
|---|---|---|---|---|
| **IdentityRegistry** | Registro técnico KYC/Jurisdição/Carência | `_A preencher pós-deploy_` | Pendente (`--verify`) | `https://sepolia.basescan.org/address/<addr>#code` |
| **ComplianceEngine** | Motor determinístico v1 (`20,00%`) | `_A preencher pós-deploy_` | Pendente (`--verify`) | `https://sepolia.basescan.org/address/<addr>#code` |
| **RegulatedToken (EURt)** | Euro Tokenizado (`6` dec) | `_A preencher pós-deploy_` | Pendente (`--verify`) | `https://sepolia.basescan.org/address/<addr>#code` |
| **RegulatedToken (USDt)** | Dólar Tokenizado (`6` dec) | `_A preencher pós-deploy_` | Pendente (`--verify`) | `https://sepolia.basescan.org/address/<addr>#code` |
| **RegulatedToken (GBPt)** | Libra Tokenizada (`6` dec) | `_A preencher pós-deploy_` | Pendente (`--verify`) | `https://sepolia.basescan.org/address/<addr>#code` |
| **SecondaryMarket** | Escrow + DvP (`50/50/50 bps`) | `_A preencher pós-deploy_` | Pendente (`--verify`) | `https://sepolia.basescan.org/address/<addr>#code` |
| **ReserveAttestation** | Prova de Lastro + Pausa Automática (Fase 8) | `_A preencher pós-deploy_` | Pendente (`--verify`) | `https://sepolia.basescan.org/address/<addr>#code` |
| **FeeCollector** | Coletor dedicado de spread (`100 bps`) | `_A preencher pós-deploy_` | EOA / Tesouraria | `https://sepolia.basescan.org/address/<addr>` |

---

## 3. Registro de Provas On-Chain — Base Sepolia (`84532`)

> Preencher após executar `make deploy-base-sepolia` (fontes: `contracts/broadcast/GenerateProofs.s.sol/84532/run-latest.json` e `contracts/deployments/84532.blocked-proofs.json`).

| Prova | Cenário / Descrição | Resultado On-Chain Esperado | Tx Hash (`84532`) | Link Basescan Sepolia |
|---|---|---|---|---|
| **Prova 1** | Transferência P2P Aprovada (`W1 → W2`, `10,000000 EURt`) | `status = 1` (sucesso) | `_A preencher_` | `https://sepolia.basescan.org/tx/<hash>` |
| **Prova 2** | Trilha de Auditoria `auditTransferAttempt` (M1: `W6 → W8`, `500 EURt`) | `status = 1`, evento `TransferAttemptBlocked` (`primaryCode = 11`, `failureMask = 0x0C00`) | `_A preencher_` | `https://sepolia.basescan.org/tx/<hash>` |
| **Prova 3** | Liquidação DvP Oficial (`30,000000 EURt` @ `32,340000 USDt`, `acceptBid`) | `status = 1`, evento `OfferSettled` (`sellerNet = 32,178300 USDt`, `platformFee = 0,323400 USDt`) | `_A preencher_` | `https://sepolia.basescan.org/tx/<hash>` |
| **Prova 4** | Oferta Aberta (`20 EURt`) + Proposta Aberta (`21,50 USDt`) p/ Demo UI | `status = 1`, oferta `#2` e proposta `#2` em estado `OPEN` | `_A preencher_` | `https://sepolia.basescan.org/tx/<hash>` |
| **Prova B1** | Tentativa Direta de Burla — Carência (`W6 → W2`, `10 EURt`) | **`status = 0` (REVERT real)** — `SenderLockupActive` | `_A preencher_` | `https://sepolia.basescan.org/tx/<hash>` |
| **Prova B2** | Tentativa Direta p/ Não Cadastrada (`W1 → W3`, `10 EURt`) | **`status = 0` (REVERT real)** — `RecipientNotRegistered` | `_A preencher_` | `https://sepolia.basescan.org/tx/<hash>` |

---

## 4. Evidência Real da Validação E2E Local no Anvil (`chainId 31337`)

Todo o pipeline da Fase 6 foi executado ponta a ponta em uma instância efêmera do **Anvil (`31337`)** com **0 warnings** na compilação Solc `0.8.24` e conferência independente via `cast call` e `cast receipt`.

### 4.1 Endereços Implantados na Execução Local (`contracts/deployments/31337.json`)

| Componente | Endereço Determinístico (Anvil `31337`) |
|---|---|
| `deployer` (Anvil `#0`) | `0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266` |
| `feeCollector` (HD `#10`) | `0xBcd4042DE499D14e55001CcbB24a551F3b954096` |
| `IdentityRegistry` | `0x5FbDB2315678afecb367f032d93F642f64180aa3` |
| `ComplianceEngine` | `0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512` |
| `EURt` (`RegulatedToken`) | `0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0` |
| `USDt` (`RegulatedToken`) | `0xCf7Ed3AccA5a467e9e704C703E8D87F634fB0Fc9` |
| `GBPt` (`RegulatedToken`) | `0xDc64a140Aa3E981100a9becA4E685f962f0cF6C9` |
| `SecondaryMarket` | `0x5FC8d32690cc91D4c39d9d3abcBD16989F875707` |

### 4.2 Conferência de Saldos Pós-Seed (via `cast call`)

| Consulta On-Chain | Valor Esperado (atômico `1e6`) | Valor Observado (`cast call`) | Equivalente Humano | Status |
|---|---:|---:|---:|---|
| `EURt.totalSupply()` | `10_000_000_000` | `10000000000` | `10.000,000000 EURt` | OK |
| `EURt.balanceOf(W8)` | `1_680_000_000` | `1680000000` | `1.680,000000 EURt` (fronteira exata 20%: `+320` passa, `+320,000001` bloqueia) | OK |
| `USDt.totalSupply()` | `10_000_000_000` | `10000000000` | `10.000,000000 USDt` | OK |
| `GBPt.totalSupply()` | `10_000_000_000` | `10000000000` | `10.000,000000 GBPt` | OK |

### 4.3 Conferência de Provas e Saldos Pós-DvP / Pós-Demo (`GenerateProofs` + `broadcast-blocked-proof.sh`)

| Prova Local (`31337`) | Operação | Status / Diagnóstico Observado | Tx Hash Local (`31337`) |
|---|---|---|---|
| **Prova 1 (P2P)** | `W1 → W2` (`10,000000 EURt`) | `status = 1` (sucesso) | `0xc800819810a9fa5a925fe27824bcb8b2c855a6058da83f6d8841e0187c1f9449` |
| **Prova 2 (Auditoria M1)** | `auditTransferAttempt(EURt, W6, W8, 500e6)` | `status = 1`, `primaryCode = 11`, `failureMask = 3072` (`0x0C00`), `maxAllowedAmount = 320000000` | `0x9d8333462b94dead2711f843724b960a77126a07d31165ea8e3bff449d1b122a` |
| **Prova 3 (DvP `acceptBid`)** | Oferta `#1` (`30 EURt`) × Proposta `#1` (`32,340000 USDt`) | `status = 1`, `OfferSettled` (`sellerNet = 32,178300 USDt`, `platformFee = 0,323400 USDt`) | `0x4743b2879f5cefd10a62c57315c5875329ef6287ebf7b425333f1e764fd646eb` |
| **Prova 4 (Demo Aberta)** | Oferta `#2` (`20 EURt`, `OPEN`) + Proposta `#2` (`21,500000 USDt`, `OPEN`) | `status = 1`, custodiados no `SecondaryMarket` (`20 EURt` e `21,607500 USDt`) | `0x53055ba411cba11624ac00b90a57e3553e2843131fd9a171a6bfd19324e06f8f` / `0xb93a6f4b5d37867df2fdc0e9be81c02d4c77b2053aba6370fe67e4820d7b6912` |
| **Prova B1 (Revert Real)** | `W6 → W2` (`10 EURt`, `--gas-limit 150000`) | **`status = 0x0` (REVERT minerado)** — `SenderLockupActive` (Bloco `#20`, `77.106` gas) | `0xf7076ec79a613368d0956fbe3af521be1e930da6957b938a1f3bd8bc81f4b53c` |
| **Prova B2 (Revert Real)** | `W1 → W3` (`10 EURt`, `--gas-limit 150000`) | **`status = 0x0` (REVERT minerado)** — `RecipientNotRegistered` (Bloco `#21`, `72.064` gas) | `0x85034b6e01aaff7f657c770d258dfc11d05a2a855f0a39649aa3898f90572e88` |

### 4.4 Conferência Contábil Exata Pós-DvP + Demo Aberta

| Conta / Contrato | Saldo Final `EURt` (atômico / humano) | Saldo Final `USDt` (atômico / humano) | Observação Contábil |
|---|---:|---:|---|
| **W1 (Vendedora)** | `440_000_000` (`440,000000`) | `1_032_178_300` (`1.032,178300`) | `500 - 10 (P2P) - 30 (DvP) - 20 (escrow demo) = 440 EURt`; `1.000 + 32,178300 (sellerNet) = 1.032,178300 USDt` |
| **W2 (Compradora)** | `140_000_000` (`140,000000`) | `1_945_890_800` (`1.945,890800`) | `100 + 10 (P2P) + 30 (DvP) = 140 EURt`; `2.000 - 32,501700 (DvP) - 21,607500 (escrow demo) = 1.945,890800 USDt` |
| **FeeCollector** | `0` (`0,000000`) | **`323_400` (`0,323400`)** | Exatamente `161_700` (`sellerFee`) + `161_700` (`buyerFee`) = `323_400` (`1,00%` sobre `32,340000 USDt`) |
| **SecondaryMarket (Escrow)** | `20_000_000` (`20,000000`) | `21_607_500` (`21,607500`) | Custódia ativa exclusiva da oferta `#2` e proposta `#2` abertas para a UI |
| **W8 (Teto 20%)** | `1_680_000_000` (`1.680,000000`) | `1_000_000_000` (`1.000,000000`) | Intacta após `auditTransferAttempt` (M1) — auditoria não move fundos |

### 4.5 Sincronização Frontend (`npm run sync:deployments`)
Após o ciclo no Anvil, `npm run sync:deployments` leu `contracts/deployments/31337.json` e atualizou `web/src/config/deployments.generated.ts` (importado por `web/src/config/contracts.ts`) mantendo `null` como fallback seguro para `84532` e `11155111` até o deploy em testnet pública.
