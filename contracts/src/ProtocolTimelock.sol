// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

/// @title ProtocolTimelock
/// @notice Controlador de Timelock (OpenZeppelin v5) que detém `GOVERNANCE_ROLE` nos contratos do
///         protocolo Vault Engineering, impondo atraso mínimo auditável entre agendamento (`schedule`)
///         e execução (`execute`) de mudanças estruturais nas regras.
/// @dev Delay mínimo configurável por rede no deploy (ex.: 15s em testnet para demonstração ao vivo;
///      48 horas = 172.800s para produção). Pausa emergencial (`PAUSER_ROLE`) permanece imediata.
contract ProtocolTimelock is TimelockController {
    /// @notice Inicializa o Timelock com delay mínimo, lista de proposers, executors e admin opcional.
    /// @param minDelay Atraso mínimo em segundos entre `schedule` e `execute`.
    /// @param proposers Endereços autorizados a agendar e cancelar operações.
    /// @param executors Endereços autorizados a executar operações prontas (`address(0)` permite qualquer executor).
    /// @param admin Administrador opcional inicial (`address(0)` recomenda-se para autogestão pura pelo Timelock).
    constructor(
        uint256 minDelay,
        address[] memory proposers,
        address[] memory executors,
        address admin
    ) TimelockController(minDelay, proposers, executors, admin) {}
}
