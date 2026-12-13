/**
 * @deprecated RETIRED FOR FOUNDRY WORKFLOW TARGETS (AIP Evolve Phase 1).
 *
 * The out-of-band `:8787` promoted-prompt overlay (`createPromotedPromptLoader` /
 * `DEFAULT_PROMOTED_AGENT_IDS`) has been removed from the default `createDeepSeekAgentDriver()`
 * path and superseded by workflow-owned immutable `proposal.llm` revisions executed through
 * `runConfigured` (see `mdn-foundry/scripts/migrate-workflow-llm.mjs` and Palantir-aligned
 * AIP Evolve design Section 7.2).
 *
 * Retained only for historical one-time migration readback and legacy backward-compatibility
 * unit tests.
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
