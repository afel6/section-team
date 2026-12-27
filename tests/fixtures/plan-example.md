# Plan v0: J-20261222T120000Z-c0ffee

A synthetic example of the plan file v0 format, for a made-up online shop: slice IDs S<n> with a name beside them, and the Slice 0
"Owns:" bullet as the first row of the Area slices table.

## Area slices and path leases
| Slice | Head | Lease | R |
|---|---|---|---|
| S1 Slice 0 contract | backend | `server/shop/contracts.py`, `server/shop/models.py`, `server/shop/permissions.py`, one new revision in `server/migrations/versions/`, the types in `src/ui/api.ts`, `server/tests/test_response_contracts.py` | R4, R5, R9, R16-R18 |
| S2 API | backend | `server/shop/api/**`, `server/shop/{orders,billing,main,catalog,reviews}.py`, `server/orders/**`, `server/tests/test_{orders,auth,refunds,review,upload,source}*.py` | R4, R8 (cap), R9, R13, R17, R18 (readiness) |
| S3 Search and assistant | ai-llm | `server/shop/{search,assistant,recommend}/**`, `server/tests/test_{chat,search,import,empty_text,wide_page}*.py` | R8 (limits), R10 |
| S4 Test DB | database | `server/tests/{rebuild_test_db,test_00_schema_migration,test_orders_seed,conftest}.py`, first-step downgrade | R7 |
| S5 UI | frontend | `src/ui/**`, `index.html` | R4, R9, R11, R12, R13, R17 |
| S6 Docs | docs | `docs/guide/**`, `README.md`, `AGENTS.md`, `CLAUDE.md`, `server/tests/test_guide_current.py`, `docs/evidence/**` | R4 (guide query), R6, R19 |
| S7 Ops | devops | `deploy.yaml` (only after a yes), `Dockerfile`, `.gitignore`; hosting actions are for the owner | R12 (env file), R16, R18 (env) |
| S8 Verify | testing | read-only on product code | R15, R20 |

R1-R3 and R14 are for the lead, not a slice. One owner per file.

## Numbered requirements
| R | Requirement | Source | Tag | Risk |
|---|---|---|---|---|
| R1 | Survey of every module, each note at file:line | U1 | local | low |
| R2 | Each module rated against written criteria; a second pair of eyes checks the survey | U1, U2 | local | low |
| R3 | Numbered change list for sign-off | U1 | local | med |
| R4 | One order write gate: a payload limit answers 413 on every order text write | U3 + V1 | seam | high |
| R5 | Row lock before the invoice rebuild, in a new migration | U3 + V2 | seam | med |
| R6 | Guides state the real schema revision, table counts, live build and restart wording | U3 | seam | med |
| R7 | Guarded test-database reset that refuses names not ending in `_test` | U3 | local | high |
| R8 | Import launch limits: bounded thumbnail probe, summed file limit, page limit | U3, U5 | local | high |
| R9 | Free the database connection before slow downloads; a pool timeout answers 503 | U3 | seam | med |
| R10 | Search filter table test; fix the wrong refusals | U3 | local | med |
| R11 | UI accessibility and display fixes | U3 | local | med |
| R12 | Wording, stale comments, weak tests, ignore file | U3 | local | low |
| R13 | Rare 500s become 4xx/503; expired-form token | U3 | seam | med |
| R14 | The two reviewers sign off the fixes in their areas | U3 | local | low |
| R15 | Push only after every check passes | U4 | local | med |
| R16 | Backup branch first, then a fresh empty database holding only the first account | U5 | seam | high |
| R17 | Shoppers can save items to a wish list | U5 | seam | high |
| R18 | Imports on, with the fixes deployed; the status page shows the profile | U5 + V3 | seam | high |
| R19 | Customer brief and owner checklist with exact hosting steps | U5 | local | med |
| R20 | Order confirmation shows the delivery date | V4 | seam | med |
| R21 | Not in this job: a loyalty points scheme | U5 | n/a | n/a |
