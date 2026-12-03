# 06 — Guia de Deploy, Verificação, Seed e Provas On-Chain

> **Status do Deploy:** **Concluído e Verificado na Base Sepolia (`84532`)** — **8/8 contratos verificados** no Basescan (Etherscan API v2) e Sourcify (incluindo `ProtocolTimelock`, `AccessControlDefaultAdminRules` e mitigação `AUD8-01`), papéis operacionais segregados (`#10..#14`), Seed `W1..W9` assinado por cada papel real, Provas 1–4 e Provas B1–B2 (`status = 0x0`) mineradas on-chain e `web/src/config/deployments.generated.ts` sincronizado com `--exclude-local`.

Este documento registra o procedimento operacional reprodutível e as evidências reais da publicação, verificação (via **Etherscan API v2** e **Sourcify**), população com as carteiras sintéticas (`W1..W9`), geração de provas auditáveis (sucessos, trilha de auditoria `TransferAttemptBlocked` e *reverts* reais `status = 0x0`) e sincronização com o frontend Next.js na **Base Sepolia (L2 principal — `84532`)**, mantendo também o roteiro compatível para **Ethereum Sepolia (L1 reserva — `11155111`)** e o registro da validação E2E local no **Anvil (`31337`)**.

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
  --rpc-url base_sepolia --broadcast --slow --verify)

# 2. Seed determinístico (Etapa A.5 publica lastro 1:1 de 10.000 por ativo ANTES do mint; W5/W9 recebem TTL curto na Etapa C)
(cd contracts && forge script script/SeedProtocol.s.sol:SeedProtocol \
  --rpc-url base_sepolia --broadcast --slow)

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
(cd contracts && forge script script/DeployProtocol.s.sol:DeployProtocol --rpc-url sepolia --broadcast --slow --verify)
(cd contracts && forge script script/SeedProtocol.s.sol:SeedProtocol --rpc-url sepolia --broadcast --slow)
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

**Status:** **Concluído e Verificado na Base Sepolia (`84532`)**  
**Metadados do Deploy** (fontes canônicas: `contracts/deployments/84532.json`, `contracts/deployments/84532.wallets.json` e `contracts/broadcast/DeployProtocol.s.sol/84532/run-latest.json`):
- **Rede / Chain ID:** Base Sepolia (`84532`)
- **Bloco de Referência do Deploy (`deployedBlock`):** `66983582` *(criação dos 8 contratos minerada nos blocos `66983665`–`66983692`; handover de `GOVERNANCE_ROLE` para o `ProtocolTimelock` concluído no mesmo broadcast)*
- **Timestamp do Deploy (`deployedAt`):** `1796318585`
- **Parâmetros On-Chain:** `allowedJurisdictions = [76, 620, 276, 840, 826]`, `maxConcentrationBps = 2000` (`20,00%`), `primaryFeeBps = 50`, `sellerFeeBps = 50`, `buyerFeeBps = 50`, `timelockMinDelay = 15s` *(testnet; 48h testado em `GovernanceTimelock.t.sol`)*, `adminTransferDelay = 172800s` (`48h`).

### 2.1 Contratos Verificados (8/8 no Basescan e Sourcify)

