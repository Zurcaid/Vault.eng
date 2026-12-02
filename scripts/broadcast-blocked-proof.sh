#!/usr/bin/env bash
# =============================================================================
# broadcast-blocked-proof.sh
#
# Gera 2 provas on-chain REAIS de bloqueio (transações mineradas com status = 0)
# contornando eth_estimateGas via `cast send --gas-limit 150000`:
#   - Prova B1: W6 -> W2 (10 EURt) -> revert SenderLockupActive (status = 0)
#   - Prova B2: W1 -> W3 (10 EURt) -> revert RecipientNotRegistered (status = 0)
#
# Uso:
#   bash scripts/broadcast-blocked-proof.sh [anvil|base_sepolia|sepolia|<rpc_url>]
#
# Segurança e Robustez (AUD6-05 / AUD6-08):
#   - Carrega `.env` da raiz (se existir) sem sobrescrever variáveis já exportadas.
#   - Fallback para o mnemônico público do Anvil ocorre EXCLUSIVAMENTE em chainId 31337.
#   - Valida na pré-simulação o seletor exato de 4 bytes do Custom Error esperado
#     antes de enviar cada transação.
#   - Passa chaves via variável de ambiente `ETH_PRIVATE_KEY` (sem `--private-key` em argv).
#   - Nenhuma chave privada ou mnemônico é impresso no terminal ou gravado em arquivo.
# =============================================================================

set -euo pipefail

export PATH="$HOME/.foundry/bin:$PATH"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

# Carrega .env da raiz apenas para variáveis ainda não definidas no ambiente
if [[ -f "$ROOT_DIR/.env" ]]; then
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ -z "$line" || "$line" =~ ^[[:space:]]*# ]] && continue
    if [[ "$line" =~ ^([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]]; then
      key="${BASH_REMATCH[1]}"
      val="${BASH_REMATCH[2]}"
      val="${val%\"}"
      val="${val#\"}"
      val="${val%\'}"
      val="${val#\'}"
      if [[ -z "${!key+x}" ]]; then
        export "$key=$val"
      fi
    fi
  done < "$ROOT_DIR/.env"
fi

TARGET="${1:-anvil}"
case "$TARGET" in
  anvil)
    RPC_URL="${ANVIL_RPC_URL:-http://127.0.0.1:8545}"
    ;;
  base_sepolia|base-sepolia)
    RPC_URL="${BASE_SEPOLIA_RPC_URL:-https://sepolia.base.org}"
    ;;
  sepolia|eth_sepolia|eth-sepolia)
    RPC_URL="${ETH_SEPOLIA_RPC_URL:-https://ethereum-sepolia-rpc.publicnode.com}"
    ;;
  http://*|https://*)
    RPC_URL="$TARGET"
    ;;
  *)
    echo "[broadcast-blocked-proof] Rede inválida: '$TARGET'. Use anvil, base_sepolia, sepolia ou uma URL RPC." >&2
    exit 1
    ;;
esac

if ! command -v forge >/dev/null 2>&1; then
  echo "[broadcast-blocked-proof] Erro: 'forge' (Foundry) não encontrado no PATH (verifique \$HOME/.foundry/bin ou instale via foundryup)." >&2
  exit 1
fi

if ! command -v cast >/dev/null 2>&1; then
  echo "[broadcast-blocked-proof] Erro: 'cast' (Foundry) não encontrado no PATH (verifique \$HOME/.foundry/bin ou instale via foundryup)." >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "[broadcast-blocked-proof] Erro: 'node' não encontrado no PATH." >&2
  exit 1
fi

CHAIN_ID="$(cast chain-id --rpc-url "$RPC_URL")"
DEPLOY_JSON="$ROOT_DIR/contracts/deployments/${CHAIN_ID}.json"

if [[ ! -f "$DEPLOY_JSON" ]]; then
  echo "[broadcast-blocked-proof] Erro: arquivo de deploy não encontrado em $DEPLOY_JSON." >&2
  echo "Execute DeployProtocol.s.sol e SeedProtocol.s.sol antes deste script." >&2
  exit 1
