# 02 — Matriz de Decisões, Códigos de Erro, Bitmask e Diagnóstico Acionável

Este documento define o contrato canônico de erros entre os smart contracts (`IComplianceEngine.sol`), os testes automatizados (Foundry) e a interface web (`shared/errorCatalog.ts`). Todos os códigos, bits, nomes de *Custom Errors* e mensagens em português mantêm alinhamento **1:1**.

---

## 1. Convenção de Codificação (`primaryCode` e `failureMask`)

- **`primaryCode` (`uint8`):** Código numérico da violação de **maior prioridade** (`0` = aprovado; `1` a `13` = bloqueios em ordem estrita de precedência).
- **`failureMask` (`uint16`):** Máscara de bits contendo **todas** as regras violadas simultaneamente em uma chamada `simulateTransfer()`.
- **Relação matemática determinística:**
  - Para `code == 0` (`OK`): `failureMask == 0x0000` e `allowed == true`.
  - Para qualquer `code` em `[1..13]`:
    $$\text{bit}(code) = 1 \ll (code - 1)$$
  - **Invariante:** Sempre que `failureMask != 0`, `allowed == false` e `primaryCode` corresponde obrigatoriamente ao **menor bit ligado + 1** (ou seja, o menor código numérico presente em `failureMask`).
  - Bits `13..15` (`0x2000`, `0x4000`, `0x8000`) ficam reservados para futuras evoluções de regras sem quebra de retrocompatibilidade.

---

## 2. Matriz Completa de Códigos de Erro (Alinhada 1:1 com Solidity e TypeScript)

| Código (`uint8`) | Identificador Canônico | Bit / Hex (`uint16`) | Custom Error Solidity (`validateTransfer`) | Regra Acionada | Mensagem Amigável (PT-BR) | Ação Sugerida Acionável (com dados dinâmicos) |
|---:|---|---|---|---|---|---|
| `0` | `OK` | `0x0000` | *(nenhum — não reverte)* | Todas aprovadas | Transferência elegível conforme as regras de conformidade. | Prossiga com a confirmação da operação na carteira. |
| `1` | `TOKEN_PAUSED` | Bit 0 / `0x0001` | `TokenPaused(address token)` | Pré-regra 0A (Pausa Global) | As movimentações deste ativo estão temporariamente pausadas por medida de segurança. | Aguarde o restabelecimento operacional pela governança antes de enviar novamente. |
| `2` | `ZERO_AMOUNT` | Bit 1 / `0x0002` | `ZeroTransferAmount()` | Pré-regra 0B (Valor Nulo) | O valor informado para a transferência deve ser maior que zero. | Informe uma quantidade igual ou superior a `0,000001 {symbol}`. |
| `3` | `SENDER_NOT_REGISTERED` | Bit 2 / `0x0004` | `SenderNotRegistered(address sender)` | Regra 1A (Identidade Remetente) | Sua carteira ainda não possui cadastro de verificação aprovado. | Conclua a verificação cadastral (KYC) com o emissor antes de transferir ativos. |
| `4` | `SENDER_REVOKED` | Bit 3 / `0x0008` | `SenderRevoked(address sender)` | Regra 1B (Identidade Remetente) | O cadastro da sua carteira foi revogado e não pode enviar ativos. | Entre em contato com o time de compliance para regularizar o status da carteira. |
| `5` | `SENDER_KYC_EXPIRED` | Bit 4 / `0x0010` | `SenderKycExpired(address sender, uint64 kycExpiresAt, uint64 expiredSinceSeconds)` | Regra 1C (Expiração Automática Remetente) | A validade do seu cadastro de verificação expirou automaticamente há `{expiredSinceFormatted}`. | Renove sua verificação cadastral junto ao compliance para reativar transferências. |
| `6` | `RECIPIENT_NOT_REGISTERED` | Bit 5 / `0x0020` | `RecipientNotRegistered(address recipient)` | Regra 1D (Identidade Destinatário) | A carteira de destino não possui cadastro de verificação aprovado. | Solicite que o destinatário conclua a verificação ou escolha outra carteira elegível. |
| `7` | `RECIPIENT_REVOKED` | Bit 6 / `0x0040` | `RecipientRevoked(address recipient)` | Regra 1E (Identidade Destinatário) | O cadastro da carteira de destino foi revogado e não pode receber ativos. | Utilize outra carteira de destino com cadastro ativo ou aguarde a regularização do destinatário. |
| `8` | `RECIPIENT_KYC_EXPIRED` | Bit 7 / `0x0080` | `RecipientKycExpired(address recipient, uint64 kycExpiresAt, uint64 expiredSinceSeconds)` | Regra 1F (Expiração Automática Destinatário) | A validade do cadastro da carteira de destino expirou há `{recipientExpiredSinceFormatted}`. | Peça ao destinatário para renovar a verificação cadastral antes de repetir o envio. |
| `9` | `SENDER_JURISDICTION_BLOCKED` | Bit 8 / `0x0100` | `SenderJurisdictionBlocked(address sender, uint16 jurisdiction)` | Regra 2A (Jurisdição Remetente) | A jurisdição cadastrada na sua carteira (`{senderJurisdictionLabel}`) não está autorizada para esta operação. | Verifique a política de jurisdições permitidas ou atualize sua residência fiscal no compliance. |
| `10` | `RECIPIENT_JURISDICTION_BLOCKED` | Bit 9 / `0x0200` | `RecipientJurisdictionBlocked(address recipient, uint16 jurisdiction)` | Regra 2B (Jurisdição Destinatário) | A jurisdição da carteira de destino (`{recipientJurisdictionLabel}`) não está autorizada a receber este ativo. | Selecione um destinatário vinculado a uma jurisdição permitida (ex.: Brasil, Portugal ou Alemanha). |
| `11` | `SENDER_LOCKUP_ACTIVE` | Bit 10 / `0x0400` | `SenderLockupActive(address sender, uint64 lockupUntil, uint64 remainingSeconds)` | Regra 3 (Carência Remetente) | Seus ativos ainda estão em período de carência obrigatória. | Faltam `{lockupRemainingFormatted}` para encerrar sua carência (liberação em `{lockupUntilDate}`). |
| `12` | `CONCENTRATION_LIMIT_EXCEEDED` | Bit 11 / `0x0800` | `ConcentrationLimitExceeded(address recipient, uint256 projectedBalance, uint256 maxBalance, uint256 maxAllowedAmount)` | Regra 4 (Limite de Concentração) | Limite de concentração excedido: o valor ultrapassa o teto de `{maxConcentrationPercent}` do volume em circulação para a carteira de destino. | Limite de concentração excedido: esta carteira pode receber no máximo `{maxAllowedFormatted} {symbol}` hoje (ou `0,00 {symbol}` se já estiver no teto). |
| `13` | `RESERVE_ATTESTATION_INVALID` | Bit 12 / `0x1000` | `ReserveAttestationInvalid(address token, uint256 requestedSupply, uint256 attestedReserve, uint64 expiresAt)` | Regra 5 (Gancho de Prova de Lastro — Mint) | Nova emissão bloqueada: a prova de lastro em custódia está expirada ou insuficiente para cobrir o novo volume. | Atualize a atestação de lastro no módulo `ReserveAttestation` antes de emitir novos tokens. |