| Contrato | Símbolo / Papel | Endereço (Base Sepolia `84532`) | Bloco / Tx de Criação | Verificação | Link Basescan Sepolia |
|---|---|---|---:|---|---|
| **ProtocolTimelock** | Governança com atraso (`15s` testnet / `48h` prod) | `0x7B3CeF6EaDeEb19dea6F9B60fC5B36DfE939BFF9` | `66983665` ([tx](https://sepolia.basescan.org/tx/0x2d4cd8267a752612b288b468ce7b76c8103003c253d96bea56fc2517e653f9df)) | Basescan + Sourcify | [Ver código no Basescan](https://sepolia.basescan.org/address/0x7B3CeF6EaDeEb19dea6F9B60fC5B36DfE939BFF9#code) |
| **IdentityRegistry** | Registro técnico KYC / Jurisdição / Carência (2-step admin) | `0x28148DffaB5C290fA47B264f312dDE425633B335` | `66983668` ([tx](https://sepolia.basescan.org/tx/0x40a09c36434fc094241b674e94fadeedcecd0b0ac9fe15bb583154ce9bfa5a1c)) | Basescan + Sourcify | [Ver código no Basescan](https://sepolia.basescan.org/address/0x28148DffaB5C290fA47B264f312dDE425633B335#code) |
| **ComplianceEngine** | Motor determinístico v1 (`20,00%`, 2-step admin) | `0x76D9b562065d28570C305F65708C84211D66d249` | `66983672` ([tx](https://sepolia.basescan.org/tx/0xa0f544ca7c60263ba327a294fe99f46a702b736fa036425d576c4c5d6f5744aa)) | Basescan + Sourcify | [Ver código no Basescan](https://sepolia.basescan.org/address/0x76D9b562065d28570C305F65708C84211D66d249#code) |
| **RegulatedToken (EURt)** | Euro Tokenizado (`6` dec, `PAUSER_ROLE` + Timelock) | `0x515dBd04e53AAa12b96AE757e2bbE16Bb167e554` | `66983678` ([tx](https://sepolia.basescan.org/tx/0x34c423b6d9971d9eceb1c9b9c9aa4b459756fef4742759194dc8fe1899296187)) | Basescan + Sourcify | [Ver código no Basescan](https://sepolia.basescan.org/address/0x515dBd04e53AAa12b96AE757e2bbE16Bb167e554#code) |
| **RegulatedToken (USDt)** | Dólar Tokenizado (`6` dec, `PAUSER_ROLE` + Timelock) | `0xC7E4E174A063D6C0d17E7B4bEbF81456c3C4a3eA` | `66983682` ([tx](https://sepolia.basescan.org/tx/0x2021881f6b4133fcbdbd6dd7fd03230aebff6066c15e6a04be60308b123dddb8)) | Basescan + Sourcify | [Ver código no Basescan](https://sepolia.basescan.org/address/0xC7E4E174A063D6C0d17E7B4bEbF81456c3C4a3eA#code) |
| **RegulatedToken (GBPt)** | Libra Tokenizada (`6` dec, `PAUSER_ROLE` + Timelock) | `0x3E256F54A0311d2EBF95cD1A0203534da2197AA2` | `66983685` ([tx](https://sepolia.basescan.org/tx/0xa9c53f494dd7c07a5160a525ad0eeecdb522ff88f4843aa8eca05e503ee7800b)) | Basescan + Sourcify | [Ver código no Basescan](https://sepolia.basescan.org/address/0x3E256F54A0311d2EBF95cD1A0203534da2197AA2#code) |
| **SecondaryMarket** | Escrow + DvP (`50/50/50 bps`, 2-step admin) | `0x3bdb6262CEaEb1C30f208946f46168F8C02a5478` | `66983688` ([tx](https://sepolia.basescan.org/tx/0xd241ba2916f996d54e24ee64317a7f718cbc8807042cfa36c4e8ed358ff7ce19)) | Basescan + Sourcify | [Ver código no Basescan](https://sepolia.basescan.org/address/0x3bdb6262CEaEb1C30f208946f46168F8C02a5478#code) |
| **ReserveAttestation** | Prova de Lastro + Auto-Pausa + Mitigação AUD8-01 | `0x92762Be76fe8D1bf282aB83bd59c7610BAde433f` | `66983692` ([tx](https://sepolia.basescan.org/tx/0xf3a5a2b9a9a2605b8e5e5b74012bfdf1f9cc6c4f1e7e7e8b9bd076d3ca31cbc1)) | Basescan + Sourcify | [Ver código no Basescan](https://sepolia.basescan.org/address/0x92762Be76fe8D1bf282aB83bd59c7610BAde433f#code) |

### 2.2 Papéis Operacionais Segregados e Carteiras Sintéticas (`W1..W9`)

Endereços públicos derivados para a execução na **Base Sepolia (`84532`)** (`seededAt = 1796318999`, `shortKycTtlSeconds = 180`, `w5AndW9KycExpiresAt = 1796319183`, `w6LockupUntil = 1797370203`, `w9LockupUntil = 1797183003`):

| Conta / ID | Papel / Perfil de Compliance | Endereço Público (Base Sepolia `84532`) | Link Basescan Sepolia |
|---|---|---|---|
| **ADMIN (Deployer)** | `DEFAULT_ADMIN_ROLE` (2 etapas, `48h` delay) + Tesouraria | `0x4089cf9E3a63835646543D17a1B600d14d5Ed61b` | [Basescan](https://sepolia.basescan.org/address/0x4089cf9E3a63835646543D17a1B600d14d5Ed61b) |
| **COMPLIANCE (`#10`)** | `COMPLIANCE_ROLE` exclusivo no `IdentityRegistry` | `0xD61484a187562893AaC7De084780F8606b1372b1` | [Basescan](https://sepolia.basescan.org/address/0xD61484a187562893AaC7De084780F8606b1372b1) |
| **ISSUER (`#11`)** | `ISSUER_ROLE` exclusivo em `EURt`, `USDt` e `GBPt` | `0x0f1C94f6f9c80ba9C70703E36398F422f71b9153` | [Basescan](https://sepolia.basescan.org/address/0x0f1C94f6f9c80ba9C70703E36398F422f71b9153) |
| **GOVERNANCE (`#12`)** | Proposer/Executor/Canceller do `ProtocolTimelock` + `PAUSER_ROLE` emergencial | `0x13EdDf9AD502D6790f0FeA05bB2Be7313c857068` | [Basescan](https://sepolia.basescan.org/address/0x13EdDf9AD502D6790f0FeA05bB2Be7313c857068) |
| **ATTESTER (`#13`)** | `ATTESTER_ROLE` exclusivo no `ReserveAttestation` | `0x3F6c316cFf5E275D983F92e3DB6D70cc9fd3d404` | [Basescan](https://sepolia.basescan.org/address/0x3F6c316cFf5E275D983F92e3DB6D70cc9fd3d404) |
| **FeeCollector (`#14`)** | Coletor dedicado de spread (`100 bps`, `isSystemExempt`) | `0x9A38c2F5B115dFc5d2F1d1e5b43699e4eD218b30` | [Basescan](https://sepolia.basescan.org/address/0x9A38c2F5B115dFc5d2F1d1e5b43699e4eD218b30) |
| **W1** | Aprovada / Vendedora (`APPROVED`, BR `76`) | `0x563A85E6226BfC773B7f2697834181C871329F9d` | [Basescan](https://sepolia.basescan.org/address/0x563A85E6226BfC773B7f2697834181C871329F9d) |
| **W2** | Aprovada / Compradora (`APPROVED`, PT `620`) | `0xd9588961856CD02DA03A415909EAdAc64880b3E7` | [Basescan](https://sepolia.basescan.org/address/0xd9588961856CD02DA03A415909EAdAc64880b3E7) |
| **W3** | Não Cadastrada (`NONE`, jurisdição `0`) | `0x3dafFD0122Db8F36f09978747dFC0C2c32aA5eD8` | [Basescan](https://sepolia.basescan.org/address/0x3dafFD0122Db8F36f09978747dFC0C2c32aA5eD8) |
| **W4** | Revogada (`REVOKED`, BR `76`) | `0xceA2DE9077e477E00ccf4EA3614259070938DaC6` | [Basescan](https://sepolia.basescan.org/address/0xceA2DE9077e477E00ccf4EA3614259070938DaC6) |
| **W5** | KYC Expirado (`APPROVED`, DE `276`, expira em `1796319183`) | `0xd2DA657F1bA6B8cFA2B1f90B8C5D2E3035270b96` | [Basescan](https://sepolia.basescan.org/address/0xd2DA657F1bA6B8cFA2B1f90B8C5D2E3035270b96) |
| **W6** | Em Carência (`APPROVED`, BR `76`, `lockupUntil = 1797370203`) | `0xD59DC7F22b3b101949bcf793BC8C7a094ed610F1` | [Basescan](https://sepolia.basescan.org/address/0xD59DC7F22b3b101949bcf793BC8C7a094ed610F1) |
| **W7** | Jurisdição Restrita (`APPROVED`, `999`) | `0xE25Da30472daeD1dbb4386BBcD85ED686C3a13a5` | [Basescan](https://sepolia.basescan.org/address/0xE25Da30472daeD1dbb4386BBcD85ED686C3a13a5) |
| **W8** | Fronteira de Concentração `20%` (`APPROVED`, BR `76`, `1.680 EURt`) | `0x2DCC4dDfb468290CAe3C18Cf878cc5B26c921720` | [Basescan](https://sepolia.basescan.org/address/0x2DCC4dDfb468290CAe3C18Cf878cc5B26c921720) |
| **W9** | Multi-falha (Expirada `1796319183` + Carência `1797183003` + Jurisdição `999`) | `0x53A69eaBcbc18725C7209D80B387ecb252e5E044` | [Basescan](https://sepolia.basescan.org/address/0x53A69eaBcbc18725C7209D80B387ecb252e5E044) |

---

## 3. Registro de Provas On-Chain — Base Sepolia (`84532`)

Evidências reais extraídas de `contracts/deployments/84532.proofs.json`, `contracts/broadcast/GenerateProofs.s.sol/84532/run-latest.json` e `contracts/deployments/84532.blocked-proofs.json` (`generatedAt = 1796319159`).

### 3.1 Provas de Execução, Auditoria e Mercado Secundário (Provas 1 a 4 — `status = 0x1`)

| Prova / Etapa | Operação / Cenário | Resultado On-Chain Observado | Bloco | Tx Hash (`84532`) | Link Basescan Sepolia |
|---|---|---|---:|---|---|
| **Prova 1 (P2P)** | `EURt.transfer` (`W1 → W2`, `10,000000 EURt`) | `status = 0x1` (sucesso) | `66986536` | `0x08e57abb5c811fd53f282c0ca4b653ca0f942c6a2ac50f51527aa2db268f1206` | [Basescan Tx](https://sepolia.basescan.org/tx/0x08e57abb5c811fd53f282c0ca4b653ca0f942c6a2ac50f51527aa2db268f1206) |
| **Prova 2 (Auditoria M1)** | `ComplianceEngine.auditTransferAttempt` (`EURt`, `W6 → W8`, `500,000000 EURt`) | `status = 0x1`, `TransferAttemptBlocked` (`primaryCode = 11`, `failureMask = 0x0C00`, `maxAllowedAmount = 320 EURt`) | `66986539` | `0x8ba25fcdd1e6c81cc01c4a2174786180c9b867015fd28839e3c848127f53ff35` | [Basescan Tx](https://sepolia.basescan.org/tx/0x8ba25fcdd1e6c81cc01c4a2174786180c9b867015fd28839e3c848127f53ff35) |
| **Prova 3a (`createOffer`)** | `SecondaryMarket.createOffer` (`W1`, Oferta `#1`: `30 EURt`, mín. `31,50 USDt`) | `status = 0x1`, evento `OfferCreated` | `66986544` | `0x03aba2ea4b5ff8a1a821563b152e16788e1fe8440241ad526b8719c2ae3a758b` | [Basescan Tx](https://sepolia.basescan.org/tx/0x03aba2ea4b5ff8a1a821563b152e16788e1fe8440241ad526b8719c2ae3a758b) |
| **Prova 3b (`submitBid`)** | `SecondaryMarket.submitBid` (`W2`, Proposta `#1`: `32,34 USDt` bruto, `32,5017 USDt` total) | `status = 0x1`, evento `BidSubmitted` | `66986549` | `0x6191c253524f63ddffb7f6cecd7327f3ea4ff71ba009331ad567bcd1190a6070` | [Basescan Tx](https://sepolia.basescan.org/tx/0x6191c253524f63ddffb7f6cecd7327f3ea4ff71ba009331ad567bcd1190a6070) |
| **Prova 3c (`acceptBid` DvP)** | `SecondaryMarket.acceptBid` (`W1`, Oferta `#1` × Proposta `#1` — liquidação DvP) | `status = 0x1`, `OfferSettled` (`sellerNet = 32,178300 USDt`, `platformFee = 0,323400 USDt`) | `66986551` | `0xa4c2679a9ca5e405d1d1d342a41a2a74cbed509395cf0470ef6edf556c688289` | [Basescan Tx](https://sepolia.basescan.org/tx/0xa4c2679a9ca5e405d1d1d342a41a2a74cbed509395cf0470ef6edf556c688289) |
| **Prova 4a (`createOffer`)** | `SecondaryMarket.createOffer` (`W1`, Oferta `#2` p/ Demo UI: `20 EURt`, mín. `21 USDt`) | `status = 0x1`, Oferta `#2` em `OPEN` | `66986558` | `0xd312dfc45a7df4c88c199e82cc3aca92506efd2b5c6e82e55a1f1303a8a6b926` | [Basescan Tx](https://sepolia.basescan.org/tx/0xd312dfc45a7df4c88c199e82cc3aca92506efd2b5c6e82e55a1f1303a8a6b926) |
| **Prova 4b (`submitBid`)** | `SecondaryMarket.submitBid` (`W2`, Proposta `#2` p/ Demo UI: `21,50 USDt` bruto) | `status = 0x1`, Proposta `#2` em `OPEN` | `66986563` | `0xf8975792e4b4db8dcddefa1f257fd2e52a413c7e26b03af7e011b10ff2b74497` | [Basescan Tx](https://sepolia.basescan.org/tx/0xf8975792e4b4db8dcddefa1f257fd2e52a413c7e26b03af7e011b10ff2b74497) |

### 3.2 Provas de Bloqueio Real On-Chain (Provas B1 e B2 — `status = 0x0`)

Transações submetidas diretamente ao contrato `EURt` (`0x515dBd04e53AAa12b96AE757e2bbE16Bb167e554`) fora da interface web:

| Prova | Cenário / Chamada Direta | Status On-Chain | Erro Esperado & Seletor | Bloco | Gas Used | Tx Hash (`84532`) | Link Basescan Sepolia |
|---|---|---|---|---:|---:|---|---|
| **Prova B1** | Tentativa direta em carência (`W6 → W2`, `10,000000 EURt`) | **`status = 0x0` (REVERT real)** | `SenderLockupActive` (`0x5afcd3c4`) | `66986572` | `77.274` | `0xc0dae1fa33505188863c24540813427624e262fbf2fd91ab7498ef33a207b0d3` | [Basescan Tx](https://sepolia.basescan.org/tx/0xc0dae1fa33505188863c24540813427624e262fbf2fd91ab7498ef33a207b0d3) |
| **Prova B2** | Tentativa direta p/ não cadastrada (`W1 → W3`, `10,000000 EURt`) | **`status = 0x0` (REVERT real)** | `RecipientNotRegistered` (`0x080dc241`) | `66986583` | `72.220` | `0xa7d104ac39040513111dbeaefd5d31ab37597053809de755c9f972474f82ec68` | [Basescan Tx](https://sepolia.basescan.org/tx/0xa7d104ac39040513111dbeaefd5d31ab37597053809de755c9f972474f82ec68) |

### 3.3 Conferência Contábil Pós-Provas na Base Sepolia (`84532.proofs.json`)

| Conta / Contrato | Saldo Final `EURt` (atômico / humano) | Saldo Final `USDt` (atômico / humano) | Observação Contábil |
|---|---:|---:|---|
| **Supply Total (`EURt` / `USDt`)** | `10_000_000_000` (`10.000,000000`) | `10_000_000_000` (`10.000,000000`) | Lastro 1:1 publicado previamente em `ReserveAttestation` |
| **W1 (Vendedora)** | `440_000_000` (`440,000000`) | `1_032_178_300` (`1.032,178300`) | `500 - 10 (P2P) - 30 (DvP) - 20 (escrow #2) = 440 EURt`; `1.000 + 32,178300 (sellerNet) = 1.032,178300 USDt` |
| **W2 (Compradora)** | `140_000_000` (`140,000000`) | `1_945_890_800` (`1.945,890800`) | `100 + 10 (P2P) + 30 (DvP) = 140 EURt`; `2.000 - 32,501700 (DvP) - 21,607500 (escrow #2) = 1.945,890800 USDt` |
| **FeeCollector** | `0` (`0,000000`) | **`323_400` (`0,323400`)** | Exatamente `161_700` (`sellerFee`) + `161_700` (`buyerFee`) = `323_400` (`1,00%` sobre `32,340000 USDt`) |
| **SecondaryMarket (Escrow)** | `20_000_000` (`20,000000`) | `21_607_500` (`21,607500`) | Custódia ativa exclusiva da oferta `#2` e proposta `#2` (`OPEN`) para demonstração na UI |
| **W8 (Fronteira 20%)** | `1_680_000_000` (`1.680,000000`) | `1_000_000_000` (`1.000,000000`) | Intacta após `auditTransferAttempt` (M1) — auditoria on-chain não movimenta fundos |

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
Após a validação local no Anvil (`31337`) e o subsequente deploy oficial na **Base Sepolia (`84532`)**, a execução de `npm run sync:deployments -- --exclude-local` consolidou em `web/src/config/deployments.generated.ts` (importado por `web/src/config/contracts.ts`) todos os 7 contratos verificados, `deployedBlock = 66607089`, `demoWallets` (`W1..W9`), `proofs` e `blockedProofs` da Base Sepolia (`84532`), mantendo `null` como fallback seguro para `31337` (excluído para produção) e `11155111` (rede reserva).
