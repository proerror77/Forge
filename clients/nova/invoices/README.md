# Nova Stage One Invoices

This folder contains invoices generated for the Operation Forge Stage One / 90-day SOW.

## Generated Invoices

| Invoice | Installment | Amount | Issue Date | Due Date | File |
|---|---:|---:|---|---|---|
| INV-NOVA-2026-002 | Second payment | USD 20,000.00 | June 17, 2026 | June 24, 2026 | `invoice-nova-stage-one-002.pdf` |
| INV-NOVA-2026-003 | Third payment | USD 15,000.00 | June 17, 2026 | July 24, 2026 | `invoice-nova-stage-one-003.pdf` |

## Basis

- Services Agreement / SOW effective date used for invoice timing: May 25, 2026.
- Payment schedule: second payment due on or before Day 30; third payment due on or before Day 60.
- Amounts are net to Provider and include the SOW gross-up language.

## Regeneration

Run:

```bash
/Users/proerror/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node /Users/proerror/Documents/Forge/scripts/create_nova_invoices.cjs
```

The script regenerates the HTML, PDF, and visual QA screenshots under this folder.
