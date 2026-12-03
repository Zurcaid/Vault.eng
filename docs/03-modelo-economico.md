# 03 — Modelo Econômico, Penalidade Proporcional, Proteção ao Vendedor e Mercado Secundário

Este documento especifica a mecânica financeira do mercado secundário fechado (`EURt` negociado contra `USDt`, ambos com **6 casas decimais**), a fórmula de penalidade linear decrescente de resgate antecipado, o **Corredor Ganha-Ganha**, o **Alerta de Proteção ao Vendedor** e a máquina de estados de liquidação atômica (*Delivery versus Payment* — DvP).

---

## 1. Parâmetros Econômicos de Referência

| Parâmetro | Símbolo | Valor Padrão | Representação On-Chain |
|---|---|---:|---|
| Casas decimais (`EURt`, `USDt`, `GBPt`) | $D$ | `6` | `10^6 = 1_000_000` |
| Carência rígida (bloqueio total on-chain) | $T_{\text{lock}}$ | `30 dias` | `2_592_000` s (`lockupUntil = issuedAt + 30 days`) |
| Prazo total até o vencimento | $T_{\text{mat}}$ | `180 dias` | `15_552_000` s (`maturityAt = issuedAt + 180 days`) |
| Janela de saída antecipada (Dia 31 ao Dia 180) | $W$ | `150 dias` | `12_960_000` s (`T_mat - T_lock`) |
| Penalidade máxima de resgate direto (no Dia 30) | $P_{\max}^{\text{pen}}$ | `5,00%` | `500 bps` |
| Penalidade no vencimento (Dia 180+) | $P_{\min}^{\text{pen}}$ | `0,00%` | `0 bps` |
| Spread da estrutura no secundário (total) | $f_{\text{sec}}$ | `1,00%` | `100 bps` (`50 bps` vendedor + `50 bps` comprador) |
| Taxa do vendedor no secundário | $f_s$ | `0,50%` | `50 bps` |
| Taxa do comprador no secundário | $f_b$ | `0,50%` | `50 bps` |
| Taxa de emissão no mercado primário | $f_{\text{prim}}$ | `0,50%` | `50 bps` |
| Cotação de tela de referência (exemplo) | $S$ | `1,100000 USDt/EURt` | `1_100_000` (`1e6`) |

---

## 2. Linha do Tempo: Carência Rígida vs. Janela de Saída Antecipada

1. **Dias `0` a `29` (`block.timestamp < lockupUntil`, i.e., `t < 30 dias`):**
   - **Bloqueio total on-chain** pela Regra 3 (`SENDER_LOCKUP_ACTIVE`, código `11`).
   - O detentor não pode transferir no secundário nem resgatar diretamente com a estrutura.
2. **Do Dia `30` (início do 31º dia, `t = lockupUntil`, `150` dias restantes) ao Dia `180` (`t = maturityAt`, `0` dias restantes):**
   - A transferência entre carteiras elegíveis no mercado secundário é **liberada on-chain**.
   - Caso o detentor prefira **resgate direto com a estrutura**, incide uma penalidade de saída antecipada que decai linearmente conforme o prazo restante diminui.
3. **A partir do Dia `180` (`block.timestamp >= maturityAt`):**
   - Ativo no vencimento: resgate direto com a estrutura ocorre com **penalidade `0,00%`**.

---

## 3. Fórmula da Penalidade Proporcional ao Tempo Restante

A penalidade de resgate direto varia linearmente entre $5{,}00\%$ no Dia 30 (`150` dias restantes) e $0{,}00\%$ no Dia 180 (`0` dias restantes):

$$\text{Penalidade}(t) = P_{\max}^{\text{pen}} \times \frac{\text{diasRestantes}(t)}{\text{janelaTotal}} = 5{,}0\% \times \frac{180 - d}{150}, \quad d \in [30, 180]$$

### Implementação Determinística em Aritmética Inteira (Solidity)
Para máxima precisão sem ponto flutuante, o cálculo opera em segundos e *basis points* (`uint16`):