fi

EURT_ADDRESS="$(node -e '
  const fs = require("node:fs");
  const d = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  if (!d.contracts || !d.contracts.eurt) process.exit(1);
  console.log(d.contracts.eurt);
' "$DEPLOY_JSON")"

ANVIL_DEFAULT_MNEMONIC="test test test test test test test test test test test junk"
if [[ -n "${DEMO_MNEMONIC:-}" ]]; then
  MNEMONIC="$DEMO_MNEMONIC"
elif [[ "$CHAIN_ID" == "31337" ]]; then
  MNEMONIC="$ANVIL_DEFAULT_MNEMONIC"
else
  echo "[broadcast-blocked-proof] Erro: DEMO_MNEMONIC é obrigatório fora do Anvil (chainId=$CHAIN_ID)." >&2
  exit 1
fi

case "$CHAIN_ID" in
  84532)
    EXPLORER_BASE="https://sepolia.basescan.org/tx/"
    NETWORK_LABEL="Base Sepolia (84532)"
    ;;
  11155111)
    EXPLORER_BASE="https://sepolia.etherscan.io/tx/"
    NETWORK_LABEL="Ethereum Sepolia (11155111)"
    ;;
  31337)
    EXPLORER_BASE=""
    NETWORK_LABEL="Anvil Local (31337)"
    ;;
  *)
    EXPLORER_BASE=""
    NETWORK_LABEL="Chain $CHAIN_ID"
    ;;
esac

# Grava o mnemônico em arquivo temporário efêmero (chmod 600) removido em EXIT,
# evitando expor chaves privadas ou frases mnemônicas em `argv` (/proc/<pid>/cmdline) (AUD6-08).
TMP_MNEMONIC_FILE="$(mktemp)"
chmod 600 "$TMP_MNEMONIC_FILE"
trap 'rm -f "$TMP_MNEMONIC_FILE"' EXIT
printf '%s' "$MNEMONIC" > "$TMP_MNEMONIC_FILE"
unset MNEMONIC

# Derivação determinística de endereços públicos (zero exposição de chaves em logs ou argv)
W1_ADDR="$(cast wallet address --mnemonic "$TMP_MNEMONIC_FILE" --mnemonic-index 1)"
W2_ADDR="$(cast wallet address --mnemonic "$TMP_MNEMONIC_FILE" --mnemonic-index 2)"
W3_ADDR="$(cast wallet address --mnemonic "$TMP_MNEMONIC_FILE" --mnemonic-index 3)"
W6_ADDR="$(cast wallet address --mnemonic "$TMP_MNEMONIC_FILE" --mnemonic-index 6)"

AMOUNT="10000000" # 10,000000 EURt (6 casas decimais)
GAS_LIMIT="150000"

echo "========================================================================="
echo " Broadcast de Provas Reais de Bloqueio On-Chain (status = 0)"
echo " Rede: $NETWORK_LABEL | EURt: $EURT_ADDRESS"
echo "========================================================================="

fetch_receipt_with_retry() {
  local tx_hash="$1"
  local attempt=1
  local max_attempts=3
  local out=""

  while (( attempt <= max_attempts )); do
    set +e
    out="$(cast receipt "$tx_hash" --confirmations 1 --rpc-url "$RPC_URL" --json 2>&1)"
    local code=$?
    set -e
    if [[ "$code" -eq 0 && -n "$out" ]]; then
      printf '%s' "$out"
      return 0
    fi
    if (( attempt < max_attempts )); then
      sleep 2
    fi
    (( attempt++ ))
  done

  echo "[broadcast-blocked-proof] Erro: não foi possível obter o recibo de $tx_hash após $max_attempts tentativas:" >&2
  echo "$out" >&2
  return 1
}

