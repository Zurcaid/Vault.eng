export PATH := $(HOME)/.foundry/bin:$(PATH)

.PHONY: setup build test anvil sync-abi sync-deployments deploy-local deploy-base-sepolia deploy-sepolia dev typecheck clean

setup:
	git submodule update --init --recursive
	npm install
	cd contracts && forge build
	npm run sync:abi

build:
	cd contracts && forge build
	npm run sync:abi
	npm run sync:deployments -- --exclude-local
	npm run build

test:
	cd contracts && forge test -vvv

anvil:
	anvil --chain-id 31337 --host 127.0.0.1 --port 8545

sync-abi:
	npm run sync:abi

sync-deployments:
	npm run sync:deployments

deploy-local:
	cd contracts && forge script script/DeployProtocol.s.sol:DeployProtocol --rpc-url anvil --broadcast
	cd contracts && forge script script/SeedProtocol.s.sol:SeedProtocol --rpc-url anvil --broadcast
	cd contracts && forge script script/GenerateProofs.s.sol:GenerateProofs --rpc-url anvil --broadcast --slow
	bash scripts/broadcast-blocked-proof.sh anvil
	npm run sync:deployments

deploy-base-sepolia:
	@bash -c 'set -euo pipefail; set -a; [ -f .env ] && . ./.env; set +a; \
		for v in DEPLOYER_PRIVATE_KEY DEMO_MNEMONIC ETHERSCAN_API_KEY; do \
			if [ -z "$${!v:-}" ]; then echo "[deploy-base-sepolia] Erro: variável obrigatória $$v não definida no .env" >&2; exit 1; fi; \
		done; \
		(cd contracts && forge script script/DeployProtocol.s.sol:DeployProtocol --rpc-url base_sepolia --broadcast --verify); \
		(cd contracts && forge script script/SeedProtocol.s.sol:SeedProtocol --rpc-url base_sepolia --broadcast); \
		(cd contracts && forge script script/GenerateProofs.s.sol:GenerateProofs --rpc-url base_sepolia --broadcast --slow); \
		bash scripts/broadcast-blocked-proof.sh base_sepolia; \
		npm run sync:deployments -- --exclude-local'

deploy-sepolia:
	@bash -c 'set -euo pipefail; set -a; [ -f .env ] && . ./.env; set +a; \
		for v in DEPLOYER_PRIVATE_KEY DEMO_MNEMONIC ETHERSCAN_API_KEY; do \
			if [ -z "$${!v:-}" ]; then echo "[deploy-sepolia] Erro: variável obrigatória $$v não definida no .env" >&2; exit 1; fi; \
		done; \
		(cd contracts && forge script script/DeployProtocol.s.sol:DeployProtocol --rpc-url sepolia --broadcast --verify); \
		(cd contracts && forge script script/SeedProtocol.s.sol:SeedProtocol --rpc-url sepolia --broadcast); \
		(cd contracts && forge script script/GenerateProofs.s.sol:GenerateProofs --rpc-url sepolia --broadcast --slow); \
		bash scripts/broadcast-blocked-proof.sh sepolia; \
		npm run sync:deployments -- --exclude-local'

dev:
	npm run dev

typecheck:
	npm run typecheck

clean:
	cd contracts && forge clean
	rm -rf web/.next
