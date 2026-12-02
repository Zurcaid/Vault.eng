# Transferência Regulada e Mercado Secundário de Moedas Tokenizadas

## Objetivo

Construir uma aplicação descentralizada (dApp) em rede de testes que aplica **regras de conformidade diretamente nos contratos inteligentes** de ativos digitais (moedas tokenizadas fictícias `EURt`, `USDt`, `GBPt`), garantindo que nenhuma transferência proibida seja executada — mesmo fora da interface web.

Além de validar automaticamente regras como carteira aprovada, jurisdição, período de carência e limite de concentração sem expor dados pessoais na blockchain (Zero PII / LGPD), o sistema oferece:
* **Mensagens de erro legíveis em português**, explicando o motivo de cada bloqueio e a ação recomendada ao usuário (incluindo múltiplas falhas simultâneas via `failureMask`).
* **Mercado secundário fechado** entre carteiras verificadas (oferta, proposta, aceite, cancelamento, expiração e liquidação atômica DvP), acompanhado de uma regra econômica transparente (cotação de tela, spread, penalidade proporcional de saída antecipada e Alerta de Proteção ao Vendedor).
* **Suíte de testes automatizados** (unitários, de concorrência e de invariantes/fuzzing) provando que as regras não podem ser contornadas.

---

## Deploy e Endereços On-Chain — Base Sepolia (`84532`)

- **Status:** **Concluído e Verificado na Base Sepolia (`84532`)** — 7/7 contratos verificados no Basescan (Etherscan API v2) e Sourcify, Seed `W1..W9` concluído, Provas 1–4 e Provas B1–B2 (`status = 0x0`) mineradas on-chain (`deployedBlock = 66607089`).
- **Interface Web Pública (Vercel):** `_A preencher com a URL pública da Vercel após publicação_`
- **Provas On-Chain, Carteiras `W1..W9` e Recibos Completos:** [`docs/06-deploy-e-provas-onchain.md`](./docs/06-deploy-e-provas-onchain.md)

