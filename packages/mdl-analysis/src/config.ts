export type AnalysisProfile = "historical" | "mdl-racket";
export type RuleSeverity = "off" | "info" | "warning" | "error";

export interface AnalysisConfig {
  profile: AnalysisProfile;
  rules: Record<string, RuleSeverity>;
  styleRules: Record<string, RuleSeverity>;
  maxFileSize?: number;
}

export const KNOWN_RULE_IDS = new Set<string>([
  "MDL-SYN-001",
  "MDL-SYN-002",
  "MDL-SYN-003",
  "MDL-SYN-004",
  "MDL-SYN-005",
  "MDL-SYN-006",
  "MDL-SYN-007",
  "MDL-SYN-008",
  "MDL-LIM-001",
  "MDL-SEM-001",
  "MDL-SEM-002",
  "MDL-SEM-003",
  "MDL-SEM-004",
  "MDL-SEM-005",
  "MDL-CMP-001",
  "MDL-CMP-002",
  "MDL-DYN-001",
  "MDL-DYN-002",
  "MDL-WSP-001",
  "MDL-WSP-002",
  "MDL-WSP-003",
  "MDL-STY-001",
]);

export const DEFAULT_ANALYSIS_CONFIG: AnalysisConfig = {
  profile: "historical",
  rules: {},
  styleRules: {
    "MDL-STY-001": "off",
  },
};

const VALID_PROFILES = new Set<string>(["historical", "mdl-racket"]);
const VALID_SEVERITIES = new Set<string>(["off", "info", "warning", "error"]);
const ALLOWED_TOP_KEYS = new Set<string>(["profile", "rules", "styleRules", "maxFileSize"]);
const hasOwn = Object.prototype.hasOwnProperty;

export function validateConfig(raw: unknown): {
  valid: boolean;
  config: AnalysisConfig;
  errors: string[];
} {
  const errors: string[] = [];
  const config: AnalysisConfig = {
    profile: DEFAULT_ANALYSIS_CONFIG.profile,
    rules: { ...DEFAULT_ANALYSIS_CONFIG.rules },
    styleRules: { ...DEFAULT_ANALYSIS_CONFIG.styleRules },
  };

  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { valid: false, config, errors: ["Configuration must be a JSON object."] };
  }

  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!ALLOWED_TOP_KEYS.has(key)) {
      errors.push(`Unknown configuration key: '${key}'.`);
    }
  }

  if (hasOwn.call(obj, "profile") && obj.profile !== undefined) {
    if (typeof obj.profile !== "string" || !VALID_PROFILES.has(obj.profile)) {
      errors.push(`Invalid profile '${String(obj.profile)}'; expected 'historical' or 'mdl-racket'.`);
    } else {
      config.profile = obj.profile as AnalysisProfile;
    }
  }

  const parseSeverityMap = (
    input: unknown,
    fieldName: string,
    target: Record<string, RuleSeverity>
  ) => {
    if (input === undefined) return;
    if (input === null || typeof input !== "object" || Array.isArray(input)) {
      errors.push(`'${fieldName}' must be an object mapping rule IDs to severities.`);
      return;
    }
    for (const ruleId of Object.keys(input as Record<string, unknown>)) {
      if (!KNOWN_RULE_IDS.has(ruleId)) {
        errors.push(`Unknown rule ID '${ruleId}' in ${fieldName}.`);
        continue;
      }
      const sev = (input as Record<string, unknown>)[ruleId];
      if (typeof sev !== "string" || !VALID_SEVERITIES.has(sev)) {
        errors.push(
          `Invalid severity '${String(sev)}' for ${fieldName}['${ruleId}']; expected off|info|warning|error.`
        );
      } else {
        target[ruleId] = sev as RuleSeverity;
      }
    }
  };

  if (hasOwn.call(obj, "rules")) {
    parseSeverityMap(obj.rules, "rules", config.rules);
  }
  if (hasOwn.call(obj, "styleRules")) {
    parseSeverityMap(obj.styleRules, "styleRules", config.styleRules);
  }

  if (hasOwn.call(obj, "maxFileSize") && obj.maxFileSize !== undefined) {
    if (
      typeof obj.maxFileSize !== "number" ||
      !Number.isFinite(obj.maxFileSize) ||
      obj.maxFileSize < 1024
    ) {
      errors.push("'maxFileSize' must be a number >= 1024.");
    } else {
      config.maxFileSize = obj.maxFileSize;
    }
  }

  return { valid: errors.length === 0, config, errors };
}

/**
 * Validates a partial configuration (such as explicit editor settings or CLI overrides),
 * preserving omitted fields as `undefined` rather than filling them with defaults.
 */
export function validatePartialConfig(raw: unknown): {
  valid: boolean;
  config: Partial<AnalysisConfig>;
  errors: string[];
} {
  const errors: string[] = [];
  const config: Partial<AnalysisConfig> = {};

  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { valid: false, config, errors: ["Configuration must be a JSON object."] };
  }

  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!ALLOWED_TOP_KEYS.has(key)) {
      errors.push(`Unknown configuration key: '${key}'.`);
    }
  }

  if (hasOwn.call(obj, "profile") && obj.profile !== undefined) {
    if (typeof obj.profile !== "string" || !VALID_PROFILES.has(obj.profile)) {
      errors.push(`Invalid profile '${String(obj.profile)}'; expected 'historical' or 'mdl-racket'.`);
    } else {
      config.profile = obj.profile as AnalysisProfile;
    }
  }

  const parseSeverityMap = (
    input: unknown,
    fieldName: string
  ): Record<string, RuleSeverity> | undefined => {
    if (input === undefined) return undefined;
    if (input === null || typeof input !== "object" || Array.isArray(input)) {
      errors.push(`'${fieldName}' must be an object mapping rule IDs to severities.`);
      return undefined;
    }
    const out: Record<string, RuleSeverity> = {};
    for (const ruleId of Object.keys(input as Record<string, unknown>)) {
      if (!KNOWN_RULE_IDS.has(ruleId)) {
        errors.push(`Unknown rule ID '${ruleId}' in ${fieldName}.`);
        continue;
      }
      const sev = (input as Record<string, unknown>)[ruleId];
      if (typeof sev !== "string" || !VALID_SEVERITIES.has(sev)) {
        errors.push(
          `Invalid severity '${String(sev)}' for ${fieldName}['${ruleId}']; expected off|info|warning|error.`
        );
      } else {
        out[ruleId] = sev as RuleSeverity;
      }
    }
    return out;
  };

  if (hasOwn.call(obj, "rules") && obj.rules !== undefined) {
    const r = parseSeverityMap(obj.rules, "rules");
    if (r) config.rules = r;
  }
  if (hasOwn.call(obj, "styleRules") && obj.styleRules !== undefined) {
    const sr = parseSeverityMap(obj.styleRules, "styleRules");
    if (sr) config.styleRules = sr;
  }

  if (hasOwn.call(obj, "maxFileSize") && obj.maxFileSize !== undefined) {
    if (
      typeof obj.maxFileSize !== "number" ||
      !Number.isFinite(obj.maxFileSize) ||
      obj.maxFileSize < 1024
    ) {
      errors.push("'maxFileSize' must be a number >= 1024.");
    } else {
      config.maxFileSize = obj.maxFileSize;
    }
  }

  return { valid: errors.length === 0, config, errors };
}
