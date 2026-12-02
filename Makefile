export PATH := $(HOME)/.foundry/bin:$(PATH)

.PHONY: setup build test anvil sync-abi dev typecheck clean

setup:
	git submodule update --init --recursive
	npm install
	cd contracts && forge build
	npm run sync:abi

build:
	cd contracts && forge build
	npm run sync:abi
	npm run build

test:
	cd contracts && forge test -vvv

anvil:
	anvil --chain-id 31337 --host 127.0.0.1 --port 8545

sync-abi:
	npm run sync:abi

dev:
	npm run dev

typecheck:
	npm run typecheck

clean:
	cd contracts && forge clean
	rm -rf web/.next
