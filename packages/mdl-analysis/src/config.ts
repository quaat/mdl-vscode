export type AnalysisProfile = "historical" | "mdl-racket";
export type RuleSeverity = "off" | "info" | "warning" | "error";

export interface AnalysisConfig {
  profile: AnalysisProfile;
  rules: Record<string, RuleSeverity>;
  styleRules: Record<string, RuleSeverity>;
  maxFileSize?: number;
}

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

  if (obj.profile !== undefined) {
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
    for (const [ruleId, sev] of Object.entries(input as Record<string, unknown>)) {
      if (typeof sev !== "string" || !VALID_SEVERITIES.has(sev)) {
        errors.push(
          `Invalid severity '${String(sev)}' for ${fieldName}['${ruleId}']; expected off|info|warning|error.`
        );
      } else {
        target[ruleId] = sev as RuleSeverity;
      }
    }
  };

  parseSeverityMap(obj.rules, "rules", config.rules);
  parseSeverityMap(obj.styleRules, "styleRules", config.styleRules);

  if (obj.maxFileSize !== undefined) {
    if (typeof obj.maxFileSize !== "number" || !Number.isFinite(obj.maxFileSize) || obj.maxFileSize < 1024) {
      errors.push("'maxFileSize' must be a number >= 1024.");
    } else {
      config.maxFileSize = obj.maxFileSize;
    }
  }

  return { valid: errors.length === 0, config, errors };
}
