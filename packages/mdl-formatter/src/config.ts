import { HARD_MAX_FILE_SIZE } from "@mdl-tools/syntax";

export type FormatterProfile = "historical" | "mdl-racket";

export interface FormatterConfig {
  indentSize: number;
  useTabs: boolean;
  profile: FormatterProfile;
  maxFileSize?: number;
}

export const DEFAULT_FORMATTER_CONFIG: FormatterConfig = {
  indentSize: 2,
  useTabs: false,
  profile: "historical",
};

const VALID_PROFILES = new Set<string>(["historical", "mdl-racket"]);
const ALLOWED_KEYS = new Set<string>(["indentSize", "useTabs", "profile", "maxFileSize"]);
const hasOwn = Object.prototype.hasOwnProperty;

export function validateFormatterConfig(raw: unknown): {
  valid: boolean;
  config: FormatterConfig;
  errors: string[];
} {
  const errors: string[] = [];
  const config: FormatterConfig = { ...DEFAULT_FORMATTER_CONFIG };

  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { valid: false, config, errors: ["Formatter config must be a JSON object."] };
  }

  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!ALLOWED_KEYS.has(key)) {
      errors.push(`Unknown formatter config key: '${key}'.`);
    }
  }

  if (hasOwn.call(obj, "indentSize") && obj.indentSize !== undefined) {
    if (
      typeof obj.indentSize !== "number" ||
      !Number.isInteger(obj.indentSize) ||
      obj.indentSize < 1 ||
      obj.indentSize > 8
    ) {
      errors.push("'indentSize' must be an integer between 1 and 8.");
    } else {
      config.indentSize = obj.indentSize;
    }
  }

  if (hasOwn.call(obj, "useTabs") && obj.useTabs !== undefined) {
    if (typeof obj.useTabs !== "boolean") {
      errors.push("'useTabs' must be a boolean.");
    } else {
      config.useTabs = obj.useTabs;
    }
  }

  if (hasOwn.call(obj, "profile") && obj.profile !== undefined) {
    if (typeof obj.profile !== "string" || !VALID_PROFILES.has(obj.profile)) {
      errors.push("'profile' must be 'historical' or 'mdl-racket'.");
    } else {
      config.profile = obj.profile as FormatterProfile;
    }
  }

  if (hasOwn.call(obj, "maxFileSize") && obj.maxFileSize !== undefined) {
    if (
      typeof obj.maxFileSize !== "number" ||
      !Number.isInteger(obj.maxFileSize) ||
      obj.maxFileSize < 1024 ||
      obj.maxFileSize > HARD_MAX_FILE_SIZE
    ) {
      errors.push(`'maxFileSize' must be an integer between 1024 and ${HARD_MAX_FILE_SIZE}.`);
    } else {
      config.maxFileSize = obj.maxFileSize;
    }
  }

  return { valid: errors.length === 0, config, errors };
}

export interface EffectiveFormatterConfigInput {
  lspOptions?: { tabSize?: number; insertSpaces?: boolean };
  projectConfig?: {
    profile?: FormatterProfile;
    format?: { indentSize?: number; useTabs?: boolean };
    limits?: { maxFileSize?: number };
  };
  editorSettings?: Partial<FormatterConfig>;
  cliOverrides?: Partial<FormatterConfig>;
}

/**
 * Single documented formatter configuration precedence:
 * defaults < LSP FormattingOptions < mdl.project.json < explicit editor settings < CLI overrides
 * Always clamped to HARD_MAX_FILE_SIZE.
 */
export function resolveEffectiveFormatterConfig(
  input: EffectiveFormatterConfigInput
): { valid: boolean; config: FormatterConfig; errors: string[] } {
  const candidate: Partial<FormatterConfig> = { ...DEFAULT_FORMATTER_CONFIG };

  if (input.lspOptions) {
    const ts = input.lspOptions.tabSize;
    if (typeof ts === "number" && Number.isInteger(ts) && ts >= 1 && ts <= 8) {
      candidate.indentSize = ts;
    }
    if (typeof input.lspOptions.insertSpaces === "boolean") {
      candidate.useTabs = !input.lspOptions.insertSpaces;
    }
  }

  if (input.projectConfig) {
    if (input.projectConfig.profile !== undefined) {
      candidate.profile = input.projectConfig.profile;
    }
    if (input.projectConfig.format?.indentSize !== undefined) {
      candidate.indentSize = input.projectConfig.format.indentSize;
    }
    if (input.projectConfig.format?.useTabs !== undefined) {
      candidate.useTabs = input.projectConfig.format.useTabs;
    }
    if (input.projectConfig.limits?.maxFileSize !== undefined) {
      candidate.maxFileSize = Math.max(
        1024,
        Math.min(input.projectConfig.limits.maxFileSize, HARD_MAX_FILE_SIZE)
      );
    }
  }

  for (const layer of [input.editorSettings, input.cliOverrides]) {
    if (!layer) continue;
    if (layer.indentSize !== undefined) candidate.indentSize = layer.indentSize;
    if (layer.useTabs !== undefined) candidate.useTabs = layer.useTabs;
    if (layer.profile !== undefined) candidate.profile = layer.profile;
    if (layer.maxFileSize !== undefined) {
      candidate.maxFileSize = Math.min(layer.maxFileSize, HARD_MAX_FILE_SIZE);
    }
  }

  return validateFormatterConfig(candidate);
}
