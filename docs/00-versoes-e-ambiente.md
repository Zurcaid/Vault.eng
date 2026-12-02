# 00 — Registro Oficial de Versões, Setup Local e Deploy na Vercel

Este documento fixa as versões exatas do compilador, bibliotecas Web3, toolchain Foundry e dependências do frontend utilizadas no monorepo, garantindo reprodutibilidade determinística em desenvolvimento local, CI e produção na **Vercel**.

---

## 1. Versões Exatas Fixadas

> [!IMPORTANT]
> Nenhuma dependência crítica utiliza `latest` solto. Todas as bibliotecas Solidity estão fixadas por tag + commit Git e todas as dependências TypeScript/Next.js possuem versões exatas no `web/package.json` + `package-lock.json`.

### Smart Contracts & Toolchain Foundry (`/contracts`)

| Componente | Versão / Tag Fixada | Commit / Detalhes |
|---|---|---|
| **Foundry (`forge`, `cast`, `anvil`, `chisel`)** | `v1.10.1` | `7c15a1dd0c` |
| **Solidity (`solc`)** | `0.8.24` | `evm_version = "cancun"`, `optimizer = true`, `optimizer_runs = 200` |
| **OpenZeppelin Contracts** | `v5.1.0` | `69c8def5f222ff96f2b5beff05dfba996368aa79` |
| **forge-std** | `v1.9.7` | `77041d2ce690e692d6e03cc812b57d1ddaa4d505` |
| **Perfis Foundry** | Fuzz `256` runs / Invariant `128` runs × depth `50` | `fail_on_revert = false` |

### Monorepo, Pacote Compartilhado e Frontend (`/shared`, `/web`)

| Componente | Versão Exata | Observação |
|---|---|---|
| **Node.js** | `v22.23.3` *(requisito `>=22.0.0`)* | Runtime de scripts e build Next.js |
| **npm (Workspaces)** | `10.9.9` | Workspaces na raiz: `["shared", "web"]` |
| **Next.js** | `15.5.29` | App Router + `transpilePackages: ["@rwa/shared"]` |
| **React / React DOM** | `19.3.1` | — |
| **viem** | `2.58.8` | Cliente EVM, tipagem estrita `as const` |
| **wagmi** | `2.19.5` | Integração v2 leve com `injected()` (MetaMask/EIP-1193) |
| **@tanstack/react-query** | `5.108.4` | Cache de leituras RPC |
| **Tailwind CSS** | `4.3.5` | Via `@tailwindcss/postcss@4.3.5` |
| **TypeScript** | `5.9.3` | `strict: true` em `shared` e `web` |
| **@types/node** | `22.20.7` | Alinhado com Node.js v22 |
| **@types/react / @types/react-dom** | `19.3.3` / `19.3.0` | — |

---

## 2. Redes Configuradas

| Rede | Chain ID | Papel | RPC Fallback Público | Explorador |
|---|---:|---|---|---|
| **Base Sepolia (L2)** | `84532` | **Principal (produção/demo)** | `https://sepolia.base.org` | `https://sepolia.basescan.org` |
| **Ethereum Sepolia (L1)** | `11155111` | **Secundária (reserva 100% EVM)** | `https://ethereum-sepolia-rpc.publicnode.com` | `https://sepolia.etherscan.io` |
| **Anvil Local** | `31337` | **Desenvolvimento local** *(habilitada com `NEXT_PUBLIC_ENABLE_ANVIL=true`)* | `http://127.0.0.1:8545` | — |

---

## 3. Setup Local em 3 Comandos

### Pré-requisitos
- **Node.js 22+** (`node -v`) e **npm 10+** (`npm -v`)
- **Submódulos Git (`openzeppelin-contracts` v5.1.0 e `forge-std` v1.9.7):** ao clonar o repositório pela primeira vez, use `--recursive` ou inicialize os submódulos explicitamente:
  ```bash
  git clone --recursive <url-do-repositorio>
  # ou, em um clone já existente:
  git submodule update --init --recursive
  ```