```solidity
// remainingSeconds = (maturityAt > timestamp) ? (maturityAt - timestamp) : 0
// cappedRemaining  = (remainingSeconds > EARLY_EXIT_WINDOW) ? EARLY_EXIT_WINDOW : remainingSeconds
// penaltyBps       = uint16((MAX_PENALTY_BPS * cappedRemaining) / EARLY_EXIT_WINDOW)
```

Onde `MAX_PENALTY_BPS = 500` e `EARLY_EXIT_WINDOW = 150 days = 12_960_000`.

### Valor Líquido no Resgate Direto ($R_{\text{liq}}$)
Para uma quantidade $Q$ de `EURt` e cotação de tela $S$ (em `USDt/EURt`):

$$V_{\text{ref}} = \left\lfloor \frac{Q \times S}{10^6} \right\rfloor, \qquad \text{Penalidade}_{\text{USDt}}(t) = \left\lfloor \frac{V_{\text{ref}} \times \text{penaltyBps}(t)}{10\,000} \right\rfloor, \qquad R_{\text{liq}}(t) = V_{\text{ref}} - \text{Penalidade}_{\text{USDt}}(t)$$

---

## 4. Corredor de Preço Ganha-Ganha ($P_{\min}(t)$ e $P_{\max}$)

Seja $P$ o **preço bruto** de uma proposta no mercado secundário (em `USDt` com 6 casas decimais) para o lote $Q$:

- **Fluxo do Vendedor no Secundário:**
  $$\text{sellerFee} = \left\lfloor \frac{P \times 50}{10\,000} \right\rfloor, \qquad P_{\text{vendedor\_liq}} = P - \text{sellerFee} \approx 0{,}995 \cdot P$$
- **Fluxo do Comprador no Secundário:**
  $$\text{buyerFee} = \left\lfloor \frac{P \times 50}{10\,000} \right\rfloor, \qquad P_{\text{comprador\_total}} = P + \text{buyerFee} \approx 1{,}005 \cdot P$$
- **Receita Total da Estrutura no Secundário:**
  $$\text{platformFee} = \text{sellerFee} + \text{buyerFee} \approx 0{,}010 \cdot P \quad (1{,}00\%)$$
- **Custo Total no Mercado Primário (Emissão Direta):**
  $$C_{\text{primario}} = V_{\text{ref}} + \left\lfloor \frac{V_{\text{ref}} \times 50}{10\,000} \right\rfloor = 1{,}005 \cdot V_{\text{ref}}$$

### Derivação do Piso do Vendedor ($P_{\min}(t)$)
O vendedor só tem vantagem econômica no secundário quando o líquido recebido após o spread de `0,50%` é **pelo menos igual** (ou estritamente maior) ao líquido do resgate antecipado direto $R_{\text{liq}}(t)$:

$$0{,}995 \cdot P \ge R_{\text{liq}}(t) \implies P_{\min}(t) = \left\lceil \frac{R_{\text{liq}}(t) \times 10\,000}{9\,950} \right\rceil$$

> [!NOTE]
> Em aritmética inteira com arredondamento para cima (`ceil`), usar `P_min = (R_liq * 10_000 + 9_949) / 9_950` é conservador e protege o vendedor contra perda de até `0,000001 USDt` por truncamento.

### Derivação do Teto do Comprador ($P_{\max}$ — Fórmula Geral)
O comprador só tem vantagem econômica no secundário quando seu desembolso total (preço bruto + `buyerFeeBps`) não supera o custo de emissão no mercado primário ($C_{\text{primario}} = V_{\text{ref}} + \lfloor V_{\text{ref}} \times \text{primaryFeeBps} / 10\,000 \rfloor$):

$$P \times \left(1 + \frac{\text{buyerFeeBps}}{10\,000}\right) \le C_{\text{primario}} \implies P_{\max} = \left\lfloor \frac{C_{\text{primario}} \times 10\,000}{10\,000 + \text{buyerFeeBps}} \right\rfloor$$

> [!NOTE]
> **Generalidade sob Alteração de Governança (`setFeeConfig`):**
> Esta fórmula permanece exata mesmo que `GOVERNANCE_ROLE` altere `primaryFeeBps` e `buyerFeeBps` de forma independente. Com os parâmetros padrão (`primaryFeeBps = 50` e `buyerFeeBps = 50`, onde $C_{\text{primario}} = 33\,165\,000$):
> $$P_{\max} = \left\lfloor \frac{33\,165\,000 \times 10\,000}{10\,050} \right\rfloor = 33\,000\,000 = 33{,}000000\text{ USDt} = V_{\text{ref}}$$
> preservando exatamente todos os valores da tabela de evolução e do exemplo numérico aberto abaixo.