---

## 3. Regras de Formatação Acionável no Frontend (`errorCatalog.ts`)

Para garantir que nenhuma mensagem exiba jargão bruto (`revert`, `0x...`, timestamps Unix ou inteiros em `1e6`), o tradutor aplica as seguintes convenções:

1. **Durações (`lockupRemainingSeconds`, `kycExpiredSinceSeconds`):**
   - `>= 86_400 s` (1 dia): `"X dias e Y horas"` (ex.: `1.051.200 s` → `"12 dias e 4 horas"`).
   - `3_600 s` a `86_399 s`: `"X horas e Y minutos"`.
   - `60 s` a `3_599 s`: `"X minutos"`.
   - `1 s` a `59 s`: `"menos de 1 minuto"` (ou `"X segundos"` para testes de fronteira).
   - `0 s` (fronteira exata `block.timestamp == kycExpiresAt`): `"agora mesmo (menos de 1 minuto)"`.
2. **Valores Monetários (`maxAllowedAmount` com 6 casas decimais):**
   - Formatação pt-BR com separador de milhar `.` e decimal `,` (ex.: `320_000_000` → `"320,00"` ou `"320,000000"` quando houver fração além da 2ª casa, evitando arredondar `320,000001` para `320,00` e confundir o usuário em testes de fronteira!).
   - **Regra de precisão na UI:** Sempre exibir 2 casas decimais para valores redondos (`320,00 EURt`) e expandir automaticamente até a 6ª casa decimal significativa quando houver fração (`320,000001 EURt`).
3. **Caso Especial de `maxAllowedAmount == 0` no Código `12`:**
   - Se `maxAllowedAmount > 0`: *"Limite de concentração excedido: esta carteira pode receber no máximo `{maxAllowedFormatted} {symbol}` hoje."* (acompanhado de botão rápido na UI: **"Ajustar valor para `{maxAllowedFormatted} {symbol}`"**).
   - Se `maxAllowedAmount == 0`: *"Esta carteira já atingiu o teto de concentração permitido e não pode receber novos `{symbol}` no momento."*