- **Foundry (`forge`, `anvil`, `cast`)**: caso não esteja instalado:
  ```bash
  curl -L https://foundry.paradigm.xyz | bash
  ~/.foundry/bin/foundryup -i v1.10.1
  ```
- Crie seu arquivo `.env` local a partir do modelo (nunca versione `.env`):
  ```bash
  cp .env.example .env
  ```

### Execução em 3 Passos

```bash
# 1. Inicializa submódulos Git, instala dependências npm, compila contratos (solc 0.8.24) e sincroniza ABIs
make setup
# (equivalente sem make: git submodule update --init --recursive && npm run setup)

# 2. Executa a suíte Foundry (smoke tests, interfaces, OpenZeppelin v5 e fuzz/invariantes)
make test
# (equivalente sem make: npm run contracts:test)

# 3. Inicia o frontend Next.js em http://localhost:3000 (modo leitura Base Sepolia pronto sem carteira)
make dev
# (equivalente sem make: npm run dev)
```

### Comandos Auxiliares

| Comando (`Makefile`) | Equivalente `npm` / CLI | Função |
|---|---|---|
| `make anvil` | `anvil --chain-id 31337 --host 127.0.0.1 --port 8545` | Sobe blockchain local determinística (contas `ADMIN` e `W1..W9` mapeadas em `contracts/script/TestWallets.sol`) |
| `make sync-abi` | `npm run sync:abi` | Extrai ABIs de `contracts/out/` para `web/src/abi/*.ts` (`as const`) |
| `make build` | `npm run contracts:build && npm run sync:abi && npm run sync:deployments -- --exclude-local && npm run build` | Valida compilação Solidity, sincronização de ABI, limpeza de `deployments.generated.ts` (excluindo `31337`) e `next build` de produção |
| `make typecheck` | `npm run typecheck` | Valida TypeScript estrito em `@rwa/shared` e `@rwa/web` |

---

## 4. Variáveis de Ambiente e Segurança (`.env.example` e `.gitignore`)

As variáveis em [`.env.example`](../.env.example) são estritamente separadas por escopo:

1. **Públicas do Frontend (`NEXT_PUBLIC_*`):** seguras para o navegador (`NEXT_PUBLIC_DEFAULT_CHAIN_ID=84532`, `NEXT_PUBLIC_BASE_SEPOLIA_RPC_URL`, `NEXT_PUBLIC_ETH_SEPOLIA_RPC_URL`, `NEXT_PUBLIC_ENABLE_ANVIL=false`). Mesmo se `NEXT_PUBLIC_BASE_SEPOLIA_RPC_URL` não for definida, o app usa fallback automático para `https://sepolia.base.org`.
2. **Exclusivas de Servidor (Modo Sandbox ao Vivo na Vercel):** `SANDBOX_ENABLED`, `DEPLOYER_PRIVATE_KEY`, `DEMO_MNEMONIC` e (opcionais) `BASE_SEPOLIA_RPC_URL` / `ETH_SEPOLIA_RPC_URL` **jamais** podem receber o prefixo `NEXT_PUBLIC_`. `DEPLOYER_PRIVATE_KEY` assina ações `ADMIN`/`COMPLIANCE`/`GOVERNANCE` e `auditTransferAttempt`; `DEMO_MNEMONIC` deriva `W1..W9` (índices HD `1..9`).
3. **Exclusivas de Deploy Foundry:** `DEPLOYER_PRIVATE_KEY`, `BASE_SEPOLIA_RPC_URL`, `ETH_SEPOLIA_RPC_URL` e `ETHERSCAN_API_KEY`. Sob a **Etherscan API v2**, uma única chave multichain `ETHERSCAN_API_KEY` (gerada em `etherscan.io/apidashboard`) autentica a verificação de contratos tanto na **Base Sepolia (`84532`)** quanto na **Ethereum Sepolia (`11155111`)** — não sendo mais necessária uma `BASESCAN_API_KEY` separada nem URLs legadas da API v1.