### Ponto de Convergência (Dia 165)
Como o spread do vendedor no secundário é $0{,}50\%$, o **Corredor Ganha-Ganha ($P_{\min}(t) < P_{\max}$)** existe sempre que $\text{Penalidade}(t) > 0{,}50\%$:

$$5{,}0\% \times \frac{180 - d}{150} > 0{,}50\% \iff 180 - d > 15 \iff d < 165$$

- **Dias `30` a `164`:** Corredor aberto ($P_{\min}(t) < V_{\text{ref}}$) — existe faixa real onde **vendedor, comprador e estrutura ganham simultaneamente**.
- **Dia `165` (`15` dias restantes):** Ponto exato de indiferença ($\text{Penalidade} = 0{,}50\%$, $P_{\min} = P_{\max} = V_{\text{ref}}$).
- **Dias `166` a `180`:** A penalidade cai abaixo de `0,50%` ($P_{\min}(t) > V_{\text{ref}}$). O resgate direto com a estrutura passa a ser **estritamente mais barato** para o vendedor do que pagar `0,50%` de spread no secundário — e o Alerta de Proteção ao Vendedor informa isso explicitamente.

---

## 5. Evolução da Penalidade e do Corredor ao Longo do Tempo (`30,000000 EURt` @ `1,100000 USDt/EURt`)

Referência comum para todas as linhas: $Q = 30{,}000000\text{ EURt}$ (`30_000_000`), $S = 1{,}100000\text{ USDt/EURt}$ (`1_100_000`), $V_{\text{ref}} = 33{,}000000\text{ USDt}$ (`33_000_000`), $C_{\text{primario}} = 33{,}165000\text{ USDt}$ (`33_165_000`).

| Momento | Dias Restantes | Penalidade (`%` / `bps`) | Penalidade (`USDt`) | Líquido Resgate Direto ($R_{\text{liq}}$) | Piso do Vendedor ($P_{\min}$) | Teto do Comprador ($P_{\max}$) | Largura do Corredor ($P_{\max} - P_{\min}$) | Situação do Corredor |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| **Dia 30** *(início da janela)* | `150 d` | `5,00%` (`500 bps`) | `1,650000` | `31,350000` | `31,507538` | `33,000000` | `+1,492462` | **Aberto (máxima atratividade)** |
| **Dia 105** *(meio da janela)* | `75 d` | `2,50%` (`250 bps`) | `0,825000` | `32,175000` | `32,336684` | `33,000000` | `+0,663316` | **Aberto (atratividade moderada)** |
| **Dia 150** *(30d p/ vencer)* | `30 d` | `1,00%` (`100 bps`) | `0,330000` | `32,670000` | `32,834171` | `33,000000` | `+0,165829` | **Aberto (faixa estreita)** |
| **Dia 165** *(ponto de equilíbrio)* | `15 d` | `0,50%` (`50 bps`) | `0,165000` | `32,835000` | `33,000000` | `33,000000` | `0,000000` | **Convergência (empate)** |
| **Dia 180** *(vencimento)* | `0 d` | `0,00%` (`0 bps`) | `0,000000` | `33,000000` | `33,165830` | `33,000000` | `-0,165830` | **Fechado (resgate direto vence)** |

---

## 6. Regra de UX e Função Auxiliar: Alerta de Proteção ao Vendedor

Para impedir que vendedores aceitem por engano propostas destruidoras de valor — e para garantir transparência total ao comprador — cada proposta $P$ é classificada em uma das 3 faixas via `PriceBand`:

