# AI-Assisted MR Review Checklist

## 1. Required MR Information

- [ ] Linked issue / spec
- [ ] Agent plan included
- [ ] Impact scope described
- [ ] Test results included
- [ ] CI/CD result included
- [ ] Risk and rollback included

## 2. Code Review

- [ ] Change matches acceptance criteria
- [ ] No unrelated refactor
- [ ] No direct secret / credential exposure
- [ ] No production data leakage
- [ ] No unsafe dependency or tool introduced
- [ ] Error handling is reasonable

## 3. Test Review

- [ ] Frontend changes have frontend validation
- [ ] Backend changes have backend validation
- [ ] API contract changes are checked on both sides
- [ ] Deployment changes have manifest / staging validation
- [ ] Release branch runs full validation

## 4. Governance Review

- [ ] Agent did not bypass GitFlow
- [ ] MR targets the correct protected branch
- [ ] Required reviewers are assigned
- [ ] Production release, if any, has approver
- [ ] Multica / agent trace is available where applicable

