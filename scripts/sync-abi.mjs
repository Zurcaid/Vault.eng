#!/usr/bin/env node
/**
 * Pipeline automático de sincronização de ABIs (Foundry -> Next.js / viem / wagmi).
 *
 * Lê os artefatos JSON gerados em `contracts/out/` correspondentes a todos os arquivos
 * Solidity sob `contracts/src/` (interfaces na Fase 2 e contratos concretos nas Fases 3, 4 e 8)
 * e gera módulos TypeScript tipados com `as const` em `web/src/abi/`.
 *
 * Sem dependências externas (Node.js ESM puro).
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

const CONTRACTS_SRC_DIR = path.join(ROOT_DIR, "contracts", "src");
const CONTRACTS_OUT_DIR = path.join(ROOT_DIR, "contracts", "out");
const WEB_ABI_DIR = path.join(ROOT_DIR, "web", "src", "abi");

/**
 * Comparação lexicográfica determinística por code point (independente de LC_ALL/LANG).
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function compareCodePoint(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Percorre recursivamente um diretório e retorna caminhos absolutos de arquivos `.sol` em ordem determinística.
 * @param {string} dir
 * @returns {string[]}
 */
function findSolidityFiles(dir) {
  if (!fs.existsSync(dir)) {
    return [];
  }
  const results = [];
  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => compareCodePoint(a.name, b.name));

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...findSolidityFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith(".sol")) {
      results.push(fullPath);
    }
  }
  return results.sort(compareCodePoint);
}

/**
 * Gera nome de constante TypeScript padronizado: `<ContractName>Abi`.
 * @param {string} contractName
 */
function toAbiExportName(contractName) {
  return `${contractName}Abi`;
}

function main() {
  if (!fs.existsSync(CONTRACTS_OUT_DIR)) {
    console.error(
      `[sync-abi] Erro: diretório de saída do Foundry não encontrado em ${CONTRACTS_OUT_DIR}.\n` +
        `Execute primeiro: cd contracts && forge build`,
    );
    process.exit(1);
  }

  const solFiles = findSolidityFiles(CONTRACTS_SRC_DIR);
  if (solFiles.length === 0) {
    console.error(`[sync-abi] Nenhum arquivo .sol encontrado em ${CONTRACTS_SRC_DIR}.`);
    process.exit(1);
  }

  /** @type {Map<string, { contractName: string, exportName: string, sourceFile: string, abi: unknown[] }>} */
  const discovered = new Map();

  for (const solFile of solFiles) {
    const solFileName = path.basename(solFile);
    const artifactFolder = path.join(CONTRACTS_OUT_DIR, solFileName);

    if (!fs.existsSync(artifactFolder)) {
      console.warn(
        `[sync-abi] Aviso: artefato compilado não encontrado para ${solFileName} (${artifactFolder}).`,
      );
      continue;
    }

    const jsonFiles = fs
      .readdirSync(artifactFolder)
      .filter((name) => name.endsWith(".json") && !name.endsWith(".metadata.json"))
      .sort(compareCodePoint);

    for (const jsonFile of jsonFiles) {
      const jsonPath = path.join(artifactFolder, jsonFile);
      const raw = fs.readFileSync(jsonPath, "utf8");
      const parsed = JSON.parse(raw);

      if (!Array.isArray(parsed.abi) || parsed.abi.length === 0) {
        continue;
      }

      const contractName = path.basename(jsonFile, ".json");
      const relativeArtifact = path
        .relative(ROOT_DIR, jsonPath)
        .split(path.sep)
        .join("/");

      discovered.set(contractName, {
        contractName,
        exportName: toAbiExportName(contractName),
        sourceFile: relativeArtifact,
        abi: parsed.abi,
      });
    }
  }

  const sortedEntries = Array.from(discovered.values()).sort((a, b) =>
    compareCodePoint(a.contractName, b.contractName),
  );

  if (sortedEntries.length === 0) {
    console.error("[sync-abi] Nenhum ABI não-vazio encontrado para sincronizar.");
    process.exit(1);
  }

  fs.mkdirSync(WEB_ABI_DIR, { recursive: true });

  // Remove arquivos .ts antigos gerados anteriormente para evitar órfãos
  for (const existing of fs.readdirSync(WEB_ABI_DIR)) {
    if (existing.endsWith(".ts")) {
      fs.unlinkSync(path.join(WEB_ABI_DIR, existing));
    }
  }

  for (const entry of sortedEntries) {
    const outPath = path.join(WEB_ABI_DIR, `${entry.contractName}.ts`);
    const content = [
      "// Arquivo gerado automaticamente por scripts/sync-abi.mjs — NÃO EDITAR MANUALMENTE.",
      `// Fonte: ${entry.sourceFile}`,
      "",
      `export const ${entry.exportName} = ${JSON.stringify(entry.abi, null, 2)} as const;`,
      "",
    ].join("\n");

    fs.writeFileSync(outPath, content, "utf8");
  }

  const indexLines = [
    "// Arquivo gerado automaticamente por scripts/sync-abi.mjs — NÃO EDITAR MANUALMENTE.",
    "",
    ...sortedEntries.map(
      (entry) => `export { ${entry.exportName} } from "./${entry.contractName}";`,
    ),
    "",
    ...sortedEntries.map(
      (entry) => `import { ${entry.exportName} } from "./${entry.contractName}";`,
    ),
    "",
    "export const CONTRACT_ABIS = {",
    ...sortedEntries.map((entry) => `  ${entry.contractName}: ${entry.exportName},`),
    "} as const;",
    "",
  ];

  fs.writeFileSync(path.join(WEB_ABI_DIR, "index.ts"), indexLines.join("\n"), "utf8");

  console.log(
    `[sync-abi] ${sortedEntries.length} ABIs sincronizados com sucesso em web/src/abi/:`,
  );
  for (const entry of sortedEntries) {
    console.log(
      `  - ${entry.contractName}.ts (${entry.abi.length} entradas) -> export const ${entry.exportName}`,
    );
  }
}

main();