| Faixa (`PriceBand`) | Condição Matemática | Indicador Visual na UI | Mensagem Exibida ao Usuário |
|---|---|---|---|
| `ABAIXO_DO_PISO` (`0`) | $P < P_{\min}(t)$ *(ou `sellerNet < R_liq`)* | **Alerta Vermelho** (exige confirmação explícita se o vendedor insistir) | **"Atenção — Proposta abaixo do piso de proteção: você receberia `{sellerNet} USDt` líquidos, ou seja, `{diff} USDt` a menos do que no resgate direto com a estrutura hoje (`{R_liq} USDt`, penalidade de `{penalty}%`)."** |
| `CORREDOR_GANHA_GANHA` (`1`) | $P_{\min}(t) \le P \le P_{\max}$ | **Selo Verde** | **"Corredor Ganha-Ganha: o vendedor ganha `+{sellerGain} USDt` acima do resgate direto e o comprador economiza `+{buyerGain} USDt` frente ao mercado primário."** |
| `ACIMA_DO_TETO` (`2`) | $P > P_{\max}$ *(e $P \ge P_{\min}(t)$)* | **Aviso Âmbar (Comprador)** | **"Aviso ao comprador — Acima do teto primário: você pagaria `{buyerTotal} USDt` no total, ou seja, `{diff} USDt` a mais do que emitir direto no mercado primário (`{C_primario} USDt`)."** |

> [!IMPORTANT]
> **Precedência no Caso de Corredor Invertido (Dias `166..180`, onde $P_{\min}(t) > P_{\max}$):**
> Se $P < P_{\min}(t)$, a classificação prioriza **`ABAIXO_DO_PISO`** para proteger o vendedor (avisando que o resgate direto já supera o mercado secundário). Se $P \ge P_{\min}(t) > P_{\max}$, a classificação retorna **`ACIMA_DO_TETO`** para alertar o comprador de que o mercado primário está mais barato.

### Assinatura da Função Auxiliar (`ISecondaryMarket` e `shared/errorCatalog.ts`)
- **On-chain (`view` em `ISecondaryMarket`):**
  ```solidity
  evaluateProposalEconomics(
      uint256 baseAmount,
      uint256 referencePricePerUnit,
      uint256 proposedGrossTotal,
      uint64 remainingSecondsToMaturity
  ) external view returns (ProposalEconomics memory);
  ```
- **Off-chain (espelho determinístico em `shared/errorCatalog.ts`):** `evaluateProposalEconomics(params)` usando `BigInt` para cálculo instantâneo na digitação da proposta sem latência de RPC, validado contra o contrato nos testes Foundry.

---

## 7. Exemplo Numérico Completo (Conta Aberta — 6 Casas Decimais)

### Premissas do Caso
- **Operação:** Venda de `30,000000 EURt` (`30_000_000`) por `USDt` no **Dia 30** (`150` dias restantes até o vencimento).
- **Cotação de tela:** `1,100000 USDt/EURt` (`1_100_000`).
- **Valor de referência de tela ($V_{\text{ref}}$):**
  $$V_{\text{ref}} = \frac{30\,000\,000 \times 1\,100\,000}{1\,000\,000} = 33\,000\,000 = 33{,}000000\text{ USDt}$$

### Alternativa A — Resgate Direto com a Estrutura (Dia 30)
- Penalidade proporcional: `500 bps` (`5,00%`)
- Valor da penalidade: `(33_000_000 * 500) / 10_000 = 1_650_000` (`1,650000 USDt`)
- **Líquido recebido pelo vendedor ($R_{\text{liq}}$):** `33_000_000 - 1_650_000 = 31_350_000` (**`31,350000 USDt`**)

### Alternativa B — Emissão no Mercado Primário
- Taxa de emissão: `50 bps` (`0,50%`)
- Valor da taxa primária: `(33_000_000 * 50) / 10_000 = 165_000` (`0,165000 USDt`)
- **Desembolso total do comprador ($C_{\text{primario}}$):** `33_000_000 + 165_000 = 33_165_000` (**`33,165000 USDt`**)

### Alternativa C — Negociação no Mercado Secundário dentro do Corredor Ganha-Ganha
- **Faixa do Corredor no Dia 30:** `31,507538 USDt` (`P_min`) $\le P \le$ `33,000000 USDt` (`P_max`).
- **Proposta acordada ($P$):** `32,340000 USDt` (`32_340_000`, equivalente a `1,078000 USDt/EURt` — desconto de `2,00%` sobre a cotação de tela).