4. **Rótulos de Jurisdição (ISO 3166-1):**
   - `76` → `"Brasil (ISO 76)"`
   - `620` → `"Portugal (ISO 620)"`
   - `276` → `"Alemanha (ISO 276)"`
   - `840` → `"Estados Unidos (ISO 840)"`
   - `826` → `"Reino Unido (ISO 826)"`
   - `999` → `"Jurisdição Restrita (ISO 999)"`
   - Qualquer outro código `n` → `"Código ISO {n}"`

---

## 4. Cenários de Múltiplas Falhas Simultâneas (`failureMask`)

Quando uma tentativa de transferência viola mais de uma regra simultaneamente:
- **`validateTransfer()` (on-chain estrito)** reverte usando o Custom Error correspondente ao **`primaryCode`** (maior prioridade).
- **`simulateTransfer()` (pré-voo)** retorna `primaryCode` **e** a `failureMask` completa, permitindo que o dApp exiba:
  1. **Banner Principal:** o erro de maior prioridade (`primaryCode`).
  2. **Checklist Completo de Pendências:** todos os demais bits ligados na `failureMask`, em ordem de prioridade, evitando que o usuário corrija um problema apenas para descobrir outro logo em seguida.

### Tabela de Cenários Combinados de Referência (Testáveis no Foundry e no dApp)

| Cenário | Carteiras / Condição | Bits Ativos | `failureMask` (Hex / Dec) | `primaryCode` (Revert On-Chain) | Diagnóstico Completo Exibido ao Usuário |
|---|---|---|---|---:|---|
| **M1** | Remetente em carência (`W6`, faltam `12d 4h`) envia `500 EURt` para `W8` (só comporta `320,00 EURt`) | `11` (`0x0400`) \| `12` (`0x0800`) | `0x0C00` (`3072`) | `11` (`SENDER_LOCKUP_ACTIVE`) | 1. **Carência ativa:** Faltam 12 dias e 4 horas para encerrar sua carência.<br>2. **Limite de concentração excedido:** esta carteira pode receber no máximo `320,00 EURt` hoje. |
| **M2** | Carteira multi-falha (`W9`: KYC vencido há 5d + Jurisdição `999` + Carência de 10d) envia `10 EURt` para `W2` | `5` (`0x0010`) \| `9` (`0x0100`) \| `11` (`0x0400`) | `0x0510` (`1296`) | `5` (`SENDER_KYC_EXPIRED`) | 1. **Cadastro expirado há 5 dias** (renove o KYC).<br>2. **Jurisdição restrita (`ISO 999`)** não autorizada.<br>3. **Carência ativa:** faltam 10 dias para liberação. |
| **M3** | Remetente com KYC vencido (`W5`) envia `400 EURt` para destinatário revogado (`W4`) que excederia concentração | `5` (`0x0010`) \| `7` (`0x0040`) \| `12` (`0x0800`) | `0x0850` (`2128`) | `5` (`SENDER_KYC_EXPIRED`) | 1. **Seu cadastro expirou há 3 dias.**<br>2. **A carteira de destino foi revogada.**<br>3. **Limite de concentração excedido** para a carteira de destino. |
| **M4** | Remetente não cadastrado (`W3`) tenta enviar `0 EURt` para outro endereço não cadastrado | `2` (`0x0002`) \| `3` (`0x0004`) \| `6` (`0x0020`) | `0x0026` (`38`) | `2` (`ZERO_AMOUNT`) | 1. **Valor deve ser maior que zero.**<br>2. **Sua carteira não possui cadastro aprovado.**<br>3. **A carteira de destino não possui cadastro aprovado.** |
| **M5** | Token pausado + envio para destinatário de jurisdição `999` (`W7`) acima do limite de concentração | `1` (`0x0001`) \| `10` (`0x0200`) \| `12` (`0x0800`) | `0x0A01` (`2561`) | `1` (`TOKEN_PAUSED`) | 1. **Movimentações pausadas temporariamente.**<br>2. **Jurisdição do destinatário (`ISO 999`) bloqueada.**<br>3. **Limite de concentração excedido.** |
| **M6** | Tentativa de `mint` para `W5` (KYC vencido) enquanto a prova de lastro está expirada | `8` (`0x0080`) \| `13` (`0x1000`) | `0x1080` (`4224`) | `8` (`RECIPIENT_KYC_EXPIRED`) | 1. **Cadastro da carteira de destino expirou há 3 dias.**<br>2. **Prova de lastro inválida/expirada** para nova emissão. |