### Política de Versionamento de Artefatos
- **Ignorados no Git (`.gitignore`):** `.env`, `.env.*` (exceto `.env.example`), `node_modules/`, `contracts/out/`, `contracts/cache/`, `contracts/broadcast/`, `web/.next/`.
- **Versionados propositalmente:** `web/src/abi/*.ts` é versionado após cada `npm run sync:abi` para que o build da Vercel execute `next build` sem depender do Foundry instalado no runner de CI/CD.
- **Evidências de Deploy em Testnet (Fase 6):** `contracts/broadcast/` permanece ignorado por padrão para evitar vazamento de execuções locais do Anvil (`31337`). Os endereços oficiais e metadados públicos são sincronizados automaticamente em `web/src/config/deployments.generated.ts` (importado por `web/src/config/contracts.ts`) via `npm run sync:deployments -- --exclude-local`, e os links de provas no Basescan/Etherscan são registrados em `docs/06-deploy-e-provas-onchain.md`.

---

## 5. Guia de Deploy do Monorepo na Vercel

Como `web` importa o pacote interno `@rwa/shared` via **npm workspaces** (`transpilePackages: ["@rwa/shared"]` em `web/next.config.ts`), siga exatamente uma das configurações abaixo no painel da Vercel (**Project Settings → Build & Development Settings**):

### Configuração Recomendada (Root Directory na Raiz `.`)
Como `package-lock.json` e a declaração de `workspaces` residem na raiz do repositório, esta configuração evita conflitos de resolução do lockfile no `npm ci`:
1. **Framework Preset:** `Next.js`
2. **Root Directory:** *(vazio / raiz `.`)*
3. **Install Command:** `npm ci`
4. **Build Command:** `npm run build` *(executa `npm --workspace web run build`)*
5. **Output Directory:** `web/.next`
6. **Node.js Version:** `22.x`

### Configuração Alternativa (Root Directory = `web`, Monorepo Nativo da Vercel)
Caso prefira apontar o **Root Directory** diretamente para `web`:
1. **Framework Preset:** `Next.js`
2. **Root Directory:** `web`
3. **Include source files outside of the Root Directory in the Build Step:** **Ativado** *(obrigatório para que `../shared`, `../package.json` e `../package-lock.json` estejam acessíveis ao build)*.
4. **Install Command:** **deixar vazio (padrão automático da Vercel)** ou definir explicitamente `cd .. && npm ci` *(não sobrescreva apenas com `npm ci`, pois com `Root Directory = web` o comando rodaria dentro de `web/`, onde não existe `package-lock.json`)*.
5. **Build Command:** `npm run build`
6. **Output Directory:** `.next` *(padrão)*
7. **Node.js Version:** `22.x`

### Variáveis de Ambiente na Vercel (Production & Preview)
```text
# Públicas (seguras para o navegador)
NEXT_PUBLIC_DEFAULT_CHAIN_ID=84532
NEXT_PUBLIC_BASE_SEPOLIA_RPC_URL=https://sepolia.base.org
NEXT_PUBLIC_ETH_SEPOLIA_RPC_URL=https://ethereum-sepolia-rpc.publicnode.com
NEXT_PUBLIC_ENABLE_ANVIL=false

# Exclusivas de Servidor (NUNCA usar prefixo NEXT_PUBLIC_)
# Defina SANDBOX_ENABLED=true + DEPLOYER_PRIVATE_KEY + DEMO_MNEMONIC para habilitar
# o Modo Sandbox ao Vivo (demo instantânea sem MetaMask); caso contrário mantenha false.
SANDBOX_ENABLED=false
DEPLOYER_PRIVATE_KEY=
DEMO_MNEMONIC=
# RPCs dedicados opcionais apenas para o servidor (evitam 429 nas assinaturas Sandbox)
BASE_SEPOLIA_RPC_URL=
ETH_SEPOLIA_RPC_URL=
```

> [!TIP]
> Para simular localmente exatamente o build de produção da Vercel antes de abrir um PR ou fazer deploy, execute na raiz do repositório:
> ```bash
> npm run build
> ```