| Componente | Cálculo Inteiro (`1e6`) | Valor em `USDt` | Comparação / Benefício |
|---|---:|---:|---|
| Preço bruto acordado ($P$) | `32_340_000` | `32,340000` | Desconto de `2,00%` sobre `33,000000` |
| Taxa do vendedor (`50 bps`) | `(32_340_000 * 50) / 10_000 = 161_700` | `0,161700` | Retida no contrato para `feeCollector` |
| Taxa do comprador (`50 bps`) | `(32_340_000 * 50) / 10_000 = 161_700` | `0,161700` | Paga além de $P$ pelo comprador |
| **Receita total da plataforma (`100 bps`)** | `161_700 + 161_700 = 323_400` | **`0,323400`** | **`+96,0%` maior** que a taxa primária (`0,165000`) |
| **Líquido recebido pelo vendedor** | `32_340_000 - 161_700 = 32_178_300` | **`32,178300`** | **Ganho de `+0,828300 USDt` (`+2,64%`)** vs. resgate direto (`31,350000`) |
| **Desembolso total do comprador** | `32_340_000 + 161_700 = 32_501_700` | **`32,501700`** | **Economia de `+0,663300 USDt` (`-2,00%`)** vs. primário (`33,165000`) |

### Verificação da Conservação de Valores (Invariante Contábil)
- **Fluxo de `USDt`:**
  - Sai do Comprador: `-32_501_700` (`-32,501700 USDt`)
  - Entra no Vendedor: `+32_178_300` (`+32,178300 USDt`)
  - Entra no `feeCollector`: `+323_400` (`+0,323400 USDt`)
  - **Soma líquida:** `-32_501_700 + 32_178_300 + 323_400 = 0` ✓ *(conservação exata na 6ª casa decimal)*
- **Fluxo de `EURt`:**
  - Sai do Vendedor (via *escrow*): `-30_000_000` (`-30,000000 EURt`)
  - Entra no Comprador: `+30_000_000` (`+30,000000 EURt`)
  - **Soma líquida:** `-30_000_000 + 30_000_000 = 0` ✓

### Contraste com as Outras Duas Faixas do Alerta (no mesmo Dia 30)
1. **Faixa `ABAIXO_DO_PISO` (`P = 31,400000 USDt`):**
   - `sellerFee = 0,157000 USDt`, `sellerNet = 31,243000 USDt` → **Perda de `-0,107000 USDt`** em relação ao resgate direto (`31,350000 USDt`) → **Alerta Vermelho acionado!**
2. **Faixa `ACIMA_DO_TETO` (`P = 33,300000 USDt`):**
   - `buyerFee = 0,166500 USDt`, `buyerTotal = 33,466500 USDt` → **Sobrecusto de `+0,301500 USDt`** frente à emissão primária (`33,165000 USDt`) → **Aviso Âmbar ao comprador acionado!**

---

## 8. Por que o Secundário Atrai Usuários Sem Esvaziar o Mercado Primário?

1. **Oferta Naturalmente Limitada no Secundário:** O secundário não cria novos `EURt` — ele apenas redistribui posições existentes de investidores que precisam de liquidez antecipada entre os dias `30` e `164`. Assim que esse estoque com desconto é absorvido, toda demanda líquida adicional migra obrigatoriamente para o mercado primário.
2. **Efeito Liquidez Aumenta a Conversão no Primário:** Investidores hesitam em travar capital por 180 dias com penalidade de 5%. Saber que há um secundário regulado a partir do dia 30 — onde o desconto típico é muito menor que a penalidade — reduz o custo percebido de entrada e **aumenta a captação no primário**.
3. **Alinhamento de Receita para a Estrutura:** Em vez de canibalizar a plataforma, cada negociação no secundário gera **`1,00%`** de receita (`0,50% + 0,50%`, quase o dobro dos `0,50%` do primário) **sem reduzir o lastro sob gestão (AUM)** — pois o token muda de titularidade em vez de ser resgatado/queimado.
4. **Autocorreção Próximo ao Vencimento:** A partir do Dia 165, o decaimento linear fecha naturalmente o corredor ($P_{\min} \ge P_{\max}$), devolvendo o fluxo ao primário/resgate direto sem distorções arbitrárias.
5. **Coerência Econômica da Rede Alvo (Base Sepolia L2 como Principal):** Como uma operação típica de varejo (`30,00 EURt`) gera `0,323400 USDt` de receita total de spread (`1,00%`), a viabilidade econômica do modelo exige taxas de gás em frações de centavo e latência de ~2s — motivo pelo qual **Base Sepolia (L2)** é a rede principal de deploy e validação, enquanto **Ethereum Sepolia (L1)** permanece configurada como alvo secundário compatível com EVM (análise quantitativa em [`docs/08-analise-de-gas.md`](./08-analise-de-gas.md)).

