/**
 * Compatibility re-export: form extraction and listener-input classification
 * now live in the editor-independent `@mdl-tools/analysis` package so that the
 * standalone `mdl-repl` CLI and other editor integrations share one
 * implementation with the VS Code extension.
 */
export {
  classifyListenerInput,
  extractCurrentForm,
  extractPrecedingForm,
  isIncompleteMdlInput,
} from "@mdl-tools/analysis";
export type { FormExtractionResult, ListenerInputClassification } from "@mdl-tools/analysis";
