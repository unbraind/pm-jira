# Changelog

## 2027.1.2 - 2027-01-02

### Fixed

- pm jira-sync import takes its options only with an equals sign, and a README example has the wrong path ([pm-jira-sync-import-options](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-sync-import-options.toon))

## 2027.1.1 - 2027-01-01

### Dependencies

- Bump jscpd ([#331](https://github.com/unbraind/pm-jira/pull/331))
- Bump minimatch from 11.0.12 to 11.0.31 ([#330](https://github.com/unbraind/pm-jira/pull/330))

## 2026.12.31 - 2026-12-31

### Other

- Test six spots that merged coverage reported as covered ([pm-jira-hidden-coverage-gaps](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-hidden-coverage-gaps.toon))

## 2026.12.30 - 2026-12-30

### Fixed

- An import cannot map a Jira status to canceled or to a status of the project's own ([pm-jira-status-map-targets](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-status-map-targets.toon))
- Work with pm 2026.12.29 ([pm-jira-pm-2026-12-29](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-pm-2026-12-29.toon))

## 2026.12.29 - 2026-12-29

### Added

- Bind Jira persistence operations to one SDK context ([pm-jira-backend-context](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/features/pm-jira-backend-context.toon)) (recorded late, declared release v2026.12.03)
- Import parents and blockers from Jira ([pm-jira-import-relations](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/features/pm-jira-import-relations.toon))

### Fixed

- Adopt the canonical fleet ESLint and duplication gates ([pm-jira-agbo](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-agbo.toon)) (recorded late, declared release v2026.12.09)
- Bind atomic import replay identity to current target revisions ([pm-jira-atomic-replay-revisions](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-atomic-replay-revisions.toon)) (recorded late, declared release v2026.12.07)
- Use recorded Jira receipt targets and refresh concurrent retry reads ([pm-jira-2vlf](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-2vlf.toon)) (recorded late, declared release v2026.12.07)

### Other

- Adopt pm-cli 2026.11.23 host-aligned SDK behaviour ([pm-jira-sdk-host-alignment-1122](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-sdk-host-alignment-1122.toon)) (recorded late, declared release v2026.11.24)
- Close delivered pm items and reserve in progress for active work (2026-10-24) ([pm-jira-cjh2](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-cjh2.toon)) (recorded late, declared release v2026.11.23)
- Keep published dependency updates in the generated changelog ([pm-jira-3dvk](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-3dvk.toon)) (recorded late, declared release v2026.11.24)
- Pilot the pinned reusable Daily Release workflow ([pm-jira-release-caller-pilot](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-release-caller-pilot.toon)) (recorded late, declared release v2026.11.14)
- Split quick PR checks from exhaustive local CI ([pm-jira-ci-v2](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-ci-v2.toon)) (recorded late, declared release v2026.11.16)
- Use the unbrained commit identity ([pm-jira-identity-unbrained](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-identity-unbrained.toon)) (recorded late, declared release v2026.11.20)
- Verify the pm-github 2026.11.15 caller pins and review concerns ([pm-jira-pmgh-pin-1115](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-pmgh-pin-1115.toon)) (recorded late, declared release v2026.11.16)

### Dependencies

- Bump the pm-toolchain group with 3 updates ([#322](https://github.com/unbraind/pm-jira/pull/322))

## 2026.12.28 - 2026-12-28

### Fixed

- An export links new issues and updates only what changed ([pm-jira-export-round-trip](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-export-round-trip.toon))

### Other

- Describe the declarations that the docstring check did not see ([pm-jira-docstrings-after-interfaces](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-docstrings-after-interfaces.toon))

## 2026.12.27 - 2026-12-27

### Dependencies

- Bump the pm-github-workflows group with 2 updates ([#316](https://github.com/unbraind/pm-jira/pull/316))

## 2026.12.26 - 2026-12-26

### Fixed

- Dropped Jira connections end commands without an error and split characters are garbled ([pm-jira-tls-idle-reuse](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-tls-idle-reuse.toon))

### Security

- Old-host test fixture installs a vulnerable tar version ([pm-jira-floor-tar](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-floor-tar.toon))

### Dependencies

- Bump pm-changelog ([#312](https://github.com/unbraind/pm-jira/pull/312))

## 2026.12.25 - 2026-12-25

### Fixed

- Report Jira issues that an import could not create ([pm-jira-import-failure-reasons](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-import-failure-reasons.toon))
- Import finished Jira issues with a close reason ([pm-jira-jira-import-close-reason](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-jira-import-close-reason.toon))

### Dependencies

- Bump the pm-toolchain group with 2 updates ([#308](https://github.com/unbraind/pm-jira/pull/308))

## 2026.12.24 - 2026-12-24

### Fixed

- Authenticate CI release lookups and continue merged releases from their tag ([pm-jira-ci-token-continuation](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-ci-token-continuation.toon))

### Dependencies

- Bump pm-changelog ([#306](https://github.com/unbraind/pm-jira/pull/306))
- Bump the dependencies group across 1 directory with 2 updates ([#299](https://github.com/unbraind/pm-jira/pull/299))

## 2026.12.23 - 2026-12-23

### Fixed

- Accept the pinned release day in the changelog script tests ([pm-jira-release-date-pin-test](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-release-date-pin-test.toon))

## 2026.12.22 - 2026-12-22

### Dependencies

- Bump the pm-toolchain group with 2 updates ([#301](https://github.com/unbraind/pm-jira/pull/301))

## 2026.12.21 - 2026-12-21

### Dependencies

- Bump the pm-toolchain group with 3 updates ([#298](https://github.com/unbraind/pm-jira/pull/298))

## 2026.12.20 - 2026-12-20

### Dependencies

- Bump unbraind/pm-ops/.github/workflows/daily-release.yml ([#296](https://github.com/unbraind/pm-jira/pull/296))
- Bump the codeql-action group with 2 updates ([#294](https://github.com/unbraind/pm-jira/pull/294))
- Bump the pm-github-workflows group with 2 updates ([#295](https://github.com/unbraind/pm-jira/pull/295))

## 2026.12.19 - 2026-12-19

### Dependencies

- Bump the pm-toolchain group with 2 updates ([#291](https://github.com/unbraind/pm-jira/pull/291))
- Bump @babel/eslint-parser ([#292](https://github.com/unbraind/pm-jira/pull/292))

## 2026.12.18 - 2026-12-18

### Dependencies

- Bump pm-ops ([#289](https://github.com/unbraind/pm-jira/pull/289))

## 2026.12.17 - 2026-12-17

### Dependencies

- Bump pm-ops ([#287](https://github.com/unbraind/pm-jira/pull/287))

## 2026.12.16 - 2026-12-16

### Other

- Restore pm-jira published release changelog sections ([pm-jira-8aic](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-8aic.toon))

### Dependencies

- Bump eslint ([#285](https://github.com/unbraind/pm-jira/pull/285))
- Bump the pm-toolchain group with 2 updates ([#284](https://github.com/unbraind/pm-jira/pull/284))

## 2026.12.14 - 2026-12-14

### Dependencies

- Bump the pm-toolchain group across 1 directory with 3 updates ([#278](https://github.com/unbraind/pm-jira/pull/278))
- Bump the dependencies group with 2 updates ([#279](https://github.com/unbraind/pm-jira/pull/279))
- Bump the codeql-action group with 2 updates ([#274](https://github.com/unbraind/pm-jira/pull/274))
- Bump unbraind/pm-ops/.github/workflows/daily-release.yml ([#276](https://github.com/unbraind/pm-jira/pull/276))
- Bump the pm-github-workflows group with 2 updates ([#275](https://github.com/unbraind/pm-jira/pull/275))

## 2026.12.12 - 2026-12-12

### Dependencies

- Bump @unbrained/pm-cli ([#272](https://github.com/unbraind/pm-jira/pull/272))

## 2026.12.11 - 2026-12-11

### Other

- Use pm-ops' shared changelog date verifier export ([pm-jira-shared-changelog-date](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-shared-changelog-date.toon))

## 2026.12.10 - 2026-12-10

### Dependencies

- Bump the pm-toolchain group across 1 directory with 2 updates ([#268](https://github.com/unbraind/pm-jira/pull/268))

## 2026.12.9 - 2026-12-09

No changes.

## 2026.12.8 - 2026-12-08

### Dependencies

- Bump the codeql-action group with 2 updates ([#232](https://github.com/unbraind/pm-jira/pull/232))
- Bump the pm-github-workflows group with 2 updates ([#253](https://github.com/unbraind/pm-jira/pull/253))

## 2026.12.7 - 2026-12-07

No changes.

## 2026.12.6 - 2026-12-06

### Dependencies

- Bump unbraind/pm-ops/.github/workflows/daily-release.yml ([#254](https://github.com/unbraind/pm-jira/pull/254))

## 2026.12.5 - 2026-12-05

### Dependencies

- Bump the pm-toolchain group with 2 updates ([#251](https://github.com/unbraind/pm-jira/pull/251))

## 2026.12.4 - 2026-12-04

### Dependencies

- Bump @unbrained/pm-cli ([#249](https://github.com/unbraind/pm-jira/pull/249))

## 2026.12.3 - 2026-12-03

### Dependencies

- Bump the pm-toolchain group with 3 updates ([#247](https://github.com/unbraind/pm-jira/pull/247))

## 2026.11.30 - 2026-11-30

### Dependencies

- Bump @types/node from 26.6.6 to 26.6.11 in the dependencies group ([#241](https://github.com/unbraind/pm-jira/pull/241))
- Bump unbraind/pm-ops/.github/workflows/daily-release.yml from 2026.11.22 to 2026.11.24 ([#238](https://github.com/unbraind/pm-jira/pull/238))

## 2026.11.28 - 2026-11-28

### Dependencies

- Bump @unbrained/pm-cli from 2026.11.23 to 2026.11.24 in the pm-toolchain group ([#236](https://github.com/unbraind/pm-jira/pull/236))

## 2026.11.26 - 2026-11-26

### Dependencies

- Bump unbraind/pm-ops/.github/workflows/daily-release.yml from 2026.11.18 to 2026.11.22 ([#233](https://github.com/unbraind/pm-jira/pull/233))

## 2026.11.24 - 2026-11-24

No changes.

## 2026.11.23 - 2026-11-23

No changes.

## 2026.11.22 - 2026-11-22

### Dependencies

- Bump unbraind/pm-ops/.github/workflows/daily-release.yml ([#225](https://github.com/unbraind/pm-jira/pull/225))

## 2026.11.20 - 2026-11-20

No changes.

## 2026.11.16 - 2026-11-16

### Dependencies

- Bump @unbrained/pm-cli from 2026.11.13 to 2026.11.14 in the pm-toolchain group ([#217](https://github.com/unbraind/pm-jira/pull/217))
- Bump the pm-toolchain group with 2 updates ([#215](https://github.com/unbraind/pm-jira/pull/215))

## 2026.11.14 - 2026-11-14

### Dependencies

- Bump unbraind/pm-github/.github/workflows/pm-github-sync.yml ([#211](https://github.com/unbraind/pm-jira/pull/211))
- Bump unbraind/pm-github/.github/workflows/pm-github-closeout.yml ([#210](https://github.com/unbraind/pm-jira/pull/210))
- Bump the pm-toolchain group with 2 updates ([#206](https://github.com/unbraind/pm-jira/pull/206))

## 2026.11.13 - 2026-11-13

### Dependencies

- Bump @unbrained/pm-cli ([#204](https://github.com/unbraind/pm-jira/pull/204))
- Bump @unbrained/pm-cli from 2026.11.7 to 2026.11.8 in the pm-toolchain group ([#202](https://github.com/unbraind/pm-jira/pull/202))

## 2026.11.11 - 2026-11-11

### Dependencies

- Bump the pm-toolchain group with 2 updates ([#200](https://github.com/unbraind/pm-jira/pull/200))
- Bump unbraind/pm-github/.github/workflows/pm-github-sync.yml ([#198](https://github.com/unbraind/pm-jira/pull/198))
- Bump unbraind/pm-github/.github/workflows/pm-github-closeout.yml ([#197](https://github.com/unbraind/pm-jira/pull/197))
- Bump the codeql-action group across 1 directory with 2 updates ([#196](https://github.com/unbraind/pm-jira/pull/196))
- Bump the pm-toolchain group with 3 updates ([#199](https://github.com/unbraind/pm-jira/pull/199))

## 2026.11.7 - 2026-11-07

### Fixed

- Distinguish resumable atomic interruption from compensated import failure ([pm-jira-d3tp](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-d3tp.toon))

## 2026.11.5 - 2026-11-05

### Other

- Migrate ADF capture fixtures to literal typed SDK fields ([pm-jira-toolchain-1104](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-toolchain-1104.toon))

### Dependencies

- Bump the pm-toolchain group across 1 directory with 3 updates ([#191](https://github.com/unbraind/pm-jira/pull/191))

## 2026.11.3 - 2026-11-03

### Dependencies

- Bump @types/node ([#189](https://github.com/unbraind/pm-jira/pull/189))
- Bump the pm-toolchain group with 3 updates ([#188](https://github.com/unbraind/pm-jira/pull/188))

## 2026.11.1 - 2026-11-01

### Dependencies

- Bump unbraind/pm-github/.github/workflows/pm-github-closeout.yml ([#185](https://github.com/unbraind/pm-jira/pull/185))
- Bump unbraind/pm-github/.github/workflows/pm-github-sync.yml ([#186](https://github.com/unbraind/pm-jira/pull/186))

## 2026.10.31 - 2026-10-31

### Dependencies

- Bump the pm-toolchain group with 3 updates ([#182](https://github.com/unbraind/pm-jira/pull/182))

## 2026.10.30 - 2026-10-30

### Dependencies

- Bump the pm-toolchain group across 1 directory with 3 updates ([#180](https://github.com/unbraind/pm-jira/pull/180))

## 2026.10.29 - 2026-10-29

### Added

- Capture selected structured Jira description blocks as portable evidence ([pm-jira-adf-block-evidence](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/features/pm-jira-adf-block-evidence.toon))
- Preview required Jira create fields before export ([pm-jira-create-field-previews](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/features/pm-jira-create-field-previews.toon))

### Dependencies

- Bump the pm-toolchain group with 3 updates ([#177](https://github.com/unbraind/pm-jira/pull/177))

## 2026.10.28 - 2026-10-28

### Changed

- Use the pm SDK for ordinary Jira imports and expected failures ([pm-jira-na2i](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-na2i.toon))

### Other

- Stop Hound from linting generated dist/ output ([pm-jira-92cf](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-92cf.toon))

### Dependencies

- Bump the pm-toolchain group with 3 updates ([#175](https://github.com/unbraind/pm-jira/pull/175))
- Bump the pm-toolchain group with 3 updates ([#171](https://github.com/unbraind/pm-jira/pull/171))

## 2026.10.26 - 2026-10-26

### Other

- Point the npm homepage at the package catalog and link the author ([pm-jira-avbu](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-avbu.toon))

## 2026.10.25 - 2026-10-25

### Added

- Explain entries and exits between explicit JQL selections ([pm-jira-0x0e](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/features/pm-jira-0x0e.toon))
- Plan permitted Jira lifecycle transitions before writes ([pm-jira-9h54](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/features/pm-jira-9h54.toon))

### Dependencies

- Bump unbraind/pm-github/.github/workflows/pm-github-sync.yml ([#160](https://github.com/unbraind/pm-jira/pull/160))
- Bump unbraind/pm-github/.github/workflows/pm-github-closeout.yml ([#161](https://github.com/unbraind/pm-jira/pull/161))
- Bump the codeql-action group with 2 updates ([#159](https://github.com/unbraind/pm-jira/pull/159))

## 2026.10.24 - 2026-10-24

### Dependencies

- Bump the pm-toolchain group across 1 directory with 3 updates ([#153](https://github.com/unbraind/pm-jira/pull/153))

## 2026.10.23 - 2026-10-23

### Changed

- Adopt pm-github 2026.10.16: default-branch-safe gated sync and daily gated closeout PRs ([pm-jira-ub7o](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-ub7o.toon))
- Enable the gated GitHub issue sync ([pm-jira-maint1014](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-maint1014.toon))

### Fixed

- The changelog gate stamps an untagged version with the current date, so its verdict flips every midnight with no commit ([pm-jira-7khk](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-7khk.toon))
- Certify pm-jira on CLI 2026.9.27 and pinned GitHub extension ([pm-jira-b0n8](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-b0n8.toon))
- Jira Cloud imports still call removed offset search endpoint ([pm-jira-h5bm](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-h5bm.toon))
- The release job authenticated with a stored npm token that expired, so publishing stopped while every other gate stayed green ([pm-jira-0thg](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-0thg.toon))
- A release run bumped and committed a new version every night while publishing was impossible, because the only externally-failable step runs last ([pm-jira-otvo](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-otvo.toon))

### Other

- Certify pm-jira on PM CLI/SDK 2026.10.4 and consolidate pending dependency updates ([pm-jira-gdlw](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-gdlw.toon))

### Closed

- Closed: Fix release publish ordering ahead of protected main push ([pm-jira-i3jb](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-i3jb.toon))

## 2026.10.20 - 2026-10-20

### Dependencies

- Bump the pm-toolchain group with 3 updates ([#150](https://github.com/unbraind/pm-jira/pull/150))

## 2026.10.18 - 2026-10-18

### Dependencies

- Bump the codeql-action group with 2 updates ([#148](https://github.com/unbraind/pm-jira/pull/148))

## 2026.10.17 - 2026-10-17

### Dependencies

- Bump the pm-toolchain group with 3 updates ([#146](https://github.com/unbraind/pm-jira/pull/146))

## 2026.10.16 - 2026-10-16

### Dependencies

- Bump the pm-toolchain group with 3 updates ([#143](https://github.com/unbraind/pm-jira/pull/143))

## 2026.10.15 - 2026-10-15

### Dependencies

- Bump @unbrained/pm-cli ([#141](https://github.com/unbraind/pm-jira/pull/141))

## 2026.10.14 - 2026-10-14

### Dependencies

- Bump @types/node ([#138](https://github.com/unbraind/pm-jira/pull/138))
- Bump @unbrained/pm-cli ([#137](https://github.com/unbraind/pm-jira/pull/137))

## 2026.10.10 - 2026-10-10

### Dependencies

- Bump the pm-toolchain group with 3 updates ([#135](https://github.com/unbraind/pm-jira/pull/135))

## 2026.10.9 - 2026-10-09

### Dependencies

- Bump the pm-toolchain group with 2 updates ([#133](https://github.com/unbraind/pm-jira/pull/133))

## 2026.10.8 - 2026-10-08

### Fixed

- Certify complete local reads before Jira export and reconciliation ([pm-jira-sdwp](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-sdwp.toon))

## 2026.10.5 - 2026-10-05

### Other

- Auto-merge green Dependabot updates and group the pm toolchain into one daily PR ([pm-jira-uo3f](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-uo3f.toon))

## 2026.10.4 - 2026-10-04

No changes.

## 2026.9.26 - 2026-09-26

### Other

- Certify pm CLI 2026.9.23 and adopt the guarded pm-ops merge-driver launcher ([pm-jira-mn9w](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-mn9w.toon))

## 2026.9.22 - 2026-09-22

### Fixed

- A publish that npm accepts late is reported as failed and the GitHub Release is skipped on bun mirror lag ([pm-jira-9b9k](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-9b9k.toon))

### Other

- Certify pm CLI 2026.9.21 and install merge drivers through the canonical pm-ops launcher ([pm-jira-jrkg](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-jrkg.toon))

### Dependencies

- Bump @types/node from 26.5.1 to 26.6.2 ([#113](https://github.com/unbraind/pm-jira/pull/113))

## 2026.9.18 - 2026-09-18

### Other

- Certify pm CLI 2026.9.17 ([pm-jira-s87q](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-s87q.toon))

## 2026.9.13 - 2026-09-13

### Other

- Certify pm CLI 2026.9.12 and the pm-ops 2026.9.11 auditor ([pm-jira-rspz](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-rspz.toon))

### Dependencies

- Bump @types/node from 26.4.1 to 26.5.1 ([#105](https://github.com/unbraind/pm-jira/pull/105))
- Bump pm-changelog from 2026.9.6 to 2026.9.9 ([#106](https://github.com/unbraind/pm-jira/pull/106))
- Bump the codeql-action group with 2 updates ([#107](https://github.com/unbraind/pm-jira/pull/107))

## 2026.9.11 - 2026-09-11

### Other

- Certify pm CLI 2026.9.10 and pick up the canonical auditor fixes the lockfile was holding back ([pm-jira-j3px](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-j3px.toon))

## 2026.9.9 - 2026-09-09

### Other

- Close the coverage mandate gap ([pm-jira-67mq](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-67mq.toon))

## 2026.9.8 - 2026-09-08

### Security

- Consume the canonical attestation gate instead of carrying a copy of it ([pm-jira-cruz](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-cruz.toon))

## 2026.9.6 - 2026-09-06

### Other

- Pin the pm toolchain to 2026.9.5 ([pm-jira-kg3e](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-kg3e.toon))

### Dependencies

- Bump @types/node from 26.4.0 to 26.4.1 ([#93](https://github.com/unbraind/pm-jira/pull/93))

## 2026.9.1 - 2026-09-01

### Fixed

- The JQL date literal escaped quotes but not backslashes, so a trailing backslash breaks out of the clause ([pm-jira-x1jq](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-x1jq.toon))
- This repository has never produced a static analysis, because it runs no CodeQL workflow ([pm-jira-z97p](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-z97p.toon))
- Group codeql-action bumps into one pull request to end the split-PR deadlock ([pm-jira-8euj](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-8euj.toon))

### Dependencies

- Bump @types/node from 26.3.0 to 26.4.0 ([#89](https://github.com/unbraind/pm-jira/pull/89))

## 2026.8.31 - 2026-08-31

### Closed

- Closed: Pin pm-changelog 2026.8.30 before the next release ([pm-jira-5whg](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-5whg.toon))

### Dependencies

- Bump @types/node from 26.2.0 to 26.3.0 ([#84](https://github.com/unbraind/pm-jira/pull/84))
- Bump pm-ops from 2026.8.10 to 2026.8.17 ([#85](https://github.com/unbraind/pm-jira/pull/85))

## 2026.8.29 - 2026-08-29

### Fixed

- A failed provenance publish silently falls back to an unattested one ([pm-jira-j2zv](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-j2zv.toon))

### Other

- Pilot pm-github issue sync for pm-jira ([pm-jira-jszx](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-jszx.toon))

## 2026.8.28 - 2026-08-28

### Fixed

- changelog scripts read the pm workspace with default budgets instead of canonical complete reads ([pm-jira-frtv](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-frtv.toon))

### Other

- Drop inert pm manifest key and guard the closed manifest vocabulary ([pm-jira-qd15](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-qd15.toon))

### Closed

- Closed: The identity gate deadlocks the one remediation its own failure message prescribes ([pm-jira-c3rp](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-c3rp.toon))

### Dependencies

- Bump pm-changelog from 2026.8.12 to 2026.8.17 ([#71](https://github.com/unbraind/pm-jira/pull/71))
- Bump @unbrained/pm-cli from 2026.8.15 to 2026.8.19 ([#70](https://github.com/unbraind/pm-jira/pull/70))
- Bump pm-ops from 2026.8.10 to 2026.8.17 ([#69](https://github.com/unbraind/pm-jira/pull/69))

## 2026.8.17 - 2026-08-17

### Fixed

- The pm CLI compatibility floor was declared only in peerDependencies, which only npm enforces, and not in manifest.json pm_min_version, which is the field the CLI enforces ([pm-jira-2wbj](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-2wbj.toon))

## 2026.8.16 - 2026-08-16

### Fixed

- Scope preflight override to pm-jira's owned commands ([pm-jira-5mxw](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-5mxw.toon))

### Deprecated

- The deprecated jira-sync importer alias loses its credential gate when the preflight override is scoped ([pm-jira-2m0s](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-2m0s.toon))

### Dependencies

- Bump pm-changelog from 2026.8.6 to 2026.8.12 ([#63](https://github.com/unbraind/pm-jira/pull/63))
- Bump @types/node from 26.1.2 to 26.2.0 ([#64](https://github.com/unbraind/pm-jira/pull/64))
- Bump pm-ops from 2026.8.8 to 2026.8.10 ([#61](https://github.com/unbraind/pm-jira/pull/61))

## 2026.8.10 - 2026-08-10

### Fixed

- Propagate the docstring gate entry guard fix ([pm-jira-tmj3](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-tmj3.toon))
- The mandatory docstring gate could skip its own scan and still exit zero ([pm-jira-5vse](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-5vse.toon))

### Other

- Adopt the canonical pm-ops docstring gate ([pm-jira-j6sr](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-j6sr.toon))

## 2026.8.7 - 2026-08-07

### Other

- Gate CI on strict tracked pm project health ([pm-jira-zyst](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-zyst.toon))

## 2026.8.4 - 2026-08-04

### Other

- Resolve pm-changelog to the release that derives release dates in UTC ([pm-jira-w72d](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-w72d.toon))

## 2026.8.3 - 2026-08-03

### Dependencies

- Bump pm-changelog from 2026.7.25 to 2026.7.29 ([#52](https://github.com/unbraind/pm-jira/pull/52))
- Bump @types/node from 26.1.1 to 26.1.2 ([#53](https://github.com/unbraind/pm-jira/pull/53))

## 2026.8.1 - 2026-08-01

### Fixed

- Release commits discard the rebuilt dist, so the git-install path serves the previous version ([pm-jira-1zhr](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-1zhr.toon))

## 2026.7.31 - 2026-07-31

No changes.

## 2026.7.29 - 2026-07-29

### Added

- Enforce a real coverage gate by running tests against TypeScript sources ([pm-jira-yp5b](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/features/pm-jira-yp5b.toon))

### Other

- Adopt pm-cli 2026.7.29 ([pm-jira-fzdq](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-fzdq.toon))

## 2026.7.28 - 2026-07-28

### Other

- Adopt pm-cli 2026.7.28 and migrate activation tests to the real SDK harness ([pm-jira-ptod](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-ptod.toon))
- Eliminate the last source any with real SDK handler context types ([pm-jira-edv0](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-edv0.toon))
- Adopt pm-cli 2026.7.27 ([pm-jira-qmt4](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-qmt4.toon))

## 2026.7.27 - 2026-07-27

### Removed

- Adopt pm-cli 2026.7.26 typed authoring contracts and remove the any-cast defineExtension shim ([pm-jira-1k78](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-1k78.toon))

### Other

- Exclude generated dist output from DeepScan static analysis ([pm-jira-s11o](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-s11o.toon))

## 2026.7.26 - 2026-07-26

### Other

- Enable governance duplicate-detection advisory mode and adopt pm-cli 2026.7.25 ([pm-jira-e4q3](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-e4q3.toon))

### Dependencies

- Bump pm-changelog from 2026.7.24 to 2026.7.25 ([#39](https://github.com/unbraind/pm-jira/pull/39))

## 2026.7.25 - 2026-07-25

### Other

- Adopt --respect-item-release in changelog scripts and bump pm-changelog to 2026.7.24 ([pm-jira-jwh2](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-jwh2.toon))

### Closed

- Closed: pm item reads are capped at Node's 1 MiB spawnSync default, so a mature tracker fails with no diagnosis ([pm-jira-x4nd](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-x4nd.toon))

## 2026.7.23 - 2026-07-23

### Other

- Adopt pm field-aware merge driver for multi-agent branch-merge safety ([pm-jira-pzau](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-pzau.toon))

### Closed

- Closed: Recommend pm merge reconcile (2026.7.22) over raw history-repair in Multi-agent merge safety docs ([pm-jira-xa9c](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-xa9c.toon))

## 2026.7.22 - 2026-07-22

No changes.

## 2026.7.20-1 - 2026-07-20

### Added

- adopt commitItemMutations for atomic import ([pm-jira-c5vc](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/features/pm-jira-c5vc.toon))

## 2026.7.20 - 2026-07-20

### Dependencies

- Bump actions/setup-node from 6 to 7 ([#27](https://github.com/unbraind/pm-jira/pull/27))
- Bump pm-changelog from 2026.7.11 to 2026.7.18 ([#28](https://github.com/unbraind/pm-jira/pull/28))
- Bump @unbrained/pm-cli from 2026.7.11 to 2026.7.18 ([#29](https://github.com/unbraind/pm-jira/pull/29))

## 2026.7.13-1 - 2026-07-13

### Fixed

- Route jira export dry-run preview to stderr + return payloads so stdout stays valid JSON ([pm-jira-rhyu](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-rhyu.toon))

## 2026.7.13 - 2026-07-13

### Dependencies

- Bump pm-changelog from 2026.7.10 to 2026.7.11 ([#25](https://github.com/unbraind/pm-jira/pull/25))
- Bump @unbrained/pm-cli from 2026.7.10 to 2026.7.11 ([#24](https://github.com/unbraind/pm-jira/pull/24))

## 2026.7.11 - 2026-07-11

### Added

- Publish/review loop for pm-jira feat/agent-enhancement-pass ([pm-jira-326a](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-326a.toon))

### Fixed

- Export --push aborts the whole batch on the first failed item ([pm-jira-58ev](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-58ev.toon))

### Other

- Ecosystem release readiness pass 2026-07-06 ([pm-jira-8r0w](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-8r0w.toon))
- Adversarial review: clean pass, no defects found ([pm-jira-pz02](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-pz02.toon))
- Harden release bun-verify so registry-mirror lag cannot block the GitHub release ([pm-jira-h1vn](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-h1vn.toon))

### Dependencies

- Bump pm-changelog from 2026.7.8 to 2026.7.10
- Bump actions/checkout from 6 to 7

## 2026.7.10 - 2026-07-10

No changes.

## 2026.7.7 - 2026-07-07

No changes.

## 2026.7.6 - 2026-07-06

### Fixed

- Fix release CI ordering (publish-before-tag) ([pm-jira-lts0](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-lts0.toon))

### Other

- Align Node engine with pm CLI runtime ([pm-jira-1qmd](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-1qmd.toon))
- Regenerate CHANGELOG after pm close item ([pm-jira-0ygy](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-0ygy.toon))

## 2026.6.14 - 2026-06-14

No changes.

## 2026.6.13 - 2026-06-13

### Other

- Daily Release publish step runs prepublishOnly post-tag: align npm publish with --ignore-scripts ([pm-jira-elhd](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-elhd.toon))

## 2026.6.10 - 2026-06-10

No changes.

## 2026.6.9 - 2026-06-09

No changes.

## 2026.6.8 - 2026-06-08

### Added

- Import Jira components and sprint context tags ([pm-jira-6r7i](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/features/pm-jira-6r7i.toon))

### Other

- Harden release readiness checks ([pm-jira-tsju](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-tsju.toon))
- Align package dependencies to pm CLI/SDK 2026.6.6 ([pm-jira-5y0r](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/chores/pm-jira-5y0r.toon))

## 2026.6.4-1 - 2026-06-04

### Added

- preflight: fail-fast Jira credential validation gate ([pm-jira-t867](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/features/pm-jira-t867.toon))

## 2026.6.4 - 2026-06-04

### Other

- Export --update-existing PUT + import progress and attachment/comment transparency ([pm-jira-yhm3](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-yhm3.toon))

## 2026.6.3 - 2026-06-03

### Added

- export-on-write hook (opt-in) + add 'hooks' capability ([pm-jira-65ao](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-65ao.toon))
- pm-jira: deepen filters/dry-run/field-mapping/validate/hooks (enhancement brief 2026-06-03) ([pm-jira-i7fd](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/features/pm-jira-i7fd.toon))

### Changed

- Idempotent import: match on Jira key, update instead of duplicate; persist jira_key/jira_url ([pm-jira-3b0b](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-3b0b.toon))

### Other

- Decision: what needs live Jira creds (not exercisable here) ([pm-jira-49oh](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-49oh.toon))
- Decision: hook policy (best-effort, opt-in, no auto-push) ([pm-jira-h5wu](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-h5wu.toon))
- Decision: field-mapping model ([pm-jira-7y1y](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-7y1y.toon))
- Manifest capability correctness + README ([pm-jira-wsn0](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-wsn0.toon))
- pm jira validate diagnostics (--json, no secret leak) ([pm-jira-4dfb](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-4dfb.toon))
- Field-mapping depth + --map override (both directions) ([pm-jira-7bmf](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-7bmf.toon))
- --dry-run on import AND export (no-network), with strace proof ([pm-jira-4r5q](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-4r5q.toon))
- JQL builder + convenience filters (--assignee/--issue-type/--label/--updated-since) ([pm-jira-ko1c](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-ko1c.toon))
- manifest capabilities correctness + README + tests + functional verification ([pm-jira-lu1f](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-lu1f.toon))
- Filters: --assignee augments default JQL ([pm-jira-ia8o](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-ia8o.toon))
- Robustness: 429/503 rate-limit backoff + Retry-After on GET/POST ([pm-jira-2up8](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-2up8.toon))
- Production-readiness audit 2026-05-28 ([pm-jira-fc13](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-fc13.toon))

## 2026.6.2 - 2026-06-02

### Added

- Adopt full SDK surface: jira import/export + schema fields + flags ([pm-jira-27sk](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/features/pm-jira-27sk.toon))

## 2026.6.1 - 2026-06-01

### Fixed

- jira sync threw plain Error (no exitCode) → runtime double-invocation ([pm-jira-6cr5](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-6cr5.toon))

## 2026.5.31 - 2026-05-31

No changes.

## 2026.5.30 - 2026-05-30

No changes.

## 2026.5.29-1 - 2026-05-29

### Added

- Hands-on functional test pass 2026-05-29 (real data) ([pm-jira-xfd9](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/features/pm-jira-xfd9.toon))

### Closed

- Closed: description (ADF) and priority fetched but never written to pm items ([pm-jira-1aqg](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-1aqg.toon))
- Closed: sync failures return {success:false} instead of throwing -\> exit code 0 ([pm-jira-lk24](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-lk24.toon))
- Closed: dry-run/max-results flags read kebab keys; --dry-run silently writes ([pm-jira-dhsn](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-dhsn.toon))

## 2026.5.29 - 2026-05-29

### Added

- Production-harden jira sync command ([pm-jira-rjp3](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/features/pm-jira-rjp3.toon))

### Fixed

- Failures exited 0 (missing creds / no project / fetch error) ([pm-jira-rb98](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-rb98.toon))
- --max-results ignored (always 500) ([pm-jira-y758](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-y758.toon))
- --dry-run silently wrote items instead of previewing ([pm-jira-w6m3](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/issues/pm-jira-w6m3.toon))

## 2026.5.28 - 2026-05-28

### Added

- Add publish retry + provenance fallback to release workflow ([pm-jira-zm0z](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-zm0z.toon))

## 2026.5.27 - 2026-05-27

### Added

- Add bun-install verification to release workflow ([pm-jira-iycb](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-iycb.toon))

## 2026.5.26 - 2026-05-26

### Fixed

- ci: fix release workflow step ordering ([pm-jira-469v](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-469v.toon))

### Other

- Release readiness hardening for pm-jira ([pm-jira-5d71](https://github.com/unbraind/pm-jira/blob/main/.agents/pm/tasks/pm-jira-5d71.toon))
