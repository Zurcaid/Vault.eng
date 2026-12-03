export PATH := $(HOME)/.foundry/bin:$(PATH)

.PHONY: setup build test gas-report gas-snapshot anvil sync-abi sync-deployments deploy-local deploy-base-sepolia deploy-sepolia dev typecheck clean

setup:
	git submodule update --init --recursive
	npm install
	cd "contracts" && forge build
	npm run sync:abi

build:
	cd "contracts" && forge build
	npm run sync:abi
	npm run sync:deployments -- --exclude-local
	npm run build

test:
	cd "contracts" && forge test -vvv

gas-report:
	cd "contracts" && forge test --gas-report

gas-snapshot:
	cd "contracts" && forge snapshot

anvil:
	anvil --chain-id 31337 --host 127.0.0.1 --port 8545

sync-abi:
	npm run sync:abi

sync-deployments:
	npm run sync:deployments

deploy-local:
	@bash -c 'set -euo pipefail; export PATH="$$HOME/.foundry/bin:$$PATH"; \
		for bin in forge cast; do \
			if ! command -v "$$bin" >/dev/null 2>&1; then \
				echo "[deploy-local] Erro: binário obrigatório $$bin não encontrado no PATH (verifique $$HOME/.foundry/bin ou instale via foundryup)." >&2; \
				exit 1; \
			fi; \
		done; \
		(cd "contracts" && forge script script/DeployProtocol.s.sol:DeployProtocol --rpc-url anvil --broadcast); \
		(cd "contracts" && forge script script/SeedProtocol.s.sol:SeedProtocol --rpc-url anvil --broadcast); \
		(cd "contracts" && forge script script/GenerateProofs.s.sol:GenerateProofs --rpc-url anvil --broadcast --slow); \
		bash "scripts/broadcast-blocked-proof.sh" anvil; \
		npm run sync:deployments'