---

## 5. Erros Adicionais do Mercado Secundário (`ISecondaryMarket` — 16 Erros)

Além dos 13 códigos de compliance (`1..13`), todas as **16** condições de erro específicas do contrato `ISecondaryMarket` possuem *Custom Errors* próprios decodificados 1:1 no catálogo `shared/errorCatalog.ts`:

| # | Identificador Solidity | Causa | Mensagem Amigável (PT-BR) | Ação Sugerida |
|---:|---|---|---|---|
| 1 | `OfferNotFound(uint256 offerId)` | Oferta inexistente | Oferta não encontrada. | Atualize a lista de ofertas disponíveis. |
| 2 | `OfferNotOpen(uint256 offerId, OfferStatus currentStatus)` | Oferta já liquidada, cancelada ou expirada | Esta oferta não está mais aberta para negociação. | Escolha outra oferta ativa no livro. |
| 3 | `OfferExpired(uint256 offerId, uint64 expiresAt)` | `block.timestamp >= offer.expiresAt` | Esta oferta já expirou. | Crie uma nova oferta ou negocie outra oferta vigente. |
| 4 | `OfferNotYetExpired(uint256 offerId, uint64 expiresAt)` | Tentativa de chamar `expireOffer` antes do vencimento (`block.timestamp < offer.expiresAt`) | Esta oferta ainda está dentro do prazo de validade e não pode ser expirada. | Aguarde o vencimento da oferta ou utilize o cancelamento pelo vendedor. |
| 5 | `BidNotFound(uint256 bidId)` | Proposta inexistente | Proposta não encontrada. | Atualize o painel de propostas da oferta. |
| 6 | `BidNotOpen(uint256 bidId, BidStatus currentStatus)` | Proposta já aceita, cancelada, rejeitada ou expirada | Esta proposta não está mais disponível para aceite. | Selecione uma proposta ativa. |
| 7 | `BidExpired(uint256 bidId, uint64 expiresAt)` | `block.timestamp >= bid.expiresAt` | Esta proposta expirou e não pode mais ser aceita. | Aguarde ou solicite uma nova proposta ao comprador. |
| 8 | `BidMismatchOffer(uint256 bidId, uint256 expectedOfferId, uint256 actualOfferId)` | Proposta informada pertence a outra oferta diferente de `offerId` | A proposta selecionada não pertence a esta oferta. | Recarregue a página e selecione uma proposta vinculada à oferta correta. |
| 9 | `SelfTradeNotAllowed(address account)` | Vendedor tenta enviar proposta para a própria oferta | Não é permitido enviar proposta para a própria oferta. | Utilize outra carteira aprovada para negociar. |
| 10 | `UnauthorizedMarketAction(address caller, address expected)` | Chamador não é o vendedor/comprador esperado | Sua carteira não tem permissão para executar esta ação nesta oferta ou proposta. | Conecte a carteira titular da oferta ou proposta. |
| 11 | `InvalidExpiration(uint64 expiresAt)` | `expiresAt <= block.timestamp` | A data de validade deve estar no futuro. | Defina um prazo de expiração posterior ao horário atual. |
| 12 | `UnsupportedTokenPair(address baseToken, address quoteToken)` | Par de tokens não autorizado ou `baseToken == quoteToken` | Par de ativos não autorizado no mercado secundário. | Selecione um par regulado habilitado (ex.: `EURt / USDt`). |
| 13 | `BidBelowMinPrice(uint256 bidPrice, uint256 minPrice)` | Proposta abaixo do preço mínimo configurado pelo vendedor na oferta | O valor proposto está abaixo do preço mínimo definido pelo vendedor. | Envie um valor igual ou superior ao mínimo da oferta. |
| 14 | `InvalidFeeConfiguration(uint16 sellerFeeBps, uint16 buyerFeeBps, uint16 primaryFeeBps)` | Parâmetro de taxa fora dos limites permitidos na governança | Configuração de taxas inválida para o mercado secundário. | Informe percentuais em *basis points* dentro dos limites permitidos pela governança. |
| 15 | `InvalidAddress()` | Endereço zero (`address(0)`) informado em parâmetro administrativo ou de contrato | Endereço inválido informado na operação. | Informe um endereço EVM válido diferente de `0x0000...0000`. |
| 16 | `ZeroAmount()` | Quantidade ou preço bruto igual a zero na criação de oferta ou proposta | A quantidade e o valor informados devem ser maiores que zero. | Informe um valor positivo (mínimo `0,000001`). |