broadcast_reverted_tx() {
  local label="$1"
  local expected_error="$2"
  local expected_sig="$3"
  local sender_index="$4"
  local sender_addr="$5"
  local recipient_addr="$6"

  echo ""
  echo "--> $label"
  echo "    De: $sender_addr -> Para: $recipient_addr (10,000000 EURt)"

  # 1. Pré-simulação obrigatória com validação estrita do seletor de 4 bytes do Custom Error (AUD6-05)
  local expected_selector
  expected_selector="$(cast sig "$expected_sig")"

  local sim_out
  set +e
  sim_out="$(cast call "$EURT_ADDRESS" "transfer(address,uint256)" "$recipient_addr" "$AMOUNT" \
    --from "$sender_addr" --rpc-url "$RPC_URL" 2>&1)"
  local sim_code=$?
  set -e

  if [[ "$sim_code" -eq 0 ]]; then
    echo "    [ERRO] A chamada NÃO reverteu na simulação! Abortando para evitar prova falsa." >&2
    return 1
  fi

  local sim_lower="${sim_out,,}"
  local selector_lower="${expected_selector,,}"
  local error_lower="${expected_error,,}"
  if [[ "$sim_lower" != *"$selector_lower"* && "$sim_lower" != *"$error_lower"* ]]; then
    echo "    [ERRO] A pré-simulação reverteu com motivo diferente do esperado!" >&2
    echo "    Esperado: $expected_error ($expected_selector)" >&2
    echo "    Saída RPC: $sim_out" >&2
    return 1
  fi

  echo "    Pré-simulação:   $expected_error ($expected_selector) validado ✓"

  # 2. Envio real com --gas-limit fixo (contorna eth_estimateGas) via arquivo efêmero chmod 600 (AUD6-08)
  local send_out
  set +e
  send_out="$(cast send "$EURT_ADDRESS" "transfer(address,uint256)" "$recipient_addr" "$AMOUNT" \
    --mnemonic "$TMP_MNEMONIC_FILE" \
    --mnemonic-index "$sender_index" \
    --rpc-url "$RPC_URL" \
    --gas-limit "$GAS_LIMIT" \
    --json 2>&1)"
  set -e

  # Extrai transactionHash do JSON (ou do texto de saída do cast)
  local tx_hash
  tx_hash="$(printf '%s' "$send_out" | node -e '
    const input = require("node:fs").readFileSync(0, "utf8");
    try {
      const parsed = JSON.parse(input);
      if (parsed.transactionHash) { console.log(parsed.transactionHash); process.exit(0); }
    } catch {}
    const m = input.match(/0x[0-9a-fA-F]{64}/);
    if (m) { console.log(m[0]); process.exit(0); }
    process.exit(1);
  ' || true)"

  if [[ -z "$tx_hash" ]]; then
    echo "    [ERRO] Não foi possível extrair o txHash da saída do cast send:" >&2
    echo "$send_out" >&2
    return 1
  fi

  # 3. Confirmação independente via recibo on-chain com retry (status deve ser 0x0)
  local receipt_json
  receipt_json="$(fetch_receipt_with_retry "$tx_hash")"
  local parsed_receipt
  parsed_receipt="$(printf '%s' "$receipt_json" | node -e '
    const r = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    const status = String(r.status);
    const blockNumber = Number(String(r.blockNumber));
    const gasUsed = Number(String(r.gasUsed));
    if (!Number.isFinite(blockNumber) || !Number.isFinite(gasUsed)) process.exit(1);
    console.log([status, blockNumber, gasUsed].join("|"));
  ')"

  IFS="|" read -r tx_status tx_block tx_gas <<< "$parsed_receipt"

  if [[ "$tx_status" != "0x0" && "$tx_status" != "0" ]]; then
    echo "    [ERRO] Transação $tx_hash foi minerada com status=$tx_status (esperado 0x0)!" >&2
    return 1
  fi

  echo "    Status On-Chain: REVERTIDO (status = $tx_status) ✓"
  echo "    Erro Validado:   $expected_error ($expected_selector)"
  echo "    Bloco / Gas:     #$tx_block / $tx_gas gas"
  echo "    Tx Hash:         $tx_hash"
  if [[ -n "$EXPLORER_BASE" ]]; then
    echo "    Explorador:      ${EXPLORER_BASE}${tx_hash}"
  fi

  # Retorna metadados via variáveis globais auxiliares
  LAST_TX_HASH="$tx_hash"
  LAST_TX_BLOCK="$tx_block"
  LAST_TX_GAS="$tx_gas"
  LAST_TX_SELECTOR="$expected_selector"
}

