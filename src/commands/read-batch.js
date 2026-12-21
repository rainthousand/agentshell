import {
  readFileAround,
  readFileHead,
  readFileRange,
  readFileTail
} from "./read.js";
import { executeBatchReads, parseBatchTarget } from "../core/batch-read.js";

export { parseBatchTarget };

export async function readBatch(root, targets, options = {}) {
  const response = await executeBatchReads(targets, (target, readOptions) => readOne(root, target, readOptions), options);
  if (!response.ok || options.compact !== true) return response;
  return {
    ...response,
    compact: true,
    results: response.results.map((item) => {
      if (!item.ok) return item;
      const { target, ...result } = item;
      return result;
    })
  };
}

function readOne(root, target, readOptions) {
  if (target.mode === "lines") return readFileRange(root, target.file, target.value, {
    ...readOptions,
    allowRangeWindow: true
  });
  if (target.mode === "around") return readFileAround(root, target.file, target.value, readOptions);
  if (target.mode === "head") return readFileHead(root, target.file, target.value, readOptions);
  return readFileTail(root, target.file, target.value, readOptions);
}