deploy-base-sepolia:
	@bash -c 'set -euo pipefail; export PATH="$$HOME/.foundry/bin:$$PATH"; \
		for bin in forge cast curl; do \
			if ! command -v "$$bin" >/dev/null 2>&1; then \
				echo "[deploy-base-sepolia] Erro: binário obrigatório $$bin não encontrado no PATH (verifique $$HOME/.foundry/bin ou instale via foundryup)." >&2; \
				exit 1; \
			fi; \
		done; \
		if [ ! -f "./.env" ]; then \
			echo "[deploy-base-sepolia] Erro: arquivo .env não encontrado na raiz do repositório." >&2; \
			exit 1; \
		fi; \
		set -a; . "./.env"; set +a; \
		for v in DEPLOYER_PRIVATE_KEY DEMO_MNEMONIC ETHERSCAN_API_KEY; do \
			if [ -z "$${!v:-}" ]; then \
				echo "[deploy-base-sepolia] Erro: variável obrigatória $$v não definida no .env" >&2; \
				exit 1; \
			fi; \
		done; \
		if [ "$$ETHERSCAN_API_KEY" = "COLE_SUA_CHAVE_ETHERSCAN_API_V2_AQUI" ] || [[ ! "$$ETHERSCAN_API_KEY" =~ ^[A-Za-z0-9]{34}$$ ]]; then \
			echo "[deploy-base-sepolia] Erro: ETHERSCAN_API_KEY inválida ou ainda com placeholder no .env (esperado 34 caracteres alfanuméricos). Gere sua chave em https://etherscan.io/apidashboard" >&2; \
			exit 1; \
		fi; \
		ETHERSCAN_RESP="$$(printf "url = \"https://api.etherscan.io/v2/api?chainid=%s&module=proxy&action=eth_blockNumber&apikey=%s\"\n" "84532" "$$ETHERSCAN_API_KEY" | curl -fsS --max-time 15 --config - 2>/dev/null || true)"; \
		if [[ ! "$$ETHERSCAN_RESP" =~ \"result\"[[:space:]]*:[[:space:]]*\"0x ]] || [[ "$$ETHERSCAN_RESP" == *"Invalid API Key"* ]] || [[ "$$ETHERSCAN_RESP" == *"NOTOK"* ]]; then \
			echo "[deploy-base-sepolia] Erro: validação ao vivo da ETHERSCAN_API_KEY na Etherscan API v2 falhou (chainid=84532). Verifique ou gere sua chave em https://etherscan.io/apidashboard" >&2; \
			exit 1; \
		fi; \
		RPC_URL="$${BASE_SEPOLIA_RPC_URL:-https://sepolia.base.org}"; \
		DEPLOYER_ADDR="$$(ETH_PRIVATE_KEY="$$DEPLOYER_PRIVATE_KEY" cast wallet address 2>/dev/null || ETH_PRIVATE_KEY="$$DEPLOYER_PRIVATE_KEY" node --input-type=module -e "import { privateKeyToAccount } from \"viem/accounts\"; const raw = (process.env.ETH_PRIVATE_KEY || \"\").trim(); const pk = /^0[xX]/.test(raw) ? \"0x\" + raw.slice(2) : \"0x\" + raw; console.log(privateKeyToAccount(pk).address);")"; \
		if [[ ! "$$DEPLOYER_ADDR" =~ ^0x[0-9a-fA-F]{40}$$ ]]; then \
			echo "[deploy-base-sepolia] Erro: não foi possível derivar o endereço público do DEPLOYER a partir de DEPLOYER_PRIVATE_KEY." >&2; \
			exit 1; \
		fi; \
		DEPLOYER_WEI="$$(cast balance "$$DEPLOYER_ADDR" --rpc-url "$$RPC_URL")"; \
		if [[ ! "$$DEPLOYER_WEI" =~ ^[0-9]+$$ || "$$DEPLOYER_WEI" =~ ^0+$$ ]]; then \
			echo "[deploy-base-sepolia] Erro: saldo 0 ETH na carteira DEPLOYER ($$DEPLOYER_ADDR) na Base Sepolia (84532). Envie ETH de testnet (~0.05 ETH) via faucet antes do deploy." >&2; \
			exit 1; \
		fi; \
		DEPLOYER_ETH="$$(cast balance "$$DEPLOYER_ADDR" --ether --rpc-url "$$RPC_URL")"; \
		echo "[deploy-base-sepolia] Preflight OK | DEPLOYER=$$DEPLOYER_ADDR | Saldo=$$DEPLOYER_ETH ETH | Etherscan API v2=OK"; \
		(cd "contracts" && forge script script/DeployProtocol.s.sol:DeployProtocol --rpc-url base_sepolia --broadcast --slow --verify); \
		(cd "contracts" && forge script script/SeedProtocol.s.sol:SeedProtocol --rpc-url base_sepolia --broadcast --slow); \
		(cd "contracts" && forge script script/GenerateProofs.s.sol:GenerateProofs --rpc-url base_sepolia --broadcast --slow); \
		bash "scripts/broadcast-blocked-proof.sh" base_sepolia; \
		npm run sync:deployments -- --exclude-local'