### 8.1 Deságio de Câmbio Futuro (*Forward Discount*) e Simulação Executável Multi-Coorte (180 Dias)

Além da penalidade de resgate antecipado ($P^{\text{pen}}(t)$) e dos spreads ($f_s, f_b, f_{\text{prim}}$), a precificação justa de um ativo cambial com vencimento em $T$ dias incorpora o **deságio de câmbio futuro** derivado da Paridade Coberta de Juros (*Covered Interest Rate Parity* — CIP):

$$F_t = S \times \frac{1 + r_{\text{quote}} \cdot \frac{T - t}{360}}{1 + r_{\text{base}} \cdot \frac{T - t}{360}}, \qquad PV_{\text{fwd}}(t) = \frac{F_t}{1 + r_{\text{quote}} \cdot \frac{T - t}{360}} = \frac{S}{1 + r_{\text{base}} \cdot \frac{T - t}{360}}$$

$$\text{Deságio}_{PV}(t) = \frac{S - PV_{\text{fwd}}(t)}{S}$$

Para comprovar quantitativamente a tese de não-canibalização sob múltiplos regimes de liquidez, spread, penalidade e diferencial de juros ($r_{\text{USD}} = 4{,}50\%$ a.a., $r_{\text{EUR}} = 2{,}50\%$ a.a.), o repositório disponibiliza a simulação determinística executável [`scripts/simulate-economics.mjs`](../scripts/simulate-economics.mjs) (PRNG `mulberry32`, seed `20261203`):

```bash
npm run simulate:economics
```

#### Curva de Referência: Deságio de Câmbio Futuro vs. Penalidade (`30 EURt @ S = 1,10 USDt`)

| Marco | Dias Restantes | Penalidade | Forward $F_t$ | PV Câmbio Futuro | Deságio PV | Piso $P_{\min}$ (30 EURt) | Teto $P_{\max}$ |
|---|---:|---:|---:|---:|---:|---:|---:|
| **Dia 30** | `150` | `5,00%` | `1,109072` | `1,088660` | `1,03%` | \$31,51 | \$33,00 |
| **Dia 60** | `120` | `4,00%` | `1,107273` | `1,090909` | `0,83%` | \$31,84 | \$33,00 |
| **Dia 105** | `75` | `2,50%` | `1,104560` | `1,094301` | `0,52%` | \$32,34 | \$33,00 |
| **Dia 150** | `30` | `1,00%` | `1,101830` | `1,097713` | `0,21%` | \$32,83 | \$33,00 |
| **Dia 165** | `15` | `0,50%` | `1,100916` | `1,098855` | `0,10%` | \$33,00 | \$33,00 |
| **Dia 180** | `0` | `0,00%` | `1,100000` | `1,100000` | `0,00%` | \$33,17 | \$33,00 |

#### Resultados Comparativos da Simulação de 180 Dias (Análise de Sensibilidade)

