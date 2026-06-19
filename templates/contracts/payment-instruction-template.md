# Payment Instruction Template

This template defines the structure for a client-facing payment instruction. It intentionally does not contain real bank account details.

## Document Header

| Field | Value |
|---|---|
| Document Type | Payment Instruction |
| Provider / Beneficiary | `[BENEFICIARY LEGAL NAME]` |
| Service / Project | `[PROJECT OR SERVICE NAME]` |
| Currency | `[CURRENCY]` |
| Validity / Notes | `[OPTIONAL NOTES]` |

## Beneficiary Details

| Field | Value |
|---|---|
| Beneficiary Name | `[BENEFICIARY LEGAL NAME]` |
| Beneficiary Address | `[BENEFICIARY ADDRESS]` |
| Bank Name | `[BANK NAME]` |
| Bank Address | `[BANK ADDRESS]` |
| Account Number / IBAN | `[ACCOUNT NUMBER OR IBAN]` |
| SWIFT / BIC | `[SWIFT OR BIC]` |
| Routing / Sort Code | `[IF APPLICABLE]` |

## Payment Reference

Please include the following payment reference:

`[INVOICE NUMBER / PROJECT NAME / CLIENT NAME]`

## Payment Notes

- All bank charges, withholding, intermediary bank charges, FX charges, and remittance fees are for payer's account unless otherwise agreed in writing.
- Payment must be made net to the beneficiary.
- Please ensure the beneficiary name, bank name, SWIFT/BIC, and account number match exactly.

## Current Forge Canonical File

For Abundant Wins Limited, the current client-facing payment instruction is:

`contracts/generated/payment-instruction-abundant-wins-limited.pdf`
