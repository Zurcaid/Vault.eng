# Transferência Regulada e Mercado Secundário de Moedas Tokenizadas

## Objetivo

Construir uma aplicação descentralizada (dApp) em rede de testes que aplica **regras de conformidade diretamente nos contratos inteligentes** de ativos digitais (moedas tokenizadas fictícias), garantindo que nenhuma transferência proibida seja executada — mesmo fora da interface web.

Além de validar automaticamente regras como carteira aprovada, jurisdição, período de carência e limite de concentração sem expor dados pessoais na blockchain, o sistema oferece:
* **Mensagens de erro legíveis em português**, explicando o motivo de cada bloqueio e a ação recomendada ao usuário.
* **Mercado secundário fechado** entre carteiras verificadas (oferta, proposta, aceite, cancelamento, expiração e liquidação atômica), acompanhado de uma regra econômica transparente (cotação de tela, spread e penalidade de saída antecipada).
* **Suíte de testes automatizados** (unitários, de concorrência e de invariantes/fuzzing) provando que as regras não podem ser contornadas.

---

## Arquitetura e Stack Recomendada

### Contratos Inteligentes (On-Chain)
* **`IdentityRegistry`**: armazena apenas o endereço da carteira e estados técnicos (`aprovada`, `jurisdição`, `fim da carência`), sem dados pessoais (LGPD).
* **`ComplianceEngine`**: avalia as 4 regras em ordem fixa e expõe `canTransfer()` para pré-validação e tradução de erros.
* **`RegulatedToken` (ERC-20)**: intercepta toda movimentação em `_update()` (cobrindo `transfer`, `transferFrom`, emissão e queima) e já nasce com gancho opcional (`IReserveAttestation`) para plugar a prova de lastro posteriormente.
* **`SecondaryMarket`**: gerencia ofertas, propostas e liquidação atômica, revalidando a elegibilidade das carteiras no momento exato da execução.
* **`ReserveAttestation` *(Opcional — Nível Difícil)***: registra atestações de lastro (emissor, data, validade e saldo em custódia) e pausa novas emissões em caso de divergência ou expiração.

### Tecnologias
* **Contratos e Testes:** Solidity (`^0.8.24`), OpenZeppelin Contracts v5.x e Foundry (`forge`, `anvil`, `cast`).
* **Rede de Testes:** Ethereum Sepolia ou Base Sepolia.
* **Frontend Web:** Next.js (React + TypeScript), Tailwind CSS, `viem`, `wagmi` e RainbowKit.

---

## Passo a Passo até a Entrega

### Fase 1: Modelagem e Regras de Negócio (Antes do Código)
- [ ] Definir as **4 regras de transferência** e sua ordem exata de avaliação (ex.: carteira aprovada → jurisdição → carência → limite de concentração), especificando unidades e fronteiras.
- [ ] Criar a **matriz de decisões** mapeando `Código de Erro` → `Regra acionada` → `Mensagem em português` → `Ação sugerida` (incluindo cenários com múltiplas falhas).
- [ ] Elaborar a **regra econômica** do mercado secundário com exemplo numérico aberto: cotação de tela, spread da plataforma, penalidade de saída antecipada e justificativa de atratividade do mercado.
- [ ] Documentar o modelo de privacidade (como o KYC ocorre off-chain e apenas o status técnico vai on-chain).

### Fase 2: Configuração do Ambiente
- [ ] Estruturar o repositório com `/contracts` (Foundry) e `/web` (Next.js).
- [ ] Inicializar o Foundry (`forge init`) e instalar OpenZeppelin Contracts v5 (`forge install OpenZeppelin/openzeppelin-contracts`), registrando a versão exata utilizada.
- [ ] Configurar a rede local com `anvil` para desenvolvimento e testes rápidos.

### Fase 3: Contratos de Conformidade e Token
- [ ] Implementar `IdentityRegistry` com `AccessControl` (`ADMIN_ROLE`, `COMPLIANCE_ROLE`, `ISSUER_ROLE`).
- [ ] Implementar `ComplianceEngine` com *Custom Errors* e função `canTransfer()` retornando código de erro e dados auxiliares (ex.: tempo restante de carência).
- [ ] Implementar `RegulatedToken` (ex.: `EURt`, `USDt`, `GBPt`) herdando `ERC20`, `AccessControl` e `Pausable`, sobrescrevendo `_update()` para exigir aprovação do `ComplianceEngine`.
- [ ] Adicionar no `RegulatedToken` o gancho opcional (`reserveAttestation` começando em `address(0)`) para futura integração do nível difícil sem refatoração.

### Fase 4: Mercado Secundário
- [ ] Modelar ofertas (`Offer`) e propostas (`Bid`) com estados claros: `Aberta`, `Liquidada`, `Cancelada` e `Expirada`.
- [ ] Implementar liquidação atômica protegida com `ReentrancyGuard` e padrão *Checks-Effects-Interactions* (evitando liquidação dupla).
- [ ] Garantir revalidação obrigatória de remetente e destinatário no momento do aceite (tratando carteiras revogadas entre oferta e liquidação).
- [ ] Emitir eventos completos (`OfferCreated`, `BidSubmitted`, `OfferSettled`, `OfferCancelled`) para histórico auditável.

### Fase 5: Testes Automatizados (Unitários e Invariantes)
- [ ] Preparar carteiras de teste sintéticas: aprovada, não aprovada, revogada, em carência e jurisdição bloqueada.
- [ ] Escrever testes unitários para cada regra isolada e combinada, cobrindo fronteiras exatas (ex.: limite máximo e limite + 1) e chamadas diretas a `transfer` e `transferFrom`.
- [ ] Testar cenários críticos do mercado secundário: revogação entre oferta e aceite, tentativa de liquidação dupla, aceites concorrentes e expiração.
- [ ] Implementar testes de invariantes/fuzzing no Foundry provando:
  - Conservação de saldos em transferências (nenhum token criado do nada).
  - Cada oferta liquidada no máximo uma vez.
  - Nenhum destinatário inelegível recebe tokens em transferências válidas.

### Fase 6: Publicação em Testnet e Evidências
- [ ] Obter ETH de teste via *faucet* (Sepolia ou Base Sepolia).
- [ ] Fazer deploy e verificação do código-fonte via `forge script --verify`.
- [ ] Executar transações reais (aprovadas e bloqueadas) e registrar os links do explorador (Etherscan/Basescan) na documentação.

### Fase 7: Interface Web (dApp)
- [ ] Criar camada `errorTranslator.ts` para traduzir erros/códigos dos contratos em mensagens amigáveis em português.
- [ ] Construir aba de **Transferência Direta** com pré-validação em tempo real (`canTransfer`).
- [ ] Construir aba de **Mercado Secundário** com listagem de ofertas, criação de propostas, memória de cálculo visível (preço, spread, líquido) e histórico via eventos.
- [ ] Construir **Painel de Compliance (Simulador)** para alternar o status das carteiras de teste durante demonstrações.

### Fase 8: Nível Difícil *(Opcional — Adicionável Posteriormente)*
- [ ] Implementar o contrato `ReserveAttestation` (emissor, data, validade e saldo em custódia).
- [ ] Conectar o endereço ao `RegulatedToken` via `setReserveAttestation()`.
- [ ] Validar pausa automática de emissões (`mint`) quando o lastro for insuficiente ou a atestação expirar.
- [ ] Adicionar testes dedicados e painel de auditoria de lastro no frontend.