deploy-sepolia:
	@bash -c 'set -euo pipefail; export PATH="$$HOME/.foundry/bin:$$PATH"; \
		for bin in forge cast curl; do \
			if ! command -v "$$bin" >/dev/null 2>&1; then \
				echo "[deploy-sepolia] Erro: binário obrigatório $$bin não encontrado no PATH (verifique $$HOME/.foundry/bin ou instale via foundryup)." >&2; \
				exit 1; \
			fi; \
		done; \
		if [ ! -f "./.env" ]; then \
			echo "[deploy-sepolia] Erro: arquivo .env não encontrado na raiz do repositório." >&2; \
			exit 1; \
		fi; \
		set -a; . "./.env"; set +a; \
		for v in DEPLOYER_PRIVATE_KEY DEMO_MNEMONIC ETHERSCAN_API_KEY; do \
			if [ -z "$${!v:-}" ]; then \
				echo "[deploy-sepolia] Erro: variável obrigatória $$v não definida no .env" >&2; \
				exit 1; \
			fi; \
		done; \
		if [ "$$ETHERSCAN_API_KEY" = "COLE_SUA_CHAVE_ETHERSCAN_API_V2_AQUI" ] || [[ ! "$$ETHERSCAN_API_KEY" =~ ^[A-Za-z0-9]{34}$$ ]]; then \
			echo "[deploy-sepolia] Erro: ETHERSCAN_API_KEY inválida ou ainda com placeholder no .env (esperado 34 caracteres alfanuméricos). Gere sua chave em https://etherscan.io/apidashboard" >&2; \
			exit 1; \
		fi; \
		ETHERSCAN_RESP="$$(printf "url = \"https://api.etherscan.io/v2/api?chainid=%s&module=proxy&action=eth_blockNumber&apikey=%s\"\n" "11155111" "$$ETHERSCAN_API_KEY" | curl -fsS --max-time 15 --config - 2>/dev/null || true)"; \
		if [[ ! "$$ETHERSCAN_RESP" =~ \"result\"[[:space:]]*:[[:space:]]*\"0x ]] || [[ "$$ETHERSCAN_RESP" == *"Invalid API Key"* ]] || [[ "$$ETHERSCAN_RESP" == *"NOTOK"* ]]; then \
			echo "[deploy-sepolia] Erro: validação ao vivo da ETHERSCAN_API_KEY na Etherscan API v2 falhou (chainid=11155111). Verifique ou gere sua chave em https://etherscan.io/apidashboard" >&2; \
			exit 1; \
		fi; \
		RPC_URL="$${ETH_SEPOLIA_RPC_URL:-https://ethereum-sepolia-rpc.publicnode.com}"; \
		DEPLOYER_ADDR="$$(ETH_PRIVATE_KEY="$$DEPLOYER_PRIVATE_KEY" cast wallet address 2>/dev/null || ETH_PRIVATE_KEY="$$DEPLOYER_PRIVATE_KEY" node --input-type=module -e "import { privateKeyToAccount } from \"viem/accounts\"; const raw = (process.env.ETH_PRIVATE_KEY || \"\").trim(); const pk = /^0[xX]/.test(raw) ? \"0x\" + raw.slice(2) : \"0x\" + raw; console.log(privateKeyToAccount(pk).address);")"; \
		if [[ ! "$$DEPLOYER_ADDR" =~ ^0x[0-9a-fA-F]{40}$$ ]]; then \
			echo "[deploy-sepolia] Erro: não foi possível derivar o endereço público do DEPLOYER a partir de DEPLOYER_PRIVATE_KEY." >&2; \
			exit 1; \
		fi; \
		DEPLOYER_WEI="$$(cast balance "$$DEPLOYER_ADDR" --rpc-url "$$RPC_URL")"; \
		if [[ ! "$$DEPLOYER_WEI" =~ ^[0-9]+$$ || "$$DEPLOYER_WEI" =~ ^0+$$ ]]; then \
			echo "[deploy-sepolia] Erro: saldo 0 ETH na carteira DEPLOYER ($$DEPLOYER_ADDR) na Ethereum Sepolia (11155111). Envie ETH de testnet via faucet antes do deploy." >&2; \
			exit 1; \
		fi; \
		DEPLOYER_ETH="$$(cast balance "$$DEPLOYER_ADDR" --ether --rpc-url "$$RPC_URL")"; \
		echo "[deploy-sepolia] Preflight OK | DEPLOYER=$$DEPLOYER_ADDR | Saldo=$$DEPLOYER_ETH ETH | Etherscan API v2=OK"; \
		(cd "contracts" && forge script script/DeployProtocol.s.sol:DeployProtocol --rpc-url sepolia --broadcast --slow --verify); \
		(cd "contracts" && forge script script/SeedProtocol.s.sol:SeedProtocol --rpc-url sepolia --broadcast --slow); \
		(cd "contracts" && forge script script/GenerateProofs.s.sol:GenerateProofs --rpc-url sepolia --broadcast --slow); \
		bash "scripts/broadcast-blocked-proof.sh" sepolia; \
		npm run sync:deployments -- --exclude-local'

dev:
	npm run dev

typecheck:
	npm run typecheck

clean:
	cd "contracts" && forge clean
	rm -rf "web/.next"
