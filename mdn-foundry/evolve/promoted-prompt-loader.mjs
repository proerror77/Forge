/**
 * Canonical :8787 MDN-Agents Promoted Evolve Prompt Loader & Foundry Tool-Calling Composer.
 *
 * NOTE ON SINGLE-FILE FOUNDRY INSTALLATION CONTRACT:
 * `mdn-foundry/package-installation.mjs` packages `mdn-foundry/implementation.mjs` as a standalone
 * single-file runtime artifact (SHA-256 attested in `installation.json` and copied to
 * `~/.mdn-company/installation/implementation.mjs` without sibling files). Therefore the
 * authoritative implementation lives self-contained inside `../implementation.mjs`, and this module
 * re-exports the exact symbols for modular reuse across `mdn-foundry/evolve/*` and tests with
 * zero code duplication or drift.
 */

export {
  AIP_CONSULTATION_SYSTEM_PROMPT,
  AIP_OUTREACH_FOLLOWUP_SYSTEM_PROMPT,
  DEFAULT_PROMOTED_AGENT_IDS,
  PROMOTED_PROMPT_MAX_RAW_LEN,
  PROMOTED_PROMPT_MAX_RESPONSE_BYTES,
  adaptPromotedPromptForFoundryTools,
  assertLoopbackHttpUrl,
  assertUuidPathParam,
  createDeepSeekAgentDriver,
  createPromotedPromptLoader,
  extractReleaseCandidateDigest,
  resolveEffectiveSystemPromptForWorkflow,
  resolvePromotedPromptConfig,
  resolveSystemPromptForWorkflow,
  selectActiveProductionRelease,
  stripConflictingRawJsonDirectives,
} from '../implementation.mjs';