| Cenário | Vol. Primário | Vol. Secundário | Sec / Demanda | AUM Final Retido | Receita Fees (Prim+Sec) | Ganho Vendedor | Econ. Comprador | Deságio Médio Sec. |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **C0 — Controle SEM Secundário** | \$1.785.844,86 | \$0,00 | `0,00%` | \$1.683.300,45 | \$8.929,22 | \$0,00 | \$0,00 | `0,00%` |
| **C1 — Base Protocolo (`50/50/50 bps`, Pen 5%, Δr 2,0%)** | **\$2.049.471,97** | **\$118.639,18** | **`5,44%`** | **\$1.926.163,01** | **\$11.433,75** | **+\$1.892,77** | **+\$1.401,53** | **`1,18%`** |
| **C2 — Stress de Resgate 3x** | \$1.879.730,95 | \$284.177,77 | `13,07%` | \$1.591.686,69 | \$12.240,43 | +\$4.469,08 | +\$3.311,55 | `1,16%` |
| **C3 — Spread Reduzido (`25/25 bps`)** | \$2.049.707,85 | \$118.698,56 | `5,45%` | \$1.926.395,01 | \$10.842,03 | +\$2.192,72 | +\$1.696,52 | `1,17%` |
| **C4 — Spread Elevado (`150/150 bps`)** | \$2.078.669,44 | \$88.560,51 | `4,06%` | \$1.955.376,17 | \$13.050,16 | +\$843,55 | +\$400,01 | `1,44%` |
| **C5 — Penalidade Baixa (`2,00%`)** | \$2.064.571,28 | \$103.539,87 | `4,75%` | \$1.941.279,26 | \$11.358,26 | +\$403,16 | +\$577,76 | `0,56%` |
| **C6 — Penalidade Alta (`8,00%`) + Δr Extremo (`4,0%`)** | \$2.050.057,79 | \$118.053,36 | `5,42%` | \$1.926.733,87 | \$11.430,82 | +\$3.506,97 | +\$2.131,64 | `1,80%` |

**Conclusão Quantitativa (C1 Base vs. C0 Controle):** Mesmo sob absorção integral das ofertas secundárias (`5,44%` da demanda total), o protocolo com mercado secundário registra **`+14,76%` de volume primário líquido**, **`+14,43%` de AUM retido no Dia 180** e **`+28,05%` de receita total de spreads**, gerando simultaneamente **+\$1.892,77** de ganho aos vendedores e **+\$1.401,53** de economia aos compradores. Mesmo no cenário de **Stress 3x (`C2`)**, o volume primário continua **acima** do controle sem secundário (\$1,88M vs. \$1,79M) e a receita de taxas sobe para \$12.240,43.

---

## 9. Máquina de Estados do Mercado Secundário e Liquidação Atômica (DvP)

### Estados da Oferta (`OfferStatus`)
- **`OPEN` (`0`):** Oferta criada pelo vendedor; quantidade `baseAmount` de `EURt` bloqueada em *escrow* no `SecondaryMarket`. Aceita propostas (`Bid`) enquanto `block.timestamp < offer.expiresAt`.
- **`SETTLED` (`1`):** Uma proposta foi aceita pelo vendedor e liquidada atomicamente (DvP). **Estado terminal** — impede liquidação dupla.
- **`CANCELLED` (`2`):** Cancelada explicitamente pelo vendedor antes de qualquer aceite; `baseAmount` devolvido ao vendedor. **Estado terminal.**
- **`EXPIRED` (`3`):** `block.timestamp >= offer.expiresAt` sem liquidação; qualquer interessado (ou o próprio vendedor via `expireOffer`) marca o estado como `EXPIRED` e devolve `baseAmount` ao vendedor. **Estado terminal.**

### Estados da Proposta (`BidStatus`)
- **`OPEN` (`0`):** Proposta criada por comprador elegível; `totalEscrowed = bidPrice + buyerFee` em `USDt` bloqueado em *escrow* no `SecondaryMarket`.
- **`ACCEPTED` (`1`):** Proposta vencedora liquidada atomicamente junto com a oferta (`OfferStatus.SETTLED`). **Estado terminal.**
- **`CANCELLED` (`2`):** Retirada pelo comprador antes de ser aceita (`cancelBid`); `totalEscrowed` devolvido integralmente. **Estado terminal.**
- **`REJECTED` (`3`):** Rejeitada explicitamente pelo vendedor (`rejectBid`) ou superada pelo aceite de outra proposta; `totalEscrowed` disponibilizado para reembolso seguro via `refundBid` (evitando DoS por destinatário revogado). **Estado terminal.**
- **`EXPIRED` (`4`):** `block.timestamp >= bid.expiresAt` sem aceite; comprador recupera `totalEscrowed` via `cancelBid` / `refundBid`. **Estado terminal.**

