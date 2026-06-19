# Review Gates and Risk Controls

## Gate 1: Issue / Spec

- Clear goal
- Acceptance criteria
- Scope boundary
- Risk identified

## Gate 2: Agent Plan

- Impacted modules identified
- Test plan included
- CI/CD impact included
- Approval requirements included

## Gate 3: Branch / MR

- No direct push to protected branches
- MR / PR linked to issue
- Risk level assigned: L0 / L1 / L2 / L3
- Human reviewer assigned only when policy requires L2 / L3 or exception handling
- Multica trace included where applicable

## Gate 4: CI/CD

- Frontend changes pass frontend checks
- Backend changes pass backend checks
- API contract changes pass both sides
- Deployment changes pass manifest / staging validation
- Release / main passes full validation

## Gate 5: Policy / Merge Gate

- L0 / L1 may auto merge when CI, AI review, static analysis, security scan, and policy all pass
- L2 requires human final review
- L3 requires human deep review, CODEOWNER / Tech Lead review, and manual merge
- Production-impacting change always requires production approval

## Gate 6: Human Final Responsibility Review

- Business correctness
- Architecture boundary
- Risk acceptance
- Production impact
- Rollback plan
- Final accountable owner

## Gate 7: Deployment

- Staging before production
- Production approver required
- Rollback owner identified
- Deployment record retained