LAST_TX_HASH=""
LAST_TX_BLOCK=""
LAST_TX_GAS=""
LAST_TX_SELECTOR=""

broadcast_reverted_tx \
  "Prova B1 — Tentativa Direta de Burla (Carência W6 -> W2)" \
  "SenderLockupActive" \
  "SenderLockupActive(address,uint64,uint64)" \
  6 "$W6_ADDR" "$W2_ADDR"
B1_HASH="$LAST_TX_HASH"
B1_BLOCK="$LAST_TX_BLOCK"
B1_GAS="$LAST_TX_GAS"
B1_SELECTOR="$LAST_TX_SELECTOR"

broadcast_reverted_tx \
  "Prova B2 — Tentativa Direta para Destinatário Não Cadastrado (W1 -> W3)" \
  "RecipientNotRegistered" \
  "RecipientNotRegistered(address)" \
  1 "$W1_ADDR" "$W3_ADDR"
B2_HASH="$LAST_TX_HASH"
B2_BLOCK="$LAST_TX_BLOCK"
B2_GAS="$LAST_TX_GAS"
B2_SELECTOR="$LAST_TX_SELECTOR"

# Salva os hashes públicos B1/B2 em contracts/deployments/<chainId>.blocked-proofs.json
BLOCKED_OUT="$ROOT_DIR/contracts/deployments/${CHAIN_ID}.blocked-proofs.json"
node -e '
  const fs = require("node:fs");
  const outPath = process.argv[1];
  const explorerBase = process.argv[2];
  const payload = {
    chainId: Number(process.argv[3]),
    token: process.argv[4],
    proofB1LockupRevert: {
      from: process.argv[5],
      to: process.argv[6],
      amount: "10000000",
      expectedError: "SenderLockupActive",
      errorSelector: process.argv[7],
      status: 0,
      txHash: process.argv[8],
      blockNumber: Number(process.argv[9]),
      gasUsed: Number(process.argv[10]),
      explorerUrl: explorerBase ? explorerBase + process.argv[8] : null
    },
    proofB2UnregisteredRevert: {
      from: process.argv[11],
      to: process.argv[12],
      amount: "10000000",
      expectedError: "RecipientNotRegistered",
      errorSelector: process.argv[13],
      status: 0,
      txHash: process.argv[14],
      blockNumber: Number(process.argv[15]),
      gasUsed: Number(process.argv[16]),
      explorerUrl: explorerBase ? explorerBase + process.argv[14] : null
    }
  };
  fs.writeFileSync(outPath, JSON.stringify(payload, null, 2) + "\n", "utf8");
' "$BLOCKED_OUT" "$EXPLORER_BASE" "$CHAIN_ID" "$EURT_ADDRESS" \
  "$W6_ADDR" "$W2_ADDR" "$B1_SELECTOR" "$B1_HASH" "$B1_BLOCK" "$B1_GAS" \
  "$W1_ADDR" "$W3_ADDR" "$B2_SELECTOR" "$B2_HASH" "$B2_BLOCK" "$B2_GAS"

echo ""
echo "========================================================================="
echo " Provas B1 e B2 confirmadas on-chain com status = 0!"
echo " Registro público salvo em: contracts/deployments/${CHAIN_ID}.blocked-proofs.json"
echo "========================================================================="