| Contrato | Papel | Endereço (Base Sepolia `84532`) | Basescan (Código Verificado) |
|---|---|---|---|
| **IdentityRegistry** | Registro técnico KYC / Jurisdição / Carência (Zero PII) | `0x0A6334BEd432aBA85F5451c4B4626a45825d30Cd` | [Verificado no Basescan](https://sepolia.basescan.org/address/0x0A6334BEd432aBA85F5451c4B4626a45825d30Cd#code) |
| **ComplianceEngine** | Motor determinístico v1 (4 regras + `failureMask`) | `0x51bb9DBcBa69DC47CcB5ceB86b0b2AF53858e9Ac` | [Verificado no Basescan](https://sepolia.basescan.org/address/0x51bb9DBcBa69DC47CcB5ceB86b0b2AF53858e9Ac#code) |
| **RegulatedToken (`EURt`)** | Euro Tokenizado (`6` decimais) | `0x20829E13B2b589413A92E312f8C92D3713623e0b` | [Verificado no Basescan](https://sepolia.basescan.org/address/0x20829E13B2b589413A92E312f8C92D3713623e0b#code) |
| **RegulatedToken (`USDt`)** | Dólar Tokenizado (`6` decimais) | `0xbB0F74251adB44a0106AD8a988C2aeec056f8406` | [Verificado no Basescan](https://sepolia.basescan.org/address/0xbB0F74251adB44a0106AD8a988C2aeec056f8406#code) |
| **RegulatedToken (`GBPt`)** | Libra Tokenizada (`6` decimais) | `0x6504adF5F472b9d12DbAEd03f54C0EaBCa747d0f` | [Verificado no Basescan](https://sepolia.basescan.org/address/0x6504adF5F472b9d12DbAEd03f54C0EaBCa747d0f#code) |
| **SecondaryMarket** | Escrow + Liquidação Atômica DvP (`50/50/50 bps`) | `0x394387B3F4732d64602BF8e0DA257f950476e61c` | [Verificado no Basescan](https://sepolia.basescan.org/address/0x394387B3F4732d64602BF8e0DA257f950476e61c#code) |
| **ReserveAttestation** | Prova de Lastro + Pausa Automática (Fase 8) | `0x8cAa4ab7861D4Eb6DdbC2d789d90227718db3FC8` | [Verificado no Basescan](https://sepolia.basescan.org/address/0x8cAa4ab7861D4Eb6DdbC2d789d90227718db3FC8#code) |

---

## Deploy e Endereços On-Chain — Base Sepolia (`84532`)

* **Status do Protocolo:** **Concluído e Verificado na Base Sepolia (Chain ID `84532`)** — 7/7 contratos verificados no Basescan (Etherscan API v2) e Sourcify (`deployedBlock: 66607089`).
* **Aplicação Web Pública (Vercel):** `_A preencher após publicação na Vercel_`
* **Provas On-Chain (Provas 1–4, Reverts B1–B2 `status = 0x0` e `W1..W9`):** consulte o registro completo em [`docs/06-deploy-e-provas-onchain.md`](./docs/06-deploy-e-provas-onchain.md).

| Contrato | Papel | Endereço (Base Sepolia `84532`) | Verificação / Basescan |
|---|---|---|---|
| **IdentityRegistry** | Registro técnico KYC / Jurisdição / Carência (Zero PII) | `0x0A6334BEd432aBA85F5451c4B4626a45825d30Cd` | [Verificado no Basescan](https://sepolia.basescan.org/address/0x0A6334BEd432aBA85F5451c4B4626a45825d30Cd#code) |
| **ComplianceEngine** | Motor determinístico v1 (4 regras + `failureMask`) | `0x51bb9DBcBa69DC47CcB5ceB86b0b2AF53858e9Ac` | [Verificado no Basescan](https://sepolia.basescan.org/address/0x51bb9DBcBa69DC47CcB5ceB86b0b2AF53858e9Ac#code) |
| **RegulatedToken (`EURt`)** | Euro Tokenizado (`6` decimais) | `0x20829E13B2b589413A92E312f8C92D3713623e0b` | [Verificado no Basescan](https://sepolia.basescan.org/address/0x20829E13B2b589413A92E312f8C92D3713623e0b#code) |
| **RegulatedToken (`USDt`)** | Dólar Tokenizado (`6` decimais) | `0xbB0F74251adB44a0106AD8a988C2aeec056f8406` | [Verificado no Basescan](https://sepolia.basescan.org/address/0xbB0F74251adB44a0106AD8a988C2aeec056f8406#code) |
| **RegulatedToken (`GBPt`)** | Libra Tokenizada (`6` decimais) | `0x6504adF5F472b9d12DbAEd03f54C0EaBCa747d0f` | [Verificado no Basescan](https://sepolia.basescan.org/address/0x6504adF5F472b9d12DbAEd03f54C0EaBCa747d0f#code) |
| **SecondaryMarket** | Escrow + Liquidação Atômica DvP (`50/50/50 bps`) | `0x394387B3F4732d64602BF8e0DA257f950476e61c` | [Verificado no Basescan](https://sepolia.basescan.org/address/0x394387B3F4732d64602BF8e0DA257f950476e61c#code) |
| **ReserveAttestation** | Prova de Lastro + Pausa Automática (Fase 8) | `0x8cAa4ab7861D4Eb6DdbC2d789d90227718db3FC8` | [Verificado no Basescan](https://sepolia.basescan.org/address/0x8cAa4ab7861D4Eb6DdbC2d789d90227718db3FC8#code) |

---

## Estrutura do Monorepo e Documentação

```text
.
├── docs/
│   ├── 00-versoes-e-ambiente.md     # Versões exatas fixadas, setup local e deploy na Vercel
│   ├── 01-regras-e-compliance.md    # As 4 regras on-chain, fronteiras, carteiras W1..W9 e LGPD
│   ├── 02-matriz-decisoes.md        # Códigos 0..13, bitmask, 16 erros de mercado e cenários M1..M6
│   ├── 03-modelo-economico.md       # Penalidade linear, Corredor Ganha-Ganha e máquina de estados DvP
│   ├── 04-governanca-e-auditoria.md # RBAC (AccessControl v5), upgrade ERC-165 e trilha de bloqueios
│   ├── 05-invariantes-e-testes.md   # Catálogo formal INV-01..INV-08, stateless fuzzing e evidências Foundry
│   ├── 06-deploy-e-provas-onchain.md # Guia Base Sepolia / Sepolia, provas on-chain e evidência Anvil
│   └── 07-prova-de-lastro-e-pausa-automatica.md # Módulo Fase 8 ReserveAttestation, auto-pausa e recuperação manual
├── shared/                          # Pacote interno "@rwa/shared" (catálogo de erros + cálculo econômico)
├── contracts/                       # Workspace Foundry (Solidity 0.8.24 / cancun + OpenZeppelin v5.1.0)
├── web/                             # Frontend Next.js 15 (App Router + Tailwind v4 + wagmi v2 + viem)
├── scripts/
│   ├── sync-abi.mjs                 # Sincroniza ABIs de contracts/out/ -> web/src/abi/ (`as const`)
│   ├── sync-deployments.mjs         # Sincroniza deployments, deployedBlock e demoWallets -> web/src/config/
│   └── broadcast-blocked-proof.sh   # Gera provas reais de revert on-chain (status = 0) via cast send
├── Makefile                         # Atalhos: setup, build, test, anvil, sync-abi, sync-deployments, deploy-*
└── .env.example                     # Variáveis separadas por escopo (Públicas, Sandbox servidor, Foundry)
```

---

## Instalação e Execução Rápida

> Consulte [`docs/00-versoes-e-ambiente.md`](./docs/00-versoes-e-ambiente.md) para todas as versões fixadas e instruções detalhadas de deploy na Vercel.

```bash
# 1. Copie as variáveis de ambiente (sem segredos versionados)
cp .env.example .env

# 2. Setup completo: submódulos Git, dependências npm, compilação Foundry e geração de ABIs tipados
make setup
# (ou sem make: git submodule update --init --recursive && npm run setup)

# 3. Execute os testes Foundry
make test
# (ou: cd contracts && forge test -vvv)

# 4. Inicie o frontend Next.js (modo leitura Base Sepolia pronto sem carteira)
make dev
# (ou: npm run dev)
```

Comandos úteis adicionais:
* `make anvil` — sobe nó local Anvil (`chainId 31337`) com contas determinísticas mapeadas em `contracts/script/TestWallets.sol`.
* `make sync-abi` (ou `npm run sync:abi`) — regenera `web/src/abi/*.ts` a partir de `contracts/out/`.
* `make sync-deployments` (ou `npm run sync:deployments`) — sincroniza endereços, `deployedBlock`, `demoWallets` (`W1..W9`) e provas de `contracts/deployments/` para `web/src/config/deployments.generated.ts` (use `-- --exclude-local` para omitir `31337`).
* `make deploy-local` — executa o pipeline E2E completo contra o Anvil local (`DeployProtocol`, `SeedProtocol`, `GenerateProofs --slow`, `broadcast-blocked-proof.sh` e `sync:deployments`).
* `make deploy-base-sepolia` / `make deploy-sepolia` — valida `.env` (*preflight*), publica + verifica contratos via Etherscan API v2, popula `W1..W9`, gera provas on-chain (incluindo reverts `status = 0`) e sincroniza o frontend.
* `npm run build` — executa o build de produção Next.js (`next build`) simulando o ambiente da Vercel.

---

## Arquitetura e Stack

### Contratos Inteligentes (On-Chain)
* **`IdentityRegistry`**: armazena apenas o endereço da carteira e estados técnicos (`aprovada`, `jurisdição`, `fim da carência`, `kycExpiresAt`), sem dados pessoais (LGPD).
* **`ComplianceEngine`**: avalia as 4 regras em ordem fixa e expõe `validateTransfer()`, `simulateTransfer()`, `canTransfer()` e `auditTransferAttempt()`.
* **`RegulatedToken` (ERC-20)**: intercepta toda movimentação em `_update()` (cobrindo `transfer`, `transferFrom`, emissão e queima) e já nasce com gancho opcional (`IReserveAttestation`) para plugar a prova de lastro posteriormente.
* **`SecondaryMarket`**: gerencia ofertas, propostas e liquidação atômica (DvP), revalidando a elegibilidade das carteiras no momento exato da execução.
* **`ReserveAttestation` *(Fase 8 — Concluído)***: módulo plug-in ERC-165 (`contracts/src/ReserveAttestation.sol`) que registra atestações técnicas de lastro (Zero PII), bloqueia novas emissões descobertas/expiradas (Código `13`), aciona pausa automática em déficit ou expiração (incluindo watchdog *permissionless*) e exige recuperação manual (`unpause()`) por `GOVERNANCE_ROLE`.

### Tecnologias Fixadas
* **Contratos e Testes:** Solidity `0.8.24` (`cancun`), OpenZeppelin Contracts `v5.1.0`, `forge-std` `v1.9.7` e Foundry `v1.10.1` (`forge`, `anvil`, `cast`).
* **Redes:** **Base Sepolia (L2 — `84532`)** como rede principal de produção/demo, **Ethereum Sepolia (L1 — `11155111`)** como reserva 100% EVM e **Anvil (`31337`)** local.
* **Frontend Web:** Next.js `15.5.29` (App Router + TypeScript `5.9.3` strict), Tailwind CSS `4.3.5`, `viem` `2.58.8`, `wagmi` `2.19.5` (conector `injected()`) e `@tanstack/react-query` `5.108.4`.

---

## Passo a Passo até a Entrega

### Fase 1: Modelagem e Regras de Negócio (Antes do Código)
- [X] Definir as **4 regras de transferência** e sua ordem exata de avaliação (carteira aprovada → jurisdição → carência → limite de concentração), especificando unidades e fronteiras.
- [X] Criar a **matriz de decisões** mapeando `Código de Erro` → `Regra acionada` → `Mensagem em português` → `Ação sugerida` (incluindo cenários com múltiplas falhas `M1..M6`).
- [X] Elaborar a **regra econômica** do mercado secundário com exemplo numérico aberto: cotação de tela, spread da plataforma, penalidade proporcional de saída antecipada e justificativa de atratividade.
- [X] Documentar o modelo de privacidade (KYC off-chain e apenas status técnico on-chain — Zero PII / LGPD).

### Fase 2: Configuração do Ambiente e Monorepo
- [X] Estruturar o monorepo com npm workspaces (`shared` como `@rwa/shared`, `web` em Next.js) e `/contracts` (Foundry), pronto para build na Vercel.
- [X] Configurar Foundry (`solc 0.8.24`, `cancun`) e instalar OpenZeppelin Contracts `v5.1.0` + `forge-std` `v1.9.7`, refinando `IRegulatedToken` para herdar `IERC20Metadata`.
- [X] Criar pipeline automático de sincronização de ABIs (`scripts/sync-abi.mjs`), mapeamento determinístico `TestWallets.sol` (`ADMIN` + `W1..W9`) e *smoke tests* (`SetupSmoke.t.sol` + página inicial Next.js com leitura ao vivo de bloco sem carteira).
- [X] Documentar versões exatas, variáveis de ambiente (`.env.example`), `.gitignore` estrito e guia de deploy na Vercel (`docs/00-versoes-e-ambiente.md`).

### Fase 3: Contratos de Conformidade e Token
- [X] Implementar `IdentityRegistry` com `AccessControl` (`DEFAULT_ADMIN_ROLE`, `COMPLIANCE_ROLE`).
- [X] Implementar `ComplianceEngine` com *Custom Errors*, `validateTransfer()`, `simulateTransfer()`, `canTransfer()` e `auditTransferAttempt()`.
- [X] Implementar `RegulatedToken` (`EURt`, `USDt`, `GBPt`, 6 decimais) herdando `ERC20`, `AccessControl` e `Pausable`, sobrescrevendo `_update()` para exigir aprovação do `ComplianceEngine`.
- [X] Manter no `RegulatedToken` o gancho opcional (`reserveAttestation` começando em `address(0)`) e upgrade versionável via ERC-165 (`setComplianceEngine`).

### Fase 4: Mercado Secundário
- [X] Modelar ofertas (`Offer`) e propostas (`Bid`) com estados claros: `OPEN`, `SETTLED`, `CANCELLED` e `EXPIRED`.
- [X] Implementar liquidação atômica protegida com `ReentrancyGuard` e padrão *Checks-Effects-Interactions* (evitando liquidação dupla).
- [X] Garantir revalidação obrigatória de remetente e destinatário no momento do aceite (tratando carteiras revogadas ou expiradas entre oferta e liquidação).
- [X] Emitir eventos completos (`OfferCreated`, `BidSubmitted`, `OfferSettled`, `OfferCancelled`, `BidRefunded`) para histórico auditável.

### Fase 5: Testes Automatizados (Unitários, Fuzzing e Invariantes)
- [X] Provisionar as 9 carteiras sintéticas (`W1..W9`) definidas em `TestWallets.sol`.
- [X] Escrever testes unitários para cada regra isolada e combinada (`M1..M6`), cobrindo fronteiras exatas e chamadas diretas a `transfer` e `transferFrom`.
- [X] Testar cenários críticos do mercado secundário: revogação entre oferta e aceite, tentativa de liquidação dupla, aceites concorrentes e expiração.
- [X] Implementar testes de *stateless fuzzing* (`ComplianceFuzz.t.sol`, `EconomicsFuzz.t.sol`) e invariantes *stateful* com Handler (`ProtocolHandler.sol`, `ProtocolInvariants.t.sol`) documentados em [`docs/05-invariantes-e-testes.md`](./docs/05-invariantes-e-testes.md).

### Fase 6: Publicação em Testnet e Evidências
- [X] Implementar pipeline reproduzível de deploy/verificação (`DeployProtocol.s.sol` com Etherscan API v2), seed determinístico (`SeedProtocol.s.sol`), provas on-chain (`GenerateProofs.s.sol`, `broadcast-blocked-proof.sh`) e sincronização (`sync-deployments.mjs`), validado ponta a ponta no Anvil (`31337`).
- [X] Executar `make deploy-base-sepolia` na **Base Sepolia (`84532`)** (com ETH de faucet), verificar os 7/7 contratos via `--verify` (Basescan + Sourcify) e registrar os endereços em `web/src/config/deployments.generated.ts` e links do Basescan em [`docs/06-deploy-e-provas-onchain.md`](./docs/06-deploy-e-provas-onchain.md).

### Fase 7: Interface Web (dApp)
- [X] Conectar camada `@rwa/shared` aos contratos publicados para tradução de erros/códigos em português.
- [X] Construir aba de **Transferência Direta** com pré-validação em tempo real (`simulateTransfer`) e Botão de Tentativa Direta.
- [X] Construir aba de **Mercado Secundário** com listagem de ofertas, criação de propostas, memória de cálculo visível e histórico via eventos.
- [X] Construir **Simulador de Compliance** e **Painel de Auditoria** (com suporte opcional ao modo Sandbox ao vivo).

### Fase 8: Nível Difícil *(Prova de Lastro + Pausa Automática — Concluída)*
- [X] Implementar o contrato `ReserveAttestation.sol` (ERC-165, `ATTESTER_ROLE`/`GOVERNANCE_ROLE`, pausa automática em déficit e watchdog *permissionless* `checkAndEnforceReserve`).
- [X] Conectar o endereço ao `RegulatedToken` (`EURt`, `USDt`, `GBPt`) via `setReserveAttestation()` no `DeployProtocol.s.sol` e publicar lastro 1:1 inicial no `SeedProtocol.s.sol` sem modificar os 4 contratos centrais auditados.
- [X] Validar bloqueio preventivo de emissões (`mint`, Código `13`) e pausa automática em déficit ou expiração com recuperação institucional manual-only.
- [X] Adicionar suíte completa de testes unitários, fuzzing (`FUZZ-06`/`FUZZ-07`), invariante `INV-08`, ações seguras no Modo Sandbox, painel interativo na Aba 4 e documentação em [`docs/07-prova-de-lastro-e-pausa-automatica.md`](./docs/07-prova-de-lastro-e-pausa-automatica.md).