```mermaid
stateDiagram-v2
    [*] --> OPEN: createOffer() [escrow EURt + valida compliance vendedor]
    OPEN --> SETTLED: acceptBid() [revalida compliance V+C + DvP atômico]
    OPEN --> CANCELLED: cancelOffer() [somente vendedor -> devolve EURt]
    OPEN --> EXPIRED: expireOffer() [block.timestamp >= expiresAt -> devolve EURt]
    SETTLED --> [*]
    CANCELLED --> [*]
    EXPIRED --> [*]
```

### Fluxo de Liquidação Atômica (DvP) e Revalidação Obrigatória de Compliance

```mermaid
sequenceDiagram
    actor V as Vendedor (W1)
    actor C as Comprador (W2)
    participant M as SecondaryMarket (ReentrancyGuard)
    participant CE as ComplianceEngine
    participant EUR as EURt (RegulatedToken)
    participant USD as USDt (RegulatedToken)
    participant FEE as FeeCollector

    V->>M: createOffer(EURt, USDt, 30e6, minPrice, expiresAt)
    M->>CE: validateTransfer(EURt, V, M, 30e6)
    M->>EUR: transferFrom(V, M, 30e6) [escrow]
    C->>M: submitBid(offerId, 32_340_000, bidExpiresAt)
    M->>USD: transferFrom(C, M, 32_501_700) [escrow = P + buyerFee]
    Note over V,C: Intervalo de tempo — Compliance pode revogar ou KYC pode expirar!
    V->>M: acceptBid(offerId, bidId)
    M->>M: Checks: offer==OPEN, bid==OPEN, !expired, msg.sender==seller
    M->>CE: validateTransfer(EURt, V, C, 30_000_000) [Revalidação estrita V->C]
    M->>CE: validateTransfer(USDt, C, V, 32_178_300) [Revalidação estrita C->V]
    Note over M,CE: Se C ou V foi revogado/expirado ou C viola concentração -> REVERT ATÔMICO!
    M->>M: Effects: offer.status=SETTLED, bid.status=ACCEPTED (impede liquidação dupla)
    M->>EUR: transfer(C, 30_000_000)
    M->>USD: transfer(V, 32_178_300)
    M->>USD: transfer(FEE, 323_400)
    M-->>V: emit OfferSettled(offerId, bidId, V, C, 30e6, 32_340_000, 161_700, 161_700)
```

### Garantias Críticas de Segurança do Secundário
1. **Revalidação Obrigatória no Instante do Aceite:** Mesmo que comprador (`C`) e vendedor (`V`) estivessem aprovados ao criar a oferta e a proposta, `acceptBid` invoca explicitamente `validateTransfer` para ambas as pernas (`EURt: V → C` e `USDt: C → V`) no bloco de liquidação. Se `C` foi **revogado** (`RECIPIENT_REVOKED`) ou teve o **KYC expirado** (`RECIPIENT_KYC_EXPIRED`) ou passou a violar o **limite de concentração** (`CONCENTRATION_LIMIT_EXCEEDED`) nesse intervalo, a liquidação inteira reverte atomicamente sem mover nenhum centavo.
2. **Prevenção de Liquidação Dupla e Concorrência:** Protegido por `ReentrancyGuard` + padrão *Checks-Effects-Interactions* (`offer.status = OfferStatus.SETTLED` e `bid.status = BidStatus.ACCEPTED` gravados **antes** de qualquer chamada externa `transfer`). Um segundo `acceptBid` concorrente na mesma oferta reverte imediatamente com `OfferNotOpen`.
3. **Escrow Seguro Sem Fundos Presos (`isEscrowContract`):** Ao liquidar uma oferta com `bidId`, outras propostas abertas não são reembolsadas em loop dentro de `acceptBid` (evitando DoS por limite de gás); cada licitante não vencedor retira seu próprio `USDt` via `refundBid(bidId)`. Como o `SecondaryMarket` é registrado como `isEscrowContract[SecondaryMarket] == true` no `ComplianceEngine`, todas as operações de **devolução de principal ao depositante original** (`cancelOffer`, `expireOffer`, `cancelBid`, `refundBid`) funcionam sem reverter mesmo que o depositante tenha sido revogado ou tido o KYC expirado após depositar no escrow — garantindo simultaneamente que **nenhum fundo fique preso** e que **nenhuma carteira inelegível consiga adquirir novos ativos** em `acceptBid`.
