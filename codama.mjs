import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  extractPdasVisitor,
  rootNodeFromAnchorWithoutDefaultVisitor,
} from "@codama/nodes-from-anchor";
import { renderVisitor } from "@codama/renderers-js";
import {
  createFromRoot,
  deduplicateIdenticalDefinedTypesVisitor,
  getCommonInstructionAccountDefaultRules,
  setFixedAccountSizesVisitor,
  setInstructionAccountDefaultValuesVisitor,
  transformU8ArraysToBytesVisitor,
  updateDefinedTypesVisitor,
} from "codama";

const root = fileURLToPath(new URL(".", import.meta.url));
// DLMM and DLMM Pro each have a `RemainingAccountsInfo`, which the IDL tells
// apart by their Rust paths.
const idl = JSON.parse(
  readFileSync(`${root}src/idl/zap/idl.json`, "utf8")
    .replaceAll("dlmm::dlmm::types::", "Dlmm")
    .replaceAll("dlmm_pro::dlmm_pro::types::", "DlmmPro"),
);

// The IDL also lists the pool accounts of the programs Zap calls. Their own
// SDKs export those, so only the types Zap's interface uses are generated.
const usedTypes = new Set();
function useTypes(node) {
  for (const [, name] of JSON.stringify(node).matchAll(
    /"defined":{"name":"([^"]+)"/g,
  )) {
    useType(name);
  }
}
function useType(name) {
  if (!usedTypes.has(name)) {
    usedTypes.add(name);
    useTypes(idl.types.find((type) => type.name === name));
  }
}
useTypes(idl.instructions);
[...idl.accounts, ...idl.events].forEach(({ name }) => useType(name));
idl.types = idl.types.filter(({ name }) => usedTypes.has(name));

const codama = createFromRoot(rootNodeFromAnchorWithoutDefaultVisitor(idl));
codama.update(extractPdasVisitor());
codama.update(deduplicateIdenticalDefinedTypesVisitor());
codama.update(setFixedAccountSizesVisitor());
codama.update(
  setInstructionAccountDefaultValuesVisitor(
    getCommonInstructionAccountDefaultRules(),
  ),
);
codama.update(transformU8ArraysToBytesVisitor());
// `StrategyType` is the name of the DLMM SDK's enum, which the builders take.
codama.update(
  updateDefinedTypesVisitor({ strategyType: { name: "programStrategyType" } }),
);

await codama.accept(
  renderVisitor(root, {
    generatedFolder: "src/generated",
    kitImportStrategy: "rootOnly",
    syncPackageJson: false,
  }),
);